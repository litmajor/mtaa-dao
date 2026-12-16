/**
 * Settlements: the withdrawal record behind every approved payout (mounted at /settlements; the
 * older /withdrawals approval endpoints are separate and untouched).
 *
 *   GET  /                      List this DAO's withdrawals
 *   GET  /:id                   One withdrawal with its chain and ledger state
 *   POST /:id/settle-ledger     Record a payout made outside the contract (ledger mode only)
 *   POST /:id/reopen            Start a new on-chain attempt after a failure, cancellation or expiry
 *   GET  /route                 Which rail this DAO's payouts use now, and why
 *   GET  /disbursements         Proposal payouts and rotation payouts in one list, with what needs attention
 *   POST /:id/confirm-receipt   Close a ledger payout: the person paid confirms (or a second officer for an outside payee)
 *   POST /:id/dispute           Say a ledger payout did not arrive or is wrong (accounting is not reversed; officers review)
 *   POST /rotation/:cycleId/confirm-receipt | /dispute   The same for a rotation cycle, by its recipient
 *
 * On-chain withdrawals are not settled here: signers act from their own wallets through /onchain.
 */
import express from 'express';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { db } from '../../../../../storage';
import { daoMemberships } from '@shared/schema';
import {
  WithdrawalError,
  getWithdrawal,
  listWithdrawals,
  reopenWithdrawal,
  settleLedger,
} from '../../../../../services/treasuryWithdrawalService';
import {
  SettlementError,
  confirmReceipt,
  confirmRotationReceipt,
  disputeReceipt,
  disputeRotationReceipt,
  listDisbursements,
  listPayoutReview,
  routeFor,
} from '../../../../../services/settlementService';
import { resolveRotationPayout } from '../../../../../api/rotation_service';

const router = express.Router({ mergeParams: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireMember(req: Request, res: Response): Promise<{ daoId: string; userId: string } | null> {
  const userId = (req as any).user?.id || (req as any).user?.userId;
  if (!userId) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return null;
  }
  const daoId = String((req.params as Record<string, string>).daoId || '');
  if (!UUID.test(daoId)) {
    res.status(400).json({ success: false, error: 'Invalid DAO id' });
    return null;
  }
  const [m] = await db
    .select({ id: daoMemberships.id })
    .from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved')))
    .limit(1);
  if (!m) {
    res.status(404).json({ success: false, error: 'DAO not found' });
    return null;
  }
  return { daoId, userId };
}

function fail(res: Response, err: unknown) {
  if (err instanceof WithdrawalError || err instanceof SettlementError) {
    return res.status(err.status).json({ success: false, error: err.message, code: err.code });
  }
  return res.status(500).json({ success: false, error: 'Withdrawal request failed' });
}

router.get('/', authenticate, rateLimitPerUser('treasury-settlements-list', 60, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawals: await listWithdrawals(ctx.daoId) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/route', authenticate, rateLimitPerUser('treasury-settlements-route', 60, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, route: await routeFor(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.get('/disbursements', authenticate, rateLimitPerUser('treasury-settlements-disbursements', 60, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, disbursements: await listDisbursements(ctx.daoId, new Date(), ctx.userId) }); } catch (err) { fail(res, err); }
});

router.get('/payout-review', authenticate, rateLimitPerUser('treasury-settlements-payout-review', 60, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, items: await listPayoutReview(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.post('/rotation/payouts/:payoutId/resolve', authenticate, rateLimitPerUser('treasury-settlements-rotation-resolve', 5, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  const payoutId = String(req.params.payoutId);
  if (!UUID.test(payoutId)) return res.status(400).json({ success: false, error: 'Invalid payout id' });
  try {
    const result = await resolveRotationPayout({
      daoId: ctx.daoId, payoutId, userId: ctx.userId,
      outcome: req.body?.outcome, receipt: req.body?.receipt, note: req.body?.note,
    });
    res.json({ success: true, result });
  } catch (err) { fail(res, err); }
});

router.post('/rotation/:cycleId/confirm-receipt', authenticate, rateLimitPerUser('treasury-settlements-rotation-confirm', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, cycle: await confirmRotationReceipt({ daoId: ctx.daoId, cycleId: String(req.params.cycleId), userId: ctx.userId }) });
  } catch (err) { fail(res, err); }
});

router.post('/rotation/:cycleId/dispute', authenticate, rateLimitPerUser('treasury-settlements-rotation-dispute', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, cycle: await disputeRotationReceipt({ daoId: ctx.daoId, cycleId: String(req.params.cycleId), userId: ctx.userId, reason: req.body?.reason }) });
  } catch (err) { fail(res, err); }
});

router.post('/:id/confirm-receipt', authenticate, rateLimitPerUser('treasury-settlements-confirm', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawal: await confirmReceipt({ daoId: ctx.daoId, withdrawalId: String(req.params.id), userId: ctx.userId }) });
  } catch (err) { fail(res, err); }
});

router.post('/:id/dispute', authenticate, rateLimitPerUser('treasury-settlements-dispute', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawal: await disputeReceipt({ daoId: ctx.daoId, withdrawalId: String(req.params.id), userId: ctx.userId, reason: req.body?.reason }) });
  } catch (err) { fail(res, err); }
});

router.get('/:id', authenticate, rateLimitPerUser('treasury-settlements-detail', 60, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawal: await getWithdrawal(ctx.daoId, String(req.params.id)) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/:id/settle-ledger', authenticate, rateLimitPerUser('treasury-settlements-ledger-settle', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const w = await settleLedger({
      withdrawalId: String(req.params.id),
      daoId: ctx.daoId,
      userId: ctx.userId,
      evidenceType: req.body?.evidenceType,
      evidenceReference: req.body?.evidenceReference,
    });
    res.json({ success: true, withdrawal: w });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/:id/reopen', authenticate, rateLimitPerUser('treasury-settlements-reopen', 10, '1min'), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const w = await reopenWithdrawal({ withdrawalId: String(req.params.id), daoId: ctx.daoId, userId: ctx.userId });
    res.json({ success: true, withdrawal: w });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
