import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { isAuthenticated, getAuthenticatedUserId } from '../../../auth';
import { KotaniSelfCustodyRampService, RampServiceError } from '../../../services/kotaniSelfCustodyRampService';
import { ExchangeRateService } from '../../../services/exchangeRateService';
import { ApiResponse } from '../../../utils/apiResponse';
import { logger } from '../../../utils/logger';

const router = Router();
router.use(isAuthenticated);

const phoneSchema = z.string().regex(/^\+?[1-9]\d{7,14}$/, 'Enter a valid international phone number');
const addressSchema = z.string().regex(/^0x[a-fA-F0-9]{40}$/, 'Enter a valid EVM wallet address');
const tokenSchema = z.enum(['cUSD', 'USDC', 'USDT']).default('cUSD');
const chainSchema = z.enum(['celo', 'base', 'polygon', 'arbitrum', 'ethereum']).default('celo');

/**
 * GET /v1/yuki/ramps/options
 * Returns KES/USD rate, KotaniPay self-custody availability, and supported tokens/chains.
 */
router.get('/options', async (_req: Request, res: Response) => {
  try {
    const kesPerUsd = await ExchangeRateService.getUSDtoKESRate().catch(() => 129.0);
    return res.json(
      ApiResponse.success({
        fiatCurrency: 'KES',
        kesPerUsd,
        kotaniEnabled: KotaniSelfCustodyRampService.isAvailable(),
        directRail: { chain: 'celo', token: 'cUSD', rail: 'M-Pesa (KotaniPay Self-Custody)' },
        supportedTokens: ['cUSD', 'USDC', 'USDT'],
        supportedChains: ['celo', 'base', 'polygon', 'arbitrum', 'ethereum'],
      })
    );
  } catch (error) {
    logger.error('[YUKI][RAMPS] Failed loading ramp options', { error });
    return res.status(500).json(ApiResponse.error('Failed to load KES ramp options'));
  }
});

/**
 * POST /v1/yuki/ramps/fund/quote
 * KES -> cUSD (direct M-Pesa via KotaniPay) or KES -> USDC/USDT (cUSD ramp + DEX/bridge hop).
 */
router.post('/fund/quote', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    const body = z
      .object({
        phoneNumber: phoneSchema,
        walletAddress: addressSchema,
        fiatAmount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/).refine((v) => Number(v) > 0),
        targetToken: tokenSchema,
        targetChain: chainSchema,
      })
      .parse(req.body);

    if (body.targetToken === 'cUSD' && body.targetChain === 'celo' && KotaniSelfCustodyRampService.isAvailable()) {
      const quote = await KotaniSelfCustodyRampService.createOnrampQuote({
        userId,
        phoneNumber: body.phoneNumber,
        walletAddress: body.walletAddress,
        fiatAmount: body.fiatAmount,
      });
      return res.status(201).json(ApiResponse.success({ mode: 'direct_kotani', quote }));
    }

    const kesPerUsd = await ExchangeRateService.getUSDtoKESRate().catch(() => 129.0);
    const fiatNum = Number(body.fiatAmount);
    const feePct = 0.015;
    const estimatedUsd = Number(((fiatNum / kesPerUsd) * (1 - feePct)).toFixed(4));

    return res.json(
      ApiResponse.success({
        mode: 'multi_step_route',
        fiatCurrency: 'KES',
        fiatAmount: body.fiatAmount,
        kesPerUsd,
        estimatedOutput: estimatedUsd,
        targetToken: body.targetToken,
        targetChain: body.targetChain,
        kotaniConfigured: KotaniSelfCustodyRampService.isAvailable(),
        steps: [
          { step: 1, action: 'onramp_kes_to_cusd', rail: 'M-Pesa -> KotaniPay (Celo cUSD)' },
          {
            step: 2,
            action: body.targetChain === 'celo' ? 'dex_swap_cusd_to_token' : 'bridge_and_swap',
            endpoint: body.targetChain === 'celo' ? '/api/v1/yuki/dex/swap/prepare' : '/api/v1/yuki/bridge/swap',
            targetToken: body.targetToken,
            targetChain: body.targetChain,
          },
        ],
      })
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error(`Invalid fund quote request: ${error.errors.map((e) => e.message).join(', ')}`));
    }
    if (error instanceof RampServiceError) {
      return res.status(error.statusCode).json(ApiResponse.error(error.message));
    }
    logger.error('[YUKI][RAMPS] Fund quote failed', { error });
    return res.status(500).json(ApiResponse.error('Failed to generate KES fund quote'));
  }
});

/**
 * POST /v1/yuki/ramps/cashout/quote
 * cUSD / USDC / USDT -> KES (M-Pesa payout).
 */
router.post('/cashout/quote', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));

    const body = z
      .object({
        phoneNumber: phoneSchema,
        walletAddress: addressSchema,
        cryptoAmount: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/).refine((v) => Number(v) > 0),
        sourceToken: tokenSchema,
        sourceChain: chainSchema,
      })
      .parse(req.body);

    if (body.sourceToken === 'cUSD' && body.sourceChain === 'celo' && KotaniSelfCustodyRampService.isAvailable()) {
      const quote = await KotaniSelfCustodyRampService.createOfframpQuote({
        userId,
        phoneNumber: body.phoneNumber,
        walletAddress: body.walletAddress,
        cryptoAmount: body.cryptoAmount,
      });
      return res.status(201).json(ApiResponse.success({ mode: 'direct_kotani', quote }));
    }

    const kesPerUsd = await ExchangeRateService.getUSDtoKESRate().catch(() => 129.0);
    const cryptoNum = Number(body.cryptoAmount);
    const feePct = 0.015;
    const estimatedKes = Number((cryptoNum * kesPerUsd * (1 - feePct)).toFixed(2));

    return res.json(
      ApiResponse.success({
        mode: 'multi_step_route',
        sourceToken: body.sourceToken,
        sourceChain: body.sourceChain,
        cryptoAmount: body.cryptoAmount,
        kesPerUsd,
        estimatedKes,
        kotaniConfigured: KotaniSelfCustodyRampService.isAvailable(),
        steps: [
          {
            step: 1,
            action: body.sourceChain === 'celo' ? 'dex_swap_to_cusd' : 'bridge_to_celo_cusd',
            endpoint: body.sourceChain === 'celo' ? '/api/v1/yuki/dex/swap/prepare' : '/api/v1/yuki/bridge/swap',
          },
          { step: 2, action: 'offramp_cusd_to_kes', rail: 'KotaniPay -> M-Pesa B2C (KES)' },
        ],
      })
    );
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json(ApiResponse.error(`Invalid cashout quote request: ${error.errors.map((e) => e.message).join(', ')}`));
    }
    if (error instanceof RampServiceError) {
      return res.status(error.statusCode).json(ApiResponse.error(error.message));
    }
    logger.error('[YUKI][RAMPS] Cashout quote failed', { error });
    return res.status(500).json(ApiResponse.error('Failed to generate KES cashout quote'));
  }
});

/**
 * POST /v1/yuki/ramps/:referenceId/initiate
 */
router.post('/:referenceId/initiate', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));
    const referenceId = z.string().uuid().parse(req.params.referenceId);
    const tx = await KotaniSelfCustodyRampService.initiate(userId, referenceId);
    return res.status(201).json(ApiResponse.success(tx));
  } catch (error) {
    if (error instanceof RampServiceError) {
      return res.status(error.statusCode).json(ApiResponse.error(error.message));
    }
    return res.status(400).json(ApiResponse.error(error instanceof Error ? error.message : 'Initiate failed'));
  }
});

/**
 * GET /v1/yuki/ramps/history
 */
router.get('/history', async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) return res.status(401).json(ApiResponse.error('Authentication required'));
    const txs = await KotaniSelfCustodyRampService.listUserTransactions(userId);
    return res.json(ApiResponse.success(txs));
  } catch (error) {
    return res.status(500).json(ApiResponse.error('Failed to fetch ramp history'));
  }
});

export default router;
