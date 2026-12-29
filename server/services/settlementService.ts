/**
 * One place that decides how a payout settles, and how it is closed.
 *
 *   routeFor        ledger or on-chain, read from the DAO's treasury (never guessed)
 *   assertLedgerAllowed  the ledger rail closes for good once a DAO's treasury is live, so one payout
 *                   can never be settled by both mechanisms
 *   confirmReceipt / disputeReceipt  closing a ledger payout: the person who was paid confirms, or an
 *                   officer other than the one who recorded it when the payee is outside the DAO
 *   listDisbursements  proposal payouts and rotation payouts in one list, with what needs attention
 *
 * Proposal payouts keep their record in `treasury_withdrawals` and rotation payouts keep theirs in
 * `dao_rotation_cycles` / `dao_rotation_payouts`; this module does not copy them, it puts one rule and
 * one view over both.
 */
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { ethers } from 'ethers';
import { db } from '../db';
import {
  daoMemberships,
  daoRotationCycles,
  daoRotationPayouts,
  daoTreasuryDeployments,
  payoutAnomalies,
  treasuryWithdrawals,
  users,
} from '../../shared/schema';
import { createEthersWithdrawalChain, type WithdrawalChain, type WithdrawalRow } from './treasuryWithdrawalService';
import { isLiveActivated } from './treasuryActivationService';

export class SettlementError extends Error {
  constructor(public status: number, message: string, public code: string) {
    super(message);
    this.name = 'SettlementError';
  }
}

/** An unconfirmed payout older than this is flagged for the officers. */
export const CONFIRM_AFTER_DAYS = Number(process.env.PAYOUT_CONFIRM_AFTER_DAYS || 7);
const isOfficerRole = (m?: { role?: string | null; isAdmin?: boolean | null; isElder?: boolean | null } | null) =>
  !!m && !!(m.isAdmin || m.isElder || ['admin', 'elder', 'treasurer', 'owner'].includes(String(m.role)));

// ---------------------------------------------------------------------------
// Which rail

export async function routeFor(
  daoId: string,
  chain: WithdrawalChain = createEthersWithdrawalChain()
): Promise<{ mode: 'ledger' | 'onchain'; reason: string }> {
  if (await isLiveActivated(daoId)) return { mode: 'onchain', reason: 'The DAO switched its treasury to live mode.' };
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, daoId)).limit(1);
  if (!dep || dep.status !== 'deployed' || !dep.address) {
    return { mode: 'ledger', reason: 'This DAO has no on-chain treasury; payouts are recorded in the ledger.' };
  }
  // The chain decides. If it cannot be read there is no answer, and no payout may be routed on a guess.
  let chainMode: string;
  try {
    chainMode = await chain.treasuryMode(dep.address);
  } catch {
    throw new SettlementError(503, 'The treasury could not be read, so the payout rail cannot be confirmed. Try again shortly.', 'CHAIN_UNAVAILABLE');
  }
  return chainMode === 'live_vault'
    ? { mode: 'onchain', reason: 'The treasury contract is in live mode.' }
    : { mode: 'ledger', reason: 'The treasury contract is still in ledger-only mode.' };
}

/** Throws unless the ledger rail is open for this DAO. Used before any payout is recorded or sent. */
export async function assertLedgerAllowed(daoId: string, chain?: WithdrawalChain): Promise<void> {
  const route = await routeFor(daoId, chain);
  if (route.mode !== 'ledger') {
    throw new SettlementError(409, 'This DAO\'s treasury is live. Payouts settle on chain, not in the ledger.', 'LIVE_ACTIVATED');
  }
}

// ---------------------------------------------------------------------------
// Who is the payee

const digitsTail = (s: string) => {
  if (!/^\+?[0-9\s-]{9,15}$/.test(s.trim())) return null;
  const d = s.replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
};

/** The approved DAO member a payout recipient string refers to (user id, wallet or phone), if any. */
export async function memberForRecipient(daoId: string, recipient: string): Promise<string | null> {
  const r = recipient.trim();
  const tail = digitsTail(r);
  const addr = ethers.isAddress(r) ? r.toLowerCase() : null;
  const conds = [eq(users.id, r)];
  if (addr) conds.push(sql`lower(${users.walletAddress}) = ${addr}`);
  if (tail) conds.push(sql`right(regexp_replace(coalesce(${users.phone}, ''), '\\D', '', 'g'), 9) = ${tail}`);
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(daoMemberships, and(eq(daoMemberships.userId, users.id), eq(daoMemberships.daoId, daoId), eq(daoMemberships.status, 'approved')))
    .where(sql`(${sql.join(conds, sql` OR `)})`)
    .limit(2);
  // Two members for one phone number is ambiguous; treat the payee as unknown rather than pick one.
  return rows.length === 1 ? rows[0].id : null;
}

async function officerOf(daoId: string, userId: string): Promise<boolean> {
  const [m] = await db
    .select({ role: daoMemberships.role, isAdmin: daoMemberships.isAdmin, isElder: daoMemberships.isElder })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  return isOfficerRole(m);
}

// ---------------------------------------------------------------------------
// Closing a ledger payout from an approved proposal

async function whoMayClose(w: WithdrawalRow, userId: string): Promise<'recipient' | 'second_officer'> {
  const payee = await memberForRecipient(w.daoId, w.recipient);
  if (payee) {
    if (payee !== userId) {
      throw new SettlementError(403, 'Only the person who was paid can confirm this payout.', 'NOT_THE_RECIPIENT');
    }
    return 'recipient';
  }
  // The payee is outside the DAO and cannot confirm in the app: a different officer does.
  if (!(await officerOf(w.daoId, userId))) {
    throw new SettlementError(403, 'The payee is outside the DAO, so a different elder or treasurer must confirm.', 'NOT_AUTHORISED');
  }
  if (userId === w.settledBy || userId === w.createdBy) {
    throw new SettlementError(403, 'The officer who recorded the payout cannot also confirm it.', 'SAME_OFFICER');
  }
  return 'second_officer';
}

async function loadLedgerWithdrawal(daoId: string, id: string): Promise<WithdrawalRow> {
  const [w] = await db.select().from(treasuryWithdrawals).where(and(eq(treasuryWithdrawals.id, id), eq(treasuryWithdrawals.daoId, daoId))).limit(1);
  if (!w) throw new SettlementError(404, 'Payout not found', 'NOT_FOUND');
  if (w.settlementMode !== 'ledger') {
    throw new SettlementError(409, 'On-chain payouts are confirmed by the chain, not by a person.', 'WRONG_MODE');
  }
  if (w.state !== 'settled') throw new SettlementError(409, `The payout is ${w.state}; it has not been recorded as paid.`, 'BAD_STATE');
  return w;
}

export async function confirmReceipt(input: { daoId: string; withdrawalId: string; userId: string }): Promise<WithdrawalRow> {
  const w = await loadLedgerWithdrawal(input.daoId, input.withdrawalId);
  if (w.confirmationStatus === 'confirmed') return w; // repeating is harmless
  const kind = await whoMayClose(w, input.userId);
  const [row] = await db
    .update(treasuryWithdrawals)
    .set({
      confirmationStatus: 'confirmed', confirmationKind: kind, confirmedBy: input.userId, confirmedAt: new Date(),
      disputedAt: null, disputeReason: null, updatedAt: new Date(),
    })
    .where(and(eq(treasuryWithdrawals.id, w.id), inArray(sql`coalesce(${treasuryWithdrawals.confirmationStatus}, 'pending')`, ['pending', 'disputed'])))
    .returning();
  return row ?? (await loadLedgerWithdrawal(input.daoId, input.withdrawalId));
}

/** "I was not paid" or "the amount is wrong". Accounting is not reversed here; officers review it. */
export async function disputeReceipt(input: { daoId: string; withdrawalId: string; userId: string; reason: string }): Promise<WithdrawalRow> {
  const reason = String(input.reason || '').trim();
  if (reason.length < 5 || reason.length > 500) throw new SettlementError(400, 'Say what is wrong, in 5 to 500 characters.', 'BAD_REASON');
  const w = await loadLedgerWithdrawal(input.daoId, input.withdrawalId);
  if (w.confirmationStatus === 'confirmed') {
    throw new SettlementError(409, 'This payout was already confirmed.', 'ALREADY_CONFIRMED');
  }
  await whoMayClose(w, input.userId);
  const [row] = await db
    .update(treasuryWithdrawals)
    .set({ confirmationStatus: 'disputed', disputedAt: new Date(), disputeReason: reason, updatedAt: new Date() })
    .where(and(eq(treasuryWithdrawals.id, w.id), inArray(sql`coalesce(${treasuryWithdrawals.confirmationStatus}, 'pending')`, ['pending', 'disputed'])))
    .returning();
  return row ?? (await loadLedgerWithdrawal(input.daoId, input.withdrawalId));
}

// ---------------------------------------------------------------------------
// Closing a rotation payout: the recipient is always a member

async function loadPaidCycle(daoId: string, cycleId: string) {
  const [c] = await db.select().from(daoRotationCycles).where(and(eq(daoRotationCycles.id, cycleId), eq(daoRotationCycles.daoId, daoId))).limit(1);
  if (!c) throw new SettlementError(404, 'Rotation cycle not found', 'NOT_FOUND');
  if (c.status !== 'completed') throw new SettlementError(409, `The cycle is ${c.status}; it has not been paid yet.`, 'BAD_STATE');
  return c;
}

export async function confirmRotationReceipt(input: { daoId: string; cycleId: string; userId: string }) {
  const c = await loadPaidCycle(input.daoId, input.cycleId);
  if (c.recipientUserId !== input.userId) throw new SettlementError(403, 'Only the cycle\'s recipient can confirm it.', 'NOT_THE_RECIPIENT');
  if (c.recipientConfirmedAt) return c;
  const [row] = await db
    .update(daoRotationCycles)
    .set({ recipientConfirmedAt: new Date(), recipientDisputedAt: null, recipientDisputeReason: null, updatedAt: new Date() })
    .where(eq(daoRotationCycles.id, c.id))
    .returning();
  return row;
}

export async function disputeRotationReceipt(input: { daoId: string; cycleId: string; userId: string; reason: string }) {
  const reason = String(input.reason || '').trim();
  if (reason.length < 5 || reason.length > 500) throw new SettlementError(400, 'Say what is wrong, in 5 to 500 characters.', 'BAD_REASON');
  const c = await loadPaidCycle(input.daoId, input.cycleId);
  if (c.recipientUserId !== input.userId) throw new SettlementError(403, 'Only the cycle\'s recipient can dispute it.', 'NOT_THE_RECIPIENT');
  if (c.recipientConfirmedAt) throw new SettlementError(409, 'This payout was already confirmed.', 'ALREADY_CONFIRMED');
  const [row] = await db
    .update(daoRotationCycles)
    .set({ recipientDisputedAt: new Date(), recipientDisputeReason: reason, updatedAt: new Date() })
    .where(eq(daoRotationCycles.id, c.id))
    .returning();
  return row;
}

// ---------------------------------------------------------------------------
// One view

export interface Disbursement {
  source: 'proposal' | 'rotation_cycle';
  id: string;
  proposalId?: string | null;
  mode: 'ledger' | 'onchain';
  state: string;
  recipient: string;
  amount: string;
  currency: string;
  evidence: string | null;
  confirmation: 'confirmed' | 'pending' | 'disputed' | 'not_required';
  attention: 'disputed' | 'unconfirmed_too_long' | null;
  /** Whether the person asking may confirm or dispute this payout, and in what capacity. */
  viewer: { canConfirm: boolean; as: 'recipient' | 'second_officer' | null };
  at: Date;
}

async function viewerMayClose(w: WithdrawalRow, confirmation: Disbursement['confirmation'], viewerUserId?: string): Promise<Disbursement['viewer']> {
  const none = { canConfirm: false, as: null } as const;
  if (!viewerUserId || w.settlementMode !== 'ledger' || w.state !== 'settled' || !['pending', 'disputed'].includes(confirmation)) return none;
  try {
    return { canConfirm: true, as: await whoMayClose(w, viewerUserId) };
  } catch {
    return none;
  }
}

export async function listDisbursements(daoId: string, now = new Date(), viewerUserId?: string): Promise<Disbursement[]> {
  const stale = new Date(now.getTime() - CONFIRM_AFTER_DAYS * 86_400_000);
  const withdrawals = await db.select().from(treasuryWithdrawals).where(eq(treasuryWithdrawals.daoId, daoId)).orderBy(desc(treasuryWithdrawals.createdAt)).limit(100);
  const cycles = await db
    .select()
    .from(daoRotationCycles)
    .where(and(eq(daoRotationCycles.daoId, daoId), inArray(daoRotationCycles.status, ['pending_manual_payout', 'pending_b2c_payout', 'pending_on_chain_confirmation', 'completed'])))
    .orderBy(desc(daoRotationCycles.createdAt))
    .limit(100);

  const out: Disbursement[] = [];
  for (const w of withdrawals) {
    const confirmation: Disbursement['confirmation'] =
      w.settlementMode === 'onchain' ? 'not_required' : w.state !== 'settled' ? 'not_required' : (w.confirmationStatus as any) ?? 'pending';
    out.push({
      source: 'proposal', id: w.id, proposalId: w.proposalId, mode: w.settlementMode as 'ledger' | 'onchain', state: w.state, recipient: w.recipient,
      amount: String(w.amount), currency: w.currency, evidence: w.evidenceReference ?? w.executionTxHash ?? null, confirmation,
      attention: confirmation === 'disputed' ? 'disputed' : confirmation === 'pending' && w.settledAt && w.settledAt < stale ? 'unconfirmed_too_long' : null,
      viewer: await viewerMayClose(w, confirmation, viewerUserId),
      at: w.createdAt,
    });
  }
  for (const c of cycles) {
    const paid = c.status === 'completed';
    const confirmation: Disbursement['confirmation'] = !paid ? 'not_required' : c.recipientConfirmedAt ? 'confirmed' : c.recipientDisputedAt ? 'disputed' : 'pending';
    out.push({
      source: 'rotation_cycle', id: c.id, mode: c.status === 'pending_on_chain_confirmation' ? 'onchain' : 'ledger', state: String(c.status),
      recipient: c.recipientUserId, amount: String(c.amountDistributed ?? '0'), currency: 'KES', evidence: c.paymentReference ?? null, confirmation,
      attention: confirmation === 'disputed' ? 'disputed' : confirmation === 'pending' && c.distributedAt && c.distributedAt < stale ? 'unconfirmed_too_long' : null,
      viewer: { canConfirm: !!viewerUserId && paid && !c.recipientConfirmedAt && c.recipientUserId === viewerUserId, as: !!viewerUserId && c.recipientUserId === viewerUserId ? 'recipient' : null },
      at: c.createdAt as Date,
    });
  }
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}


// ---------------------------------------------------------------------------
// M-Pesa payouts whose outcome needs a person

export type PayoutReviewKind = 'outcome_unknown' | 'paid_but_marked_failed';

export interface PayoutReviewItem {
  kind: PayoutReviewKind;
  payoutId: string | null;
  cycleId: string | null;
  amountKes: number | null;
  status: string | null;
  since: Date;
  /** What an officer should do, in words. */
  action: string;
}

/**
 * Rotation payouts still unresolved well after they were requested, and successes reported for payouts marked
 * failed. (A callback with no matching payout belongs to no DAO, so it is kept in `payout_anomalies` for platform
 * operators, not shown to every DAO.) Nothing here is retried automatically: an officer checks the M-Pesa statement and resolves it.
 */
export async function listPayoutReview(daoId: string, now = new Date(), stuckAfterHours = Number(process.env.PAYOUT_STUCK_AFTER_HOURS || 2)): Promise<PayoutReviewItem[]> {
  const cutoff = new Date(now.getTime() - stuckAfterHours * 3_600_000);
  const payouts = await db.select().from(daoRotationPayouts).where(and(
    eq(daoRotationPayouts.daoId, daoId),
    inArray(daoRotationPayouts.status, ['initiating', 'unknown', 'accepted'])
  ));
  const anomalies = await db.select().from(payoutAnomalies).where(and(eq(payoutAnomalies.daoId, daoId), eq(payoutAnomalies.status, 'open')));

  const out: PayoutReviewItem[] = [];
  for (const p of payouts) {
    const requested = new Date(p.requestedAt ?? p.createdAt ?? now);
    if (requested > cutoff) continue;
    out.push({
      kind: 'outcome_unknown', payoutId: p.id, cycleId: p.cycleId, amountKes: p.amountKes, status: p.status, since: requested,
      action: 'Check the M-Pesa statement. If the money left, record the receipt. If it did not, wait for the safety period and declare it not paid.',
    });
  }
  for (const a of anomalies.filter((x) => x.kind === 'success_after_failed')) {
    out.push({
      kind: 'paid_but_marked_failed', payoutId: a.payoutId, cycleId: null, amountKes: null, status: 'failed', since: a.createdAt,
      action: 'Safaricom reports this payout as paid although it was marked failed. Do not pay it again. Record the receipt to close the cycle.',
    });
  }
  return out.sort((a, b) => b.since.getTime() - a.since.getTime());
}
