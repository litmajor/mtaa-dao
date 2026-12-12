/**
 * Treasury signers: who they are, whether they can still sign, and changing the set.
 *
 *   GET  /health        Which signers look unreachable, and whether the quorum is at risk
 *   GET  /changes       Signer change history for this DAO
 *   POST /request       An officer asks for a swap, add, remove or threshold change, citing the DAO's vote
 *   POST /:id/prepare   The unsigned proposal transaction for a current signer's own wallet
 *   POST /:id/cancel    Withdraw a request before any chain proposal exists
 *   POST /sync          Catch up with the chain (also notices changes made without the platform)
 *
 * Confirming and executing the chain proposal use the existing /onchain/prepare and /onchain/record.
 * The platform never signs anything here.
 */
import express from 'express';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { db } from '../../../../../storage';
import { daoMemberships } from '@shared/schema';
import {
  SignerChangeError,
  cancelChange,
  detectSignerDrift,
  listChanges,
  prepareChange,
  refreshSignerChanges,
  requestChange,
  signerHealth,
} from '../../../../../services/treasurySignerChangeService';
import { SignerFlowError } from '../../../../../services/treasurySignerService';

const router = express.Router({ mergeParams: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = ['swap', 'add', 'remove', 'threshold'];
const REASONS = ['lost_wallet', 'inactive', 'left_dao', 'governance', 'safety'];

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
  if (err instanceof SignerChangeError || err instanceof SignerFlowError) {
    return res.status(err.status).json({ success: false, error: err.message, code: (err as any).code });
  }
  return res.status(500).json({ success: false, error: 'Request failed' });
}

const guard = (operation: string, limit: number) =>
  [authenticate, rateLimitPerUser(operation, limit, '1min')] as const;

router.get('/health', ...guard('treasury-signers-health', 30), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, health: await signerHealth(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.get('/changes', ...guard('treasury-signers-changes', 60), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, changes: await listChanges(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.post('/request', ...guard('treasury-signers-request', 5), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  const b = req.body || {};
  if (!KINDS.includes(b.kind) || !REASONS.includes(b.reason)) {
    return res.status(400).json({ success: false, error: `kind must be one of ${KINDS.join(', ')} and reason one of ${REASONS.join(', ')}` });
  }
  try {
    const change = await requestChange({
      daoId: ctx.daoId, userId: ctx.userId, kind: b.kind, reason: b.reason,
      governanceProposalId: String(b.governanceProposalId || ''),
      oldAddress: b.oldAddress ? String(b.oldAddress) : undefined,
      newUserId: b.newUserId ? String(b.newUserId) : undefined,
      newThreshold: b.newThreshold !== undefined ? Number(b.newThreshold) : undefined,
    });
    res.status(201).json({ success: true, change });
  } catch (err) { fail(res, err); }
});

router.post('/sync', ...guard('treasury-signers-sync', 20), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    await refreshSignerChanges();
    await detectSignerDrift(ctx.daoId);
    res.json({ success: true, changes: await listChanges(ctx.daoId) });
  } catch (err) { fail(res, err); }
});

router.post('/:id/prepare', ...guard('treasury-signers-prepare', 10), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, transaction: await prepareChange({ changeId: String(req.params.id), daoId: ctx.daoId, userId: ctx.userId }) }); } catch (err) { fail(res, err); }
});

router.post('/:id/cancel', ...guard('treasury-signers-cancel', 10), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, change: await cancelChange({ changeId: String(req.params.id), daoId: ctx.daoId, userId: ctx.userId }) }); } catch (err) { fail(res, err); }
});

export default router;
