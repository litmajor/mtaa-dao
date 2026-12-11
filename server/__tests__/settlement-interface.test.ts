/**
 * One settlement rule over proposal payouts and rotation payouts: closing a ledger payout, the ledger
 * rail closing once a treasury is live, and one list of disbursements. Database only (fake chain).
 */
import { describe, expect, test } from 'vitest';
import { ethers } from 'ethers';
import { v4 as uuidv4 } from 'uuid';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import { daoMemberships, daoRotationCycles, proposals, treasuryActivations, treasuryWithdrawals, users } from '../../shared/schema';
import { createWithdrawal, settleLedger, type WithdrawalChain } from '../services/treasuryWithdrawalService';
import {
  SettlementError,
  assertLedgerAllowed,
  confirmReceipt,
  confirmRotationReceipt,
  disputeReceipt,
  disputeRotationReceipt,
  listDisbursements,
  routeFor,
} from '../services/settlementService';
import { markRotationCyclePaid } from '../api/rotation_service';
import { seedApprovedProposal, seedDao, seedUser, wallet } from './helpers/treasuryTestKit';

const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'expected a rejection').toBeTruthy();
  expect((err as any).code).toBe(code);
};
const ledgerChain = (mode: 'ledger_only' | 'live_vault' = 'ledger_only'): WithdrawalChain => ({
  treasuryMode: async () => mode,
} as unknown as WithdrawalChain);

/** A ledger payout that an officer has recorded as paid. */
async function recordedPayout(recipient: string) {
  const s = await seedDao({ officers: 2 });
  const p = await seedApprovedProposal(s.daoId, s.founder);
  const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient, amount: '500', currency: 'KES', createdBy: s.founder }, ledgerChain());
  const done = await settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `Q-${uuidv4().slice(0, 8)}` });
  return { ...s, w: done };
}

describe('closing a ledger payout', () => {
  test('a recorded payout waits for confirmation, and only the person paid can give it', async () => {
    const payee = await seedUser();
    const s = await seedDao({ officers: 2 });
    await db.insert(daoMemberships).values({ userId: payee, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w0 = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: payee, amount: '500', currency: 'KES', createdBy: s.founder }, ledgerChain());
    const w = await settleLedger({ withdrawalId: w0.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `Q-${uuidv4().slice(0, 8)}` });
    expect(w.confirmationStatus).toBe('pending');

    // an officer cannot close it for the payee, and neither can the officer who recorded it
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: s.officers[2] }), 'NOT_THE_RECIPIENT');
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: s.officers[1] }), 'NOT_THE_RECIPIENT');
    expect((await listDisbursements(s.daoId))[0].confirmation).toBe('pending');
    // each person is told whether they may close it
    const asViewer = async (u: string) => (await listDisbursements(s.daoId, new Date(), u))[0].viewer;
    expect(await asViewer(payee)).toEqual({ canConfirm: true, as: 'recipient' });
    expect(await asViewer(s.officers[2])).toEqual({ canConfirm: false, as: null });
    expect(await asViewer(s.officers[1])).toEqual({ canConfirm: false, as: null });

    const closed = await confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee });
    expect(closed.confirmationStatus).toBe('confirmed');
    expect(closed.confirmationKind).toBe('recipient');
    expect(closed.confirmedBy).toBe(payee);
    // confirming again changes nothing; a dispute after confirmation is refused
    expect((await confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee })).confirmedAt).toEqual(closed.confirmedAt);
    await rejected(disputeReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee, reason: 'never arrived' }), 'ALREADY_CONFIRMED');
  });

  test('the payee can dispute, accounting stays, it is flagged, and a later confirmation clears it', async () => {
    const payee = await seedUser();
    const s = await seedDao({ officers: 2 });
    await db.insert(daoMemberships).values({ userId: payee, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w0 = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: payee, amount: '90', currency: 'KES', createdBy: s.founder }, ledgerChain());
    const w = await settleLedger({ withdrawalId: w0.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `Q-${uuidv4().slice(0, 8)}` });
    await rejected(disputeReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee, reason: '??' }), 'BAD_REASON');
    const d = await disputeReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee, reason: 'Only 80 arrived' });
    expect(d.confirmationStatus).toBe('disputed');
    expect(d.state).toBe('settled'); // nothing is silently reversed
    expect((await listDisbursements(s.daoId))[0].attention).toBe('disputed');
    const ok = await confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee });
    expect(ok.confirmationStatus).toBe('confirmed');
    expect(ok.disputeReason).toBeNull();
  });

  test('an outside payee is confirmed by a different officer, never the one who recorded it', async () => {
    const s = await recordedPayout('254711000111'); // a phone that belongs to no member
    expect(s.w.confirmationStatus).toBe('pending');
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: s.w.id, userId: s.officers[1] }), 'SAME_OFFICER');
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: s.w.id, userId: s.member }), 'NOT_AUTHORISED');
    const closed = await confirmReceipt({ daoId: s.daoId, withdrawalId: s.w.id, userId: s.officers[2] });
    expect(closed.confirmationKind).toBe('second_officer');
  });

  test('a member is recognised by phone number however it is written', async () => {
    const s = await seedDao({ officers: 2 });
    const payee = await seedUser();
    const eight = String(Math.floor(1e7 + Math.random() * 9e7)); // a fresh number each run
    await db.update(users).set({ phone: `+2547${eight}` } as any).where(eq(users.id, payee));
    await db.insert(daoMemberships).values({ userId: payee, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w0 = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: `07${eight}`, amount: '50', currency: 'KES', createdBy: s.founder }, ledgerChain());
    const w = await settleLedger({ withdrawalId: w0.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: `Q-${uuidv4().slice(0, 8)}` });
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: s.officers[2] }), 'NOT_THE_RECIPIENT');
    expect((await confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: payee })).confirmationKind).toBe('recipient');
  });

  test('an on-chain payout, or one not yet recorded, cannot be confirmed by hand', async () => {
    const s = await seedDao({ officers: 2 });
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: '254700000009', amount: '5', currency: 'KES', createdBy: s.founder }, ledgerChain());
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: s.officers[2] }), 'BAD_STATE'); // still authorized
    await db.update(treasuryWithdrawals).set({ settlementMode: 'onchain', treasuryAddress: ethers.getAddress(wallet()), chainId: 42220 } as any).where(eq(treasuryWithdrawals.id, w.id));
    await rejected(confirmReceipt({ daoId: s.daoId, withdrawalId: w.id, userId: s.officers[2] }), 'WRONG_MODE');
  });
});

// ---------------------------------------------------------------------------
describe('the ledger rail closes when the treasury goes live', () => {
  async function goLive(daoId: string, founder: string) {
    const vote = uuidv4();
    await db.insert(proposals).values({ id: vote, title: 'live', description: 'd', proposer: founder, proposerId: founder, userId: founder, daoId, status: 'passed', proposalType: 'treasury_activation', voteEndTime: new Date() } as any);
    await db.insert(treasuryActivations).values({
      daoId, status: 'activated', requestedBy: founder, governanceProposalId: vote, treasuryAddress: ethers.getAddress(wallet()), chainId: 42220,
    } as any);
  }

  test('routeFor reads the chain and refuses to guess when it cannot', async () => {
    const plain = await seedDao({ officers: 1 });
    expect((await routeFor(plain.daoId, ledgerChain())).mode).toBe('ledger');
    const dep = await seedDao({ officers: 1, deployment: { chainId: 42220, address: ethers.getAddress(wallet()) } });
    expect((await routeFor(dep.daoId, ledgerChain('ledger_only'))).mode).toBe('ledger');
    expect((await routeFor(dep.daoId, ledgerChain('live_vault'))).mode).toBe('onchain');
    const down = { treasuryMode: async () => { throw new Error('rpc down'); } } as unknown as WithdrawalChain;
    await rejected(routeFor(dep.daoId, down), 'CHAIN_UNAVAILABLE');
    await rejected(assertLedgerAllowed(dep.daoId, down), 'CHAIN_UNAVAILABLE'); // fails closed
    await rejected(assertLedgerAllowed(dep.daoId, ledgerChain('live_vault')), 'LIVE_ACTIVATED');
  });

  test('a rotation cycle cannot be marked paid by hand once the DAO is live', async () => {
    const s = await seedDao({ officers: 2 });
    const recipient = await seedUser();
    await db.insert(daoMemberships).values({ userId: recipient, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const [cycle] = await db.insert(daoRotationCycles).values({
      daoId: s.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_manual_payout', startDate: new Date(), amountDistributed: '0',
    } as any).returning();
    await goLive(s.daoId, s.founder);
    await rejected(markRotationCyclePaid(s.daoId, cycle.id, s.officers[1], 'MPESA-LIVE1'), 'LIVE_ACTIVATED');
    expect((await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, cycle.id)))[0].status).toBe('pending_manual_payout');
    // and the ledger no longer settles a proposal payout either
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: '254700000010', amount: '5', currency: 'KES', createdBy: s.founder }, ledgerChain());
    await rejected(settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: 'Z-1' }), 'LIVE_ACTIVATED');
  });
});

// ---------------------------------------------------------------------------
describe('rotation payouts and the one list', () => {
  test('the recipient closes a paid rotation cycle; others cannot; unpaid cycles cannot be confirmed', async () => {
    const s = await seedDao({ officers: 2 });
    const recipient = await seedUser();
    await db.insert(daoMemberships).values({ userId: recipient, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const [cycle] = await db.insert(daoRotationCycles).values({
      daoId: s.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_manual_payout', startDate: new Date(), amountDistributed: '1200',
    } as any).returning();
    await rejected(confirmRotationReceipt({ daoId: s.daoId, cycleId: cycle.id, userId: recipient }), 'BAD_STATE');
    await db.update(daoRotationCycles).set({ status: 'completed', paymentReference: `RC-${uuidv4().slice(0, 8)}`, distributedAt: new Date() } as any).where(eq(daoRotationCycles.id, cycle.id));

    let list = await listDisbursements(s.daoId);
    expect(list.find((d) => d.id === cycle.id)).toMatchObject({ source: 'rotation_cycle', confirmation: 'pending', amount: '1200.00000000' });
    await rejected(confirmRotationReceipt({ daoId: s.daoId, cycleId: cycle.id, userId: s.officers[1] }), 'NOT_THE_RECIPIENT');
    await disputeRotationReceipt({ daoId: s.daoId, cycleId: cycle.id, userId: recipient, reason: 'Nothing received yet' });
    list = await listDisbursements(s.daoId);
    expect(list.find((d) => d.id === cycle.id)?.attention).toBe('disputed');
    await confirmRotationReceipt({ daoId: s.daoId, cycleId: cycle.id, userId: recipient });
    list = await listDisbursements(s.daoId);
    expect(list.find((d) => d.id === cycle.id)).toMatchObject({ confirmation: 'confirmed', attention: null });
  });

  test('a payout nobody has confirmed for too long is flagged', async () => {
    const s = await recordedPayout('254711000222');
    const later = new Date(Date.now() + 30 * 86_400_000);
    expect((await listDisbursements(s.daoId, later))[0].attention).toBe('unconfirmed_too_long');
    expect((await listDisbursements(s.daoId))[0].attention).toBeNull();
  });
});
