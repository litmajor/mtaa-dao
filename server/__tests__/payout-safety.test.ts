/**
 * One receipt pays one thing, and an M-Pesa payout whose outcome is unknown never silently becomes a second payout.
 * Database only; Daraja is faked.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { v4 as uuidv4 } from 'uuid';
import { eq } from 'drizzle-orm';
import { db } from '../db';
import {
  daoContributionTypes, daoContributions, daoMemberships, daoRotationCycles, daoRotationPayouts, payoutAnomalies,
} from '../../shared/schema';
import { createWithdrawal, settleLedger, type WithdrawalChain } from '../services/treasuryWithdrawalService';
import { listPayoutReview } from '../services/settlementService';
import { markRotationCyclePaid, reconcileRotationB2cCallback, resolveRotationPayout } from '../api/rotation_service';
import { initiateDarajaB2cPayout } from '../services/mpesaB2cPayoutService';
import { seedApprovedProposal, seedDao, seedUser } from './helpers/treasuryTestKit';

const rejected = async (p: Promise<unknown>, code: string) => {
  const err = await p.then(() => null, (e) => e);
  expect(err, 'expected a rejection').toBeTruthy();
  expect((err as any).code).toBe(code);
};
const ledgerChain = { treasuryMode: async () => 'ledger_only' } as unknown as WithdrawalChain;
const TOKEN = 'test-callback-token';

async function cycleWithPayout(status: string, requestedAgoHours = 0) {
  const s = await seedDao({ officers: 3 });
  const recipient = await seedUser();
  await db.insert(daoMemberships).values({ userId: recipient, daoId: s.daoId, role: 'member', status: 'approved' } as any);
  const [cycle] = await db.insert(daoRotationCycles).values({
    daoId: s.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_b2c_payout', startDate: new Date(), amountDistributed: '1000',
  } as any).returning();
  const [type] = await db.insert(daoContributionTypes).values({ daoId: s.daoId, name: 'contribution' } as any).returning();
  await db.insert(daoContributions).values({
    daoId: s.daoId, contributorId: s.officers[0], contributionTypeId: type.id, requiredApprovals: 1, amount: '1000', currency: 'KES', status: 'rotation_pending', metadata: { rotationCycleId: cycle.id },
  } as any);
  const [payout] = await db.insert(daoRotationPayouts).values({
    daoId: s.daoId, cycleId: cycle.id, recipientPhone: '254711000222', amountKes: 1000, treasurerId: s.officers[0], elderId: s.officers[1],
    status, conversationId: null, originatorConversationId: null, requestedAt: new Date(Date.now() - requestedAgoHours * 3_600_000),
  } as any).returning();
  return { ...s, recipient, cycle, payout };
}

const successCallback = (originator: string, conversation: string, amount: number, receipt: string) => ({
  Result: {
    ResultCode: 0, ResultDesc: 'ok', OriginatorConversationID: originator, ConversationID: conversation, TransactionID: receipt,
    ResultParameters: { ResultParameter: [{ Key: 'TransactionAmount', Value: amount }, { Key: 'TransactionReceipt', Value: receipt }] },
  },
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('one receipt pays one thing', () => {
  test('a receipt used for a rotation cycle cannot prove a ledger withdrawal, in any letter case', async () => {
    const ref = `QWE${uuidv4().slice(0, 7).toUpperCase()}`;
    const s = await seedDao({ officers: 3 });
    const recipient = await seedUser();
    await db.insert(daoMemberships).values({ userId: recipient, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const [cycle] = await db.insert(daoRotationCycles).values({
      daoId: s.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_manual_payout', startDate: new Date(), amountDistributed: '0',
    } as any).returning();
    await markRotationCyclePaid(s.daoId, cycle.id, s.officers[1], ref);

    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: '254711000333', amount: '10', currency: 'KES', createdBy: s.founder }, ledgerChain);
    await rejected(settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: ` ${ref.toLowerCase()} ` }), 'EVIDENCE_REUSED');
    expect((await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, cycle.id)))[0].paymentReference).toBe(ref);
  });

  test('a receipt used for a ledger withdrawal cannot prove a rotation cycle in another DAO', async () => {
    const ref = `ZXC${uuidv4().slice(0, 7).toUpperCase()}`;
    const a = await seedDao({ officers: 3 });
    const p = await seedApprovedProposal(a.daoId, a.founder);
    const w = await createWithdrawal({ daoId: a.daoId, proposalId: p.proposalId, recipient: '254711000444', amount: '10', currency: 'KES', createdBy: a.founder }, ledgerChain);
    await settleLedger({ withdrawalId: w.id, daoId: a.daoId, userId: a.officers[1], evidenceType: 'manual', evidenceReference: ref });

    const b = await seedDao({ officers: 3 });
    const recipient = await seedUser();
    await db.insert(daoMemberships).values({ userId: recipient, daoId: b.daoId, role: 'member', status: 'approved' } as any);
    const [cycle] = await db.insert(daoRotationCycles).values({
      daoId: b.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_manual_payout', startDate: new Date(), amountDistributed: '0',
    } as any).returning();
    await rejected(markRotationCyclePaid(b.daoId, cycle.id, b.officers[1], ref.toLowerCase()), 'REFERENCE_REUSED');
    expect((await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, cycle.id)))[0].status).toBe('pending_manual_payout');
  });

  test('two requests with the same receipt at once: exactly one wins', async () => {
    const ref = `RACE${uuidv4().slice(0, 6).toUpperCase()}`;
    const s = await seedDao({ officers: 3 });
    const recipient = await seedUser();
    await db.insert(daoMemberships).values({ userId: recipient, daoId: s.daoId, role: 'member', status: 'approved' } as any);
    const [cycle] = await db.insert(daoRotationCycles).values({
      daoId: s.daoId, cycleNumber: 1, recipientUserId: recipient, status: 'pending_manual_payout', startDate: new Date(), amountDistributed: '0',
    } as any).returning();
    const p = await seedApprovedProposal(s.daoId, s.founder);
    const w = await createWithdrawal({ daoId: s.daoId, proposalId: p.proposalId, recipient: '254711000555', amount: '10', currency: 'KES', createdBy: s.founder }, ledgerChain);
    const results = await Promise.allSettled([
      markRotationCyclePaid(s.daoId, cycle.id, s.officers[1], ref),
      settleLedger({ withdrawalId: w.id, daoId: s.daoId, userId: s.officers[1], evidenceType: 'manual', evidenceReference: ref }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('Daraja answers that may still mean "sent"', () => {
  const envOk = () => {
    for (const [k, v] of Object.entries({
      MPESA_B2C_ENABLED: 'true', MPESA_CONSUMER_KEY: 'k', MPESA_CONSUMER_SECRET: 's', MPESA_B2C_INITIATOR_NAME: 'i',
      MPESA_B2C_SECURITY_CREDENTIAL: 'c', MPESA_BUSINESS_SHORTCODE: '600000', MPESA_B2C_RESULT_URL: 'https://example.org/r',
      MPESA_B2C_TIMEOUT_URL: 'https://example.org/t', MPESA_B2C_CALLBACK_TOKEN: TOKEN,
    })) vi.stubEnv(k, v);
  };
  const daraja = (status: number, body: unknown = {}) => vi.stubGlobal('fetch', vi.fn(async (url: string) =>
    String(url).includes('oauth') ? new Response(JSON.stringify({ access_token: 't' }), { status: 200 }) : new Response(JSON.stringify(body), { status })));
  const ask = () => initiateDarajaB2cPayout({ phone: '254711000222', amountKes: 100, payoutId: uuidv4(), cycleNumber: 1 });

  test('a server error or gateway timeout is unknown, never "rejected"', async () => {
    envOk();
    for (const status of [500, 502, 503, 504]) {
      daraja(status);
      expect(await ask(), `HTTP ${status}`).toMatchObject({ accepted: false, ambiguous: true });
    }
  });
  test('a client error is a definite refusal; an accepted request carries its ids', async () => {
    envOk();
    daraja(400);
    expect(await ask()).toMatchObject({ accepted: false, ambiguous: false });
    daraja(200, { ResponseCode: '0', ConversationID: 'c1', OriginatorConversationID: 'o1' });
    expect(await ask()).toMatchObject({ accepted: true, conversationId: 'c1' });
  });
});

describe('callbacks the platform cannot place', () => {
  test('a callback with unknown ids is kept for reconciliation, once, and acknowledged', async () => {
    vi.stubEnv('MPESA_B2C_CALLBACK_TOKEN', TOKEN);
    const o = `o-${uuidv4()}`; const c = `c-${uuidv4()}`;
    const first = await reconcileRotationB2cCallback(successCallback(o, c, 500, 'RCPT0001'), TOKEN);
    expect(first.status).toBe('orphan');
    await reconcileRotationB2cCallback(successCallback(o, c, 500, 'RCPT0001'), TOKEN); // Safaricom retries
    expect((await db.select().from(payoutAnomalies).where(eq(payoutAnomalies.originatorConversationId, o)))).toHaveLength(1);
  });

  test('a success for a payout we marked failed is recorded, changes nothing, and is shown for review', async () => {
    vi.stubEnv('MPESA_B2C_CALLBACK_TOKEN', TOKEN);
    const s = await cycleWithPayout('failed');
    const o = `o-${uuidv4()}`; const c = `c-${uuidv4()}`;
    await db.update(daoRotationPayouts).set({ originatorConversationId: o, conversationId: c }).where(eq(daoRotationPayouts.id, s.payout.id));
    await db.update(daoRotationCycles).set({ status: 'pending_manual_payout' }).where(eq(daoRotationCycles.id, s.cycle.id));

    const r = await reconcileRotationB2cCallback(successCallback(o, c, 1000, 'RCPT0002'), TOKEN);
    expect(r).toMatchObject({ status: 'failed', duplicate: true, anomaly: true });
    expect((await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, s.cycle.id)))[0].status).toBe('pending_manual_payout');
    const review = await listPayoutReview(s.daoId);
    expect(review.map((i) => i.kind)).toContain('paid_but_marked_failed');
  });
});

describe('resolving a payout whose outcome is unknown', () => {
  test('a payout still unknown after the wait shows up for review, a recent one does not', async () => {
    const old = await cycleWithPayout('unknown', 5);
    expect((await listPayoutReview(old.daoId)).map((i) => i.kind)).toEqual(['outcome_unknown']);
    const fresh = await cycleWithPayout('accepted', 0);
    expect(await listPayoutReview(fresh.daoId)).toEqual([]);
  });

  test('"paid" needs the statement receipt, finishes the cycle once, and the receipt cannot be reused', async () => {
    const s = await cycleWithPayout('unknown', 5);
    const base = { daoId: s.daoId, payoutId: s.payout.id, outcome: 'paid' as const, note: 'Seen on the 12 Dec statement' };
    await rejected(resolveRotationPayout({ ...base, userId: s.officers[2], receipt: '' }), 'BAD_RECEIPT');
    await rejected(resolveRotationPayout({ ...base, userId: s.recipient, receipt: 'ABC12345XY' }), 'NOT_AUTHORISED');
    await rejected(resolveRotationPayout({ ...base, userId: s.member, receipt: 'ABC12345XY' }), 'NOT_AUTHORISED');
    const receipt = `ST${uuidv4().slice(0, 8).toUpperCase()}`;
    const done = await resolveRotationPayout({ ...base, userId: s.officers[2], receipt });
    expect(done).toMatchObject({ status: 'succeeded', duplicate: false });
    expect((await resolveRotationPayout({ ...base, userId: s.officers[2], receipt })).duplicate).toBe(true);
    const [cycle] = await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, s.cycle.id));
    expect(cycle).toMatchObject({ status: 'completed', paymentReference: receipt });
    const [contribution] = await db.select().from(daoContributions).where(eq(daoContributions.daoId, s.daoId));
    expect(contribution.status).toBe('completed');

    const other = await cycleWithPayout('unknown', 5);
    await rejected(resolveRotationPayout({ daoId: other.daoId, payoutId: other.payout.id, userId: other.officers[2], outcome: 'paid', receipt: receipt.toLowerCase(), note: 'Seen on the statement' }), 'REFERENCE_REUSED');
  });

  test('"not paid" is refused until the safety wait has passed, then re-opens the cycle for another attempt', async () => {
    const early = await cycleWithPayout('unknown', 3);
    await rejected(resolveRotationPayout({ daoId: early.daoId, payoutId: early.payout.id, userId: early.officers[2], outcome: 'not_paid', note: 'No debit on the statement' }), 'TOO_EARLY');
    expect((await db.select().from(daoRotationPayouts).where(eq(daoRotationPayouts.id, early.payout.id)))[0].status).toBe('unknown');

    const late = await cycleWithPayout('unknown', 30);
    await rejected(resolveRotationPayout({ daoId: late.daoId, payoutId: late.payout.id, userId: late.officers[2], outcome: 'not_paid', note: 'short' }), 'BAD_NOTE');
    const r = await resolveRotationPayout({ daoId: late.daoId, payoutId: late.payout.id, userId: late.officers[2], outcome: 'not_paid', note: 'No debit on the statement through the 12th' });
    expect(r).toMatchObject({ status: 'failed', duplicate: false });
    const [cycle] = await db.select().from(daoRotationCycles).where(eq(daoRotationCycles.id, late.cycle.id));
    expect(cycle.status).toBe('pending_manual_payout');
    const [payout] = await db.select().from(daoRotationPayouts).where(eq(daoRotationPayouts.id, late.payout.id));
    expect(payout).toMatchObject({ status: 'failed', resolvedBy: late.officers[2] });
  });

  test('a success callback that arrives after the officer resolved "paid" is a harmless duplicate', async () => {
    vi.stubEnv('MPESA_B2C_CALLBACK_TOKEN', TOKEN);
    const s = await cycleWithPayout('unknown', 5);
    const o = `o-${uuidv4()}`; const c = `c-${uuidv4()}`;
    await db.update(daoRotationPayouts).set({ originatorConversationId: o, conversationId: c }).where(eq(daoRotationPayouts.id, s.payout.id));
    await resolveRotationPayout({ daoId: s.daoId, payoutId: s.payout.id, userId: s.officers[2], outcome: 'paid', receipt: `LT${uuidv4().slice(0, 8)}`, note: 'Seen on the statement' });
    const r = await reconcileRotationB2cCallback(successCallback(o, c, 1000, 'LATE0001'), TOKEN);
    expect(r).toMatchObject({ status: 'succeeded', duplicate: true });
  });
});
