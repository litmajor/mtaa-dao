import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { isAuthenticated, getAuthenticatedUserId } from '../../../auth';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';
import { lendingService } from '../../../services/lendingService';
import { yukiTelegramService } from '../../../services/yukiTelegramService';

const router = Router();

/**
 * GET /v1/yuki/lending/markets?chain=base&protocol=all
 * Public read-only multi-chain lending & vault market discovery (Aave V3, Moola, Morpho Blue, Euler V2).
 */
router.get('/markets', async (req: Request, res: Response) => {
  try {
    const chain = typeof req.query.chain === 'string' ? req.query.chain : undefined;
    const protocol = typeof req.query.protocol === 'string' ? req.query.protocol : undefined;
    const markets = await lendingService.listMarkets({ chain, protocol });
    return res.json(ApiResponse.success({ count: markets.length, markets }));
  } catch (error) {
    logger.error('[YUKI][LENDING] Failed listing markets', { error });
    return res.status(500).json(ApiResponse.error('Failed to fetch lending markets'));
  }
});

/**
 * GET /v1/yuki/lending/positions/:address
 */
router.get('/positions/:address', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const address = String(req.params.address || '');
    if (!/^0x[a-fA-F0-9]{40}$/.test(address)) {
      return res.status(400).json(ApiResponse.error('Valid EVM address required'));
    }
    const positions = await lendingService.getUserPositions(address);
    return res.json(ApiResponse.success(positions));
  } catch (error) {
    logger.error('[YUKI][LENDING] Failed fetching positions', { error });
    return res.status(500).json(ApiResponse.error('Failed to fetch lending positions'));
  }
});

/**
 * POST /v1/yuki/lending/prepare
 * Prepares non-custodial approve + supply/withdraw/borrow/repay transactions for wallet signing.
 */
router.post('/prepare', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      protocol: z.enum(['aave_v3', 'moola', 'morpho_blue', 'euler_v2', 'justlend']),
      chain: z.string().min(2),
      action: z.enum(['supply', 'withdraw', 'borrow', 'repay']),
      assetAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
      poolOrVaultAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
      amount: z.string().regex(/^\d+(\.\d{1,18})?$/),
      decimals: z.number().int().min(0).max(18).default(6),
      userAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
    });
    const body = schema.parse(req.body);
    const prepared = lendingService.prepareAction(body);
    return res.json(ApiResponse.success(prepared));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error('Invalid lending prepare payload'));
    }
    return res.status(400).json(
      ApiResponse.error(error instanceof Error ? error.message : 'Failed to prepare lending tx')
    );
  }
});

/**
 * POST /v1/yuki/lending/confirm
 */
router.post('/confirm', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      chain: z.string().min(2),
      txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
    });
    const { chain, txHash } = schema.parse(req.body);
    const confirmed = await lendingService.confirmTransaction(chain, txHash);
    return res.json(ApiResponse.success(confirmed));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error('Invalid confirmation payload'));
    }
    return res.status(409).json(
      ApiResponse.error(error instanceof Error ? error.message : 'Lending confirmation failed')
    );
  }
});

/**
 * POST /v1/yuki/lending/health-alerts/check
 * Checks Aave V3 / Moola health factors and sends a Telegram alert if approaching liquidation.
 */
router.post('/health-alerts/check', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    const body = z
      .object({
        walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
        warningThreshold: z.number().min(1.01).max(5).optional(),
        criticalThreshold: z.number().min(1.0).max(3).optional(),
      })
      .parse(req.body);

    const result = await yukiTelegramService.checkLendingHealthAndAlert(
      userId,
      body.walletAddress,
      body.warningThreshold,
      body.criticalThreshold
    );
    return res.json(ApiResponse.success(result));
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error('Valid walletAddress required'));
    }
    return res.status(500).json(ApiResponse.error('Failed to check lending health factor'));
  }
});

export default router;
