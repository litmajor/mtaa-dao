/**
 * ════════════════════════════════════════════════════════════════════════════════
 * YUKI Risk Router
 * ════════════════════════════════════════════════════════════════════════════════
 *
 * Mount point: /v1/yuki/risk
 * Handles DB-persisted user-level risk settings & kill switch enforced by CexRiskService.
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { authenticateToken } from '../../../middleware/auth';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';
import { cexRiskService } from '../../../services/cexRiskService';

const router = Router();

router.use(authenticateToken as any);

/**
 * GET /v1/yuki/risk/settings
 */
router.get('/settings', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id || (req as any).user?.sub;
    if (!userId) {
      return res.status(401).json(ApiResponse.error('Authentication required'));
    }
    const settings = await cexRiskService.getRiskSettings(userId);
    return res.json(ApiResponse.success(settings));
  } catch (error) {
    logger.error('Failed to fetch risk settings', { error });
    return res.status(500).json(ApiResponse.error('Failed to fetch risk settings'));
  }
});

/**
 * PUT /v1/yuki/risk/settings
 */
router.put('/settings', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id || (req as any).user?.sub;
    if (!userId) {
      return res.status(401).json(ApiResponse.error('Authentication required'));
    }
    const settings = await cexRiskService.updateRiskSettings(userId, req.body);
    return res.json(ApiResponse.success(settings));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error(`Invalid risk settings payload: ${error.errors.map((e) => e.message).join(', ')}`));
    }
    logger.error('Failed to update risk settings', { error });
    return res.status(500).json(ApiResponse.error('Failed to update risk settings'));
  }
});

/**
 * POST /v1/yuki/risk/kill-switch
 * Emergency halt or resume for all automated/manual CEX order placement.
 */
router.post('/kill-switch', async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id || (req as any).user?.sub;
    if (!userId) {
      return res.status(401).json(ApiResponse.error('Authentication required'));
    }
    const { active } = z.object({ active: z.boolean() }).parse(req.body);
    const settings = await cexRiskService.setKillSwitch(userId, active);
    return res.json(ApiResponse.success(settings));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error(`Invalid kill-switch payload: ${error.errors.map((e) => e.message).join(', ')}`));
    }
    logger.error('Failed to toggle risk kill switch', { error });
    return res.status(500).json(ApiResponse.error('Failed to toggle risk kill switch'));
  }
});

export default router;
