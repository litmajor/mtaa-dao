/**
 * Non-custodial treasury signing.
 *
 *   GET  /state    Treasury deployment state and what the caller can do
 *   POST /prepare  Build the transaction a signer must send from their own wallet
 *   POST /record   Verify a transaction the signer sent, then record it
 *   GET  /actions  Recorded signer transactions for this DAO
 *
 * MtaaDAO never signs for a member. Every check that matters is made against the chain.
 */
import express from 'express';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { db } from '../../../../../storage';
import { daoMemberships, daoTreasuryDeployments } from '@shared/schema';
import {
  SignerFlowError,
  listActions,
  prepareSignerTx,
  recordSignerTx,
  refreshAction,
} from '../../../../../services/treasurySignerService';

const router = express.Router({ mergeParams: true });

const daoIdOf = (req: Request) => String((req.params as Record<string, string>).daoId || '');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireMember(req: Request, res: Response): Promise<{ daoId: string; userId: string } | null> {
  const userId = (req as any).user?.id || (req as any).user?.userId;
  if (!userId) {
    res.status(401).json({ success: false, error: 'Authentication required' });
    return null;
  }
  const daoId = daoIdOf(req);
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
    // Same answer as a missing DAO: do not reveal which DAOs exist.
    res.status(404).json({ success: false, error: 'DAO not found' });
    return null;
  }
  return { daoId, userId };
}

function fail(res: Response, err: unknown) {
  if (err instanceof SignerFlowError) {
    return res.status(err.status).json({ success: false, error: err.message, code: err.code });
  }
  return res.status(500).json({ success: false, error: 'Treasury signing request failed' });
}

router.get('/state', authenticate, rateLimitPerUser('treasury-onchain-state', 60, '1min'), async (req: Request, res: Response) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  const [dep] = await db.select().from(daoTreasuryDeployments).where(eq(daoTreasuryDeployments.daoId, ctx.daoId)).limit(1);
  res.json({
    success: true,
    data: {
      status: dep?.status ?? 'not_deployed',
      controlType: dep?.controlType ?? 'application_approval',
      address: dep?.status === 'deployed' ? dep.address : null,
      chainId: dep?.chainId ?? null,
      requiredSignatures: dep?.requiredSignatures ?? null,
      verifiedAt: dep?.verifiedAt ?? null,
      failureReason: dep?.status === 'failed' ? dep.failureReason : null,
    },
  });
});

router.post('/prepare', authenticate, rateLimitPerUser('treasury-onchain-prepare', 30, '1min'), async (req: Request, res: Response) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const tx = await prepareSignerTx({
      daoId: ctx.daoId,
      userId: ctx.userId,
      action: String(req.body?.action ?? ''),
      params: (req.body?.params as Record<string, unknown>) ?? {},
    });
    res.json({ success: true, data: tx });
  } catch (err) {
    fail(res, err);
  }
});

router.post('/record', authenticate, rateLimitPerUser('treasury-onchain-record', 30, '1min'), async (req: Request, res: Response) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const row = await recordSignerTx({ daoId: ctx.daoId, userId: ctx.userId, txHash: String(req.body?.txHash ?? '') });
    res.status(201).json({ success: true, data: row });
  } catch (err) {
    fail(res, err);
  }
});

router.get('/actions', authenticate, rateLimitPerUser('treasury-onchain-actions', 60, '1min'), async (req: Request, res: Response) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  const rows = await listActions(ctx.daoId, Number(req.query.limit) || 50);
  res.json({ success: true, data: rows });
});

router.post('/actions/:actionId/refresh', authenticate, rateLimitPerUser('treasury-onchain-refresh', 30, '1min'), async (req: Request, res: Response) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const rows = await listActions(ctx.daoId, 200);
    const target = rows.find((r) => r.id === req.params.actionId);
    if (!target) return res.status(404).json({ success: false, error: 'Action not found' });
    res.json({ success: true, data: await refreshAction(target.id) });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
