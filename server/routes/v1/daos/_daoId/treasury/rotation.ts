/**
 * Live rotation and member standing (mounted at /rotation). Nothing here signs: module calls are returned
 * unsigned for the member's own wallet, and the chain decides. /sync only reads the chain.
 *
 *   GET  /plan?contribution=&minimumBps=   The rotation signers would be asked to approve
 *   GET  /state                            The module's state for this treasury, with the caller's own position
 *   POST /prepare                          { action, params } -> unsigned module call for the caller's wallet
 *   POST /sync                             Index settled module events and apply their effects (idempotent)
 *   GET  /events                           Recorded module events
 *   GET  /standing                         Member standing (misses, restrictions)
 *   POST /standing/:userId/restore         Another officer restores a member's standing, with a written reason
 */
import express from 'express';
import type { Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { authenticate } from '../../../../../auth';
import { rateLimitPerUser } from '../../../../../middleware/rateLimit';
import { db } from '../../../../../storage';
import { daoMemberships } from '@shared/schema';
import {
  LiveRotationError, listLiveRotationEvents, planRotation, prepareModuleCall, rotationState, syncLiveRotation,
  type ModuleAction,
} from '../../../../../services/liveRotationService';
import { StandingError, listStanding, restoreStanding } from '../../../../../services/memberStandingService';

const router = express.Router({ mergeParams: true });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OFFICER = new Set(['admin', 'elder', 'treasurer', 'owner', 'founder']);
const ACTIONS = new Set<ModuleAction>(['proposeSetup', 'confirmAction', 'proposeReplaceMember', 'proposeCancel', 'claimContribution', 'requestPayout', 'releasePayout', 'syncPayout']);

async function requireMember(req: Request, res: Response): Promise<{ daoId: string; userId: string; role: string } | null> {
  const userId = (req as any).user?.id || (req as any).user?.userId;
  if (!userId) { res.status(401).json({ success: false, error: 'Authentication required' }); return null; }
  const daoId = String((req.params as Record<string, string>).daoId || '');
  if (!UUID.test(daoId)) { res.status(400).json({ success: false, error: 'Invalid DAO id' }); return null; }
  const [m] = await db.select({ role: daoMemberships.role }).from(daoMemberships)
    .where(and(eq(daoMemberships.daoId, daoId), eq(daoMemberships.userId, userId), eq(daoMemberships.status, 'approved'))).limit(1);
  if (!m) { res.status(404).json({ success: false, error: 'DAO not found' }); return null; }
  return { daoId, userId, role: String(m.role || 'member') };
}

function fail(res: Response, err: unknown) {
  if (err instanceof LiveRotationError || err instanceof StandingError) {
    return res.status((err as any).status || 400).json({ success: false, error: err.message, code: (err as any).code });
  }
  return res.status(500).json({ success: false, error: 'Rotation request failed' });
}

router.get('/plan', authenticate, rateLimitPerUser('dao-rotation-plan', 30, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  try {
    const mb = req.query.minimumBps !== undefined ? Number(req.query.minimumBps) : undefined;
    const plan = await planRotation(c.daoId, { contribution: req.query.contribution ? String(req.query.contribution) : undefined, minimumBps: mb });
    res.json({ success: true, data: plan });
  } catch (e) { fail(res, e); }
});

router.get('/state', authenticate, rateLimitPerUser('dao-rotation-state', 60, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  try { res.json({ success: true, data: await rotationState(c.daoId, c.userId) }); } catch (e) { fail(res, e); }
});

router.post('/prepare', authenticate, rateLimitPerUser('dao-rotation-prepare', 30, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  const action = String(req.body?.action || '') as ModuleAction;
  if (!ACTIONS.has(action)) return res.status(400).json({ success: false, error: 'Unknown action', code: 'BAD_REQUEST' });
  try {
    res.json({ success: true, data: await prepareModuleCall({ daoId: c.daoId, userId: c.userId, action, params: req.body?.params || {} }) });
  } catch (e) { fail(res, e); }
});

router.post('/sync', authenticate, rateLimitPerUser('dao-rotation-sync', 10, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  try { res.json({ success: true, data: await syncLiveRotation(c.daoId) }); } catch (e) { fail(res, e); }
});

router.get('/events', authenticate, rateLimitPerUser('dao-rotation-events', 30, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  try { res.json({ success: true, data: await listLiveRotationEvents(c.daoId, Number(req.query.limit) || 100) }); } catch (e) { fail(res, e); }
});

router.get('/standing', authenticate, rateLimitPerUser('dao-rotation-standing', 30, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  try { res.json({ success: true, data: await listStanding(c.daoId) }); } catch (e) { fail(res, e); }
});

router.post('/standing/:userId/restore', authenticate, rateLimitPerUser('dao-rotation-restore', 10, '60s'), async (req, res) => {
  const c = await requireMember(req, res); if (!c) return;
  if (!OFFICER.has(c.role.toLowerCase())) return res.status(403).json({ success: false, error: 'Only an officer can restore standing', code: 'FORBIDDEN' });
  try {
    const row = await restoreStanding({ daoId: c.daoId, userId: String(req.params.userId), byUserId: c.userId, note: String(req.body?.note || '') });
    res.json({ success: true, data: row });
  } catch (e) { fail(res, e); }
});

export default router;
