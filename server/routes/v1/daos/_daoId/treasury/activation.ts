/**
 * Going live: the one-way switch from ledger mode to live mode, and funding a live treasury.
 *
 *   GET  /readiness        What blocks the switch right now
 *   GET  /                 Activation history for this DAO
 *   POST /request          An officer asks to go live, citing the DAO's passed vote
 *   POST /:id/prepare      The unsigned proposal transaction for a signer's own wallet
 *   POST /:id/cancel       Withdraw a request before any chain proposal exists
 *   POST /sync             Catch up with the chain
 *   POST /deposit/prepare  Unsigned approve + deposit transactions for a member's own wallet
 *   POST /deposit/record   Verify a deposit on chain and book it
 *
 * The platform never signs anything here. Signers and members send from their own wallets.
 */
import express from 'express';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { db } from '../../../../../storage';
import { daoMemberships } from '@shared/schema';
import {
  ActivationError,
  cancelActivation,
  checkReadiness,
  detectOutOfBandActivation,
  listActivations,
  prepareActivation,
  prepareDeposit,
  recordDeposit,
  refreshOpenActivations,
  requestActivation,
} from '../../../../../services/treasuryActivationService';
import { SignerFlowError } from '../../../../../services/treasurySignerService';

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
  if (err instanceof ActivationError || err instanceof SignerFlowError) {
    return res.status(err.status).json({ success: false, error: err.message, code: (err as any).code });
  }
  return res.status(500).json({ success: false, error: 'Request failed' });
}

const guard = (operation: string, limit: number) =>
  [authenticate, rateLimitPerUser(operation, limit, '1min')] as const;

router.get('/readiness', ...guard('treasury-activation-readiness', 30), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, readiness: await checkReadiness(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.get('/', ...guard('treasury-activation-list', 60), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, activations: await listActivations(ctx.daoId) }); } catch (err) { fail(res, err); }
});

router.post('/request', ...guard('treasury-activation-request', 5), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    const activation = await requestActivation({ daoId: ctx.daoId, userId: ctx.userId, governanceProposalId: String(req.body?.governanceProposalId || '') });
    res.status(201).json({ success: true, activation });
  } catch (err) { fail(res, err); }
});

router.post('/sync', ...guard('treasury-activation-sync', 20), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try {
    await refreshOpenActivations({ daoId: ctx.daoId });
    await detectOutOfBandActivation(ctx.daoId);
    res.json({ success: true, activations: await listActivations(ctx.daoId) });
  } catch (err) { fail(res, err); }
});

router.post('/deposit/prepare', ...guard('treasury-activation-deposit-prepare', 20), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, ...(await prepareDeposit({ daoId: ctx.daoId, userId: ctx.userId, amount: String(req.body?.amount ?? '') })) }); } catch (err) { fail(res, err); }
});

router.post('/deposit/record', ...guard('treasury-activation-deposit-record', 20), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, ...(await recordDeposit({ daoId: ctx.daoId, userId: ctx.userId, txHash: String(req.body?.txHash || '') })) }); } catch (err) { fail(res, err); }
});

router.post('/:id/prepare', ...guard('treasury-activation-prepare', 10), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, transaction: await prepareActivation({ activationId: String(req.params.id), daoId: ctx.daoId, userId: ctx.userId }) }); } catch (err) { fail(res, err); }
});

router.post('/:id/cancel', ...guard('treasury-activation-cancel', 10), async (req, res) => {
  const ctx = await requireMember(req, res);
  if (!ctx) return;
  try { res.json({ success: true, activation: await cancelActivation({ activationId: String(req.params.id), daoId: ctx.daoId, userId: ctx.userId }) }); } catch (err) { fail(res, err); }
});

export default router;
