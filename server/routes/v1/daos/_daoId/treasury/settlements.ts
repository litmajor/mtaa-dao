/**
 * Settlements: the withdrawal record behind every approved payout (mounted at /settlements; the
 * older /withdrawals approval endpoints are separate and untouched).
 *
 *   GET  /                      List this DAO's withdrawals
 *   GET  /:id                   One withdrawal with its chain and ledger state
 *   POST /:id/settle-ledger     Record a payout made outside the contract (ledger mode only)
 *   POST /:id/reopen            Start a new on-chain attempt after a failure, cancellation or expiry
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
  if (err instanceof WithdrawalError) return res.status(err.status).json({ success: false, error: err.message, code: err.code });
  return res.status(500).json({ success: false, error: 'Withdrawal request failed' });
}

router.get('/', authenticate, rateLimitPerUser(60, 60), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawals: await listWithdrawals(ctx.daoId) });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/:id', authenticate, rateLimitPerUser(60, 60), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    res.json({ success: true, withdrawal: await getWithdrawal(ctx.daoId, String(req.params.id)) });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/:id/settle-ledger', authenticate, rateLimitPerUser(10, 60), async (req, res) => {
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

router.post('/:id/reopen', authenticate, rateLimitPerUser(10, 60), async (req, res) => {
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
