/**
 * V1 DAO Governance Router
 * Base Path: /api/v1/daos/:daoId/governance
 * Parent ensures: isAuthenticated, validateDaoId
 */

import express from 'express';
import type { Request, Response, Router } from 'express';
import { logger } from '../../../../utils/logger';
import { createRateLimiter } from '../../../../middleware/rateLimiting';
import {
  getGovernanceLeaderboard,
  getGovernanceStats,
  getGovernanceMemberRank,
  getTopContributors,
} from '../../../../services/governance-service';
import { requireDAOMembership } from '../../../../middleware/daoMembershipValidator';

interface GovernanceParams {
  daoId: string;
  userId?: string;
}

type GovernanceRequest = Request<GovernanceParams>;

const router: Router = express.Router({ mergeParams: true });
router.use(requireDAOMembership);

const governanceRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 120,
  keyGenerator: (req) => `dao-governance:${(req as any).user?.id || req.ip}`,
});

router.use(governanceRateLimiter);

const calculateActivityScore = (
  contributions: number,
  proposals: number,
  votes: number
): number => {
  return contributions * 10 + proposals * 20 + votes * 5;
};

router.get('/leaderboard', async (req: GovernanceRequest, res: Response) => {
  try {
    const { daoId } = req.params as GovernanceParams;
    const { limit = 50, offset = 0 } = req.query;
    const parsedLimit = Math.min(parseInt(limit as string) || 50, 100);
    const parsedOffset = parseInt(offset as string) || 0;
    const leaderboard = await getGovernanceLeaderboard(daoId, parsedLimit, parsedOffset);
    res.json({ daoId, ...leaderboard });
  } catch (error) {
    logger.error(`Error fetching governance leaderboard for DAO ${req.params.daoId}:`, error);
    res.status(500).json({ error: 'Failed to fetch leaderboard' });
  }
});

router.get('/stats', async (req: GovernanceRequest, res: Response) => {
  try {
    const { daoId } = req.params as GovernanceParams;
    const stats = await getGovernanceStats(daoId);
    res.json({ daoId, ...stats });
  } catch (error) {
    logger.error(`Error fetching governance stats for DAO ${req.params.daoId}:`, error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
});

router.get('/members/:userId/rank', async (req: GovernanceRequest, res: Response) => {
  try {
    const { daoId, userId } = req.params as GovernanceParams & { userId: string };
    const rank = await getGovernanceMemberRank(daoId, userId);
    res.json({ daoId, userId, ...rank });
  } catch (error) {
    logger.error(`Error fetching member rank for DAO ${req.params.daoId}:`, error);
    res.status(500).json({ error: 'Failed to fetch member rank' });
  }
});

router.get('/top-contributors', async (req: GovernanceRequest, res: Response) => {
  try {
    const { daoId } = req.params as GovernanceParams;
    const { type = 'overall', limit = 10 } = req.query;
    const parsedLimit = Math.min(parseInt(limit as string) || 10, 100);
    const contributors = await getTopContributors(daoId, type as string, parsedLimit);
    res.json({ daoId, type, topContributors: contributors.topContributors });
  } catch (error) {
    logger.error(`Error fetching top contributors for DAO ${req.params.daoId}:`, error);
    res.status(500).json({ error: 'Failed to fetch contributors' });
  }
});

export default router;
