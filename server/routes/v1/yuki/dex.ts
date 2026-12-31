/**
 * ════════════════════════════════════════════════════════════════════════════════
 * YUKI DEX Router - Complete DEX Integration
 * ════════════════════════════════════════════════════════════════════════════════
 * 
 * 15 endpoints for DEX protocol interaction, quotes, swaps, and token discovery
 * Real on-chain integration with Uniswap, Sushiswap, Curve, and other DEXes
 * Supports multiple chains: Ethereum, Polygon, Arbitrum, Optimism, BSC, Celo
 */

import crypto from 'crypto';
import express, { type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { ethers } from 'ethers';
import { pool } from '../../../db';
import { isAuthenticated, requireAdmin, getAuthenticatedUserId } from '../../../auth';
import { dexService } from '../../../services/dexRoutingService';
import { computeIntentDigest } from '../../../services/execution/executionIntent';
import {
  ExecutionPolicyError,
  executionPolicyService,
} from '../../../services/execution/executionPolicyService';
import { ExecutionLockError } from '../../../services/execution/executionLockService';
import { FinancialOperationService } from '../../../services/financialOperationService';
import { solanaDexService } from '../../../services/solanaDexService';

const dexFinancialOps = new FinancialOperationService();
import { rateLimit } from 'express-rate-limit';
import { requireRole } from '../../../middleware/rbac';
import {
  getDexHealth,
  searchPairs,
  getPairDetails,
  getTokenPairs,
  getTrendingPairs,
  syncSymbolUniverse,
  clearCache,
  getCacheStats
} from '../../../api/dex-screener';
import { logger } from '../../../utils/logger';
import { priceOracle } from '../../../services/priceOracle';
import { DEXSCREENER_SUPPORTED_CHAINS, dexscreenerClient } from '../../../services/dexscreenerClient';

const router = express.Router();

// ════════════════════════════════════════════════════════════════════════════════
// RATE LIMITING
// ════════════════════════════════════════════════════════════════════════════════

const quoteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: 'Too many quote requests'
});

/**
 * Server-wallet swap execution is switched off on this router. Executing a swap
 * spends from a platform wallet, so being signed in is not enough to authorise
 * it. It stays off until a caller-bound authorisation model exists.
 */
const executionDisabled = (_req: Request, res: Response) =>
  res.status(403).json({
    success: false,
    code: 'ROUTE_DISABLED',
    error: 'Swap execution is not available on this endpoint.',
  });

const swapLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 50,
  message: 'Too many swap requests'
});

const batchSwapLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: 'Too many batch swap requests'
});

const routeLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 50,
  message: 'Too many route requests'
});

const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: 'Too many search requests',
  skip: (req) => Boolean(req.user?.isAdmin)
});

const pairDetailLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  message: 'Too many pair detail requests'
});

const trendingLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  message: 'Too many trending pair requests'
});

// ════════════════════════════════════════════════════════════════════════════════
// QUOTE & ROUTING
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/quote
 * Get swap quote for two tokens
 * Query: { fromAsset, toAsset, amountIn, chain?, dex? }
 * Chains: ethereum, polygon, arbitrum, optimism, bsc, celo (default: ethereum)
 * Dexes: Auto-selected based on chain (supports Uniswap V3, Uniswap V2, Sushiswap, PancakeSwap, Curve, etc.)
 */
router.get('/quote', quoteLimiter, async (req: Request, res: Response) => {
  try {
    const { fromAsset, toAsset, amountIn, chain = 'ethereum', dex } = req.query;

    if (!fromAsset || !toAsset || !amountIn) {
      return res.status(400).json({
        error: 'Missing required fields: fromAsset, toAsset, amountIn',
        example: {
          query: '?fromAsset=USDC&toAsset=DAI&amountIn=1000&chain=ethereum&dex=uniswap_v3_ethereum'
        }
      });
    }

    const chainStr = String(chain).toLowerCase();
    const supportedChains = ['ethereum', 'polygon', 'arbitrum', 'optimism', 'bsc', 'celo', 'base', 'robinhood'];
    
    if (!supportedChains.includes(chainStr)) {
      return res.status(400).json({
        error: `Unsupported chain: ${chain}`,
        supported: supportedChains
      });
    }

    // Get available DEXes for this chain
    const availableOnChain = dexService.getDEXesByChain(chainStr);
    if (availableOnChain.length === 0) {
      return res.status(400).json({
        error: `No DEXes available on chain: ${chain}`
      });
    }

    // Determine which DEX to use
    let selectedDex: string;
    if (dex) {
      // Validate specified DEX is available on chain
      const dexExists = availableOnChain.find((d: any) => d.id === String(dex));
      if (!dexExists) {
        return res.status(400).json({
          error: `DEX ${dex} not available on chain ${chain}`,
          available: availableOnChain
        });
      }
      selectedDex = String(dex);
    } else {
      // Auto-select best DEX for chain (Uniswap V3 preferred)
      selectedDex = availableOnChain.find((d: any) => d.type === 'uniswap-v3')?.id || 
                    availableOnChain[0].id;
    }

    logger.info(`📊 Quote request: ${fromAsset} → ${toAsset}, chain=${chainStr}, dex=${selectedDex}`);

    // Get real prices from price oracle for validation
    let oraclePrices: any = {};
    try {
      const prices = await priceOracle.getPrices([String(fromAsset), String(toAsset)]);
      oraclePrices = {
        [String(fromAsset)]: prices.get(String(fromAsset))?.priceUsd,
        [String(toAsset)]: prices.get(String(toAsset))?.priceUsd
      };
    } catch (e) {
      logger.warn('Price oracle unavailable, using DEX quotes only');
    }

    const quote = await dexService.getSwapQuote(
      String(fromAsset),
      String(toAsset),
      Number(amountIn),
      selectedDex,
      chainStr
    );

    if (!quote) {
      return res.status(404).json({ 
        error: 'Could not generate quote',
        hint: 'Ensure tokens are supported on the selected chain'
      });
    }

    res.json({
      ...quote,
      chain: chainStr,
      oraclePrices: Object.keys(oraclePrices).length > 0 ? oraclePrices : undefined,
      supportedDexesOnChain: availableOnChain
    });
  } catch (error) {
    logger.error('Error generating swap quote:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to generate quote'
    });
  }
});

/**
 * GET /v1/yuki/dex/route/best
 * Get best route for a swap across multiple DEXes on selected chain
 * Query: { fromAsset, toAsset, amountIn, chain? }
 */
router.get('/route/best', routeLimiter, async (req: Request, res: Response) => {
  try {
    const { fromAsset, toAsset, amountIn, chain = 'ethereum' } = req.query;

    if (!fromAsset || !toAsset || !amountIn) {
      return res.status(400).json({
        error: 'Missing required fields: fromAsset, toAsset, amountIn'
      });
    }

    const chainStr = String(chain).toLowerCase();
    const supportedChains = ['ethereum', 'polygon', 'arbitrum', 'optimism', 'bsc', 'celo', 'base', 'robinhood'];
    
    if (!supportedChains.includes(chainStr)) {
      return res.status(400).json({
        error: `Unsupported chain: ${chain}`,
        supported: supportedChains
      });
    }

    logger.info(`🔍 Finding best route: ${fromAsset} → ${toAsset} on ${chainStr}`);

    const bestRoute = await dexService.getBestRoute(
      String(fromAsset), 
      String(toAsset), 
      Number(amountIn)
    );

    if (!bestRoute) {
      return res.status(404).json({ 
        error: 'No route found',
        hint: 'Try different tokens or check chain support'
      });
    }

    res.json({
      ...bestRoute,
      chain: chainStr,
      insight: `Best rate: 1 ${fromAsset} = ${(bestRoute.exchangeRate).toFixed(6)} ${toAsset}`,
      priceImpactWarning: bestRoute.priceImpact > 5 ? '⚠️ High slippage' : '✅ Acceptable slippage'
    });
  } catch (error) {
    logger.error('Error finding best route:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to find route'
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// SWAPS
// ════════════════════════════════════════════════════════════════════════════════

/**
 * POST /v1/yuki/dex/swap
 * Execute a swap on specified chain
 * Body: { fromAsset, toAsset, amountIn, slippageTolerance?, chain?, dex? }
 */
const prepareDexSwapSchema = z.object({
  walletId: z.string().min(1),
  walletAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  chainId: z.number().int().positive().default(42220),
  fromAsset: z.string().min(1),
  toAsset: z.string().min(1),
  amountIn: z.string().regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/),
  recipientAddress: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  slippageBps: z.number().int().min(1).max(500).default(50),
  idempotencyKey: z.string().min(8).max(255).optional(),
});

const confirmDexSwapSchema = z.object({
  financialOperationId: z.string().uuid(),
  txHash: z.string().regex(/^0x[a-fA-F0-9]{64}$/),
});

/**
 * POST /v1/yuki/dex/swap/prepare
 * Non-custodial swap preparation: validates policy, recipient lock, and wallet ownership,
 * records an authorized financialOperation, and returns quote + digest for client signing.
 */
router.post('/swap/prepare', isAuthenticated, swapLimiter, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }

    const data = prepareDexSwapSchema.parse(req.body);
    const walletSessionId = req.headers['x-wallet-session'] as string | undefined;
    const idempotencyKey =
      (req.headers['idempotency-key'] as string) ||
      data.idempotencyKey ||
      crypto.randomUUID();

    const intentBase = {
      domain: 'dex_swap' as const,
      scope: {
        type: 'personal_wallet' as const,
        userId,
        walletId: data.walletId,
        address: data.walletAddress,
        chainId: data.chainId,
      },
      params: {
        chainId: data.chainId,
        tokenIn: data.fromAsset,
        tokenOut: data.toAsset,
        amountIn: data.amountIn,
        recipientAddress: data.recipientAddress,
        slippageBps: data.slippageBps,
      },
    };

    const authCtx = await executionPolicyService.authorizeAndPrepare({
      id: crypto.randomUUID(),
      idempotencyKey,
      ...intentBase,
      initiator: {
        principalType: 'user',
        userId,
        globalRoles: [],
        authMethod: req.headers.authorization ? 'jwt_bearer' : 'cookie_csrf',
        walletSessionId,
      },
      authorization: {
        mode: 'individual_approval',
        approvalId: idempotencyKey,
        approvedByUserId: userId,
        intentDigest: computeIntentDigest(intentBase),
        walletSessionId,
      },
    });

    try {
      const quote = await dexService
        .getSwapQuote(data.fromAsset, data.toAsset, Number(data.amountIn), undefined, 'celo')
        .catch(() => null);

      return res.json({
        success: true,
        data: {
          financialOperationId: authCtx.financialOperationId,
          intentDigest: authCtx.intentDigest,
          signingMode: 'client_wallet',
          chainId: data.chainId,
          recipientAddress: data.recipientAddress,
          quote,
        },
      });
    } finally {
      await authCtx.lockHandle.release();
    }
  } catch (error) {
    if (error instanceof ExecutionPolicyError || error instanceof ExecutionLockError) {
      return res.status(error.status).json({
        success: false,
        code: error.code,
        error: error.message,
      });
    }
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid input', details: error.errors });
    }
    logger.error('Error preparing DEX swap:', error);
    return res.status(500).json({ success: false, error: 'Failed to prepare swap' });
  }
});

/**
 * POST /v1/yuki/dex/swap/confirm
 * Records client-signed transaction hash on an authorized financial operation for confirmation watching.
 */
router.post('/swap/confirm', isAuthenticated, swapLimiter, async (req: Request, res: Response) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }
    const data = confirmDexSwapSchema.parse(req.body);

    const opResult = await pool.query(
      `SELECT fo.id, fo.destination_domain, fo.status, fo.external_reference, fo.asset, fo.amount
       FROM financial_operations fo
       WHERE fo.id = $1
       LIMIT 1`,
      [data.financialOperationId]
    );
    if (opResult.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Financial operation not found' });
    }
    const operation = opResult.rows[0];
    if (operation.destination_domain !== 'dex_swap') {
      return res.status(400).json({ success: false, error: 'Operation is not a DEX swap' });
    }
    if (!['authorized', 'settlement_pending'].includes(operation.status)) {
      return res.status(409).json({ success: false, error: 'Operation cannot accept settlement evidence' });
    }

    const eventResult = await pool.query(
      `SELECT actor, details
       FROM financial_operation_events
       WHERE operation_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [data.financialOperationId]
    );
    const event = eventResult.rows[0];
    if (!event || event.actor !== userId) {
      return res.status(403).json({ success: false, error: 'Financial operation belongs to another user' });
    }

    const intentParams = event.details?.intentParams;
    const intentScope = event.details?.intentScope;
    if (!intentParams || !intentScope?.address || !intentScope?.chainId) {
      return res.status(409).json({ success: false, error: 'Operation intent evidence is incomplete' });
    }

    const rpcMap: Record<number, string | undefined> = {
      42220: process.env.CELO_RPC_URL || 'https://forno.celo.org',
      1: process.env.ETHEREUM_RPC_URL,
      137: process.env.POLYGON_RPC_URL,
      42161: process.env.ARBITRUM_RPC_URL,
      10: process.env.OPTIMISM_RPC_URL,
      56: process.env.BSC_RPC_URL,
    };
    const chainId = Number(intentScope.chainId);
    const rpc = rpcMap[chainId];
    if (!rpc) {
      return res.status(400).json({ success: false, error: `No RPC configured for chainId ${chainId}` });
    }

    const provider = new ethers.JsonRpcProvider(rpc);
    const receipt = await provider.getTransactionReceipt(data.txHash);
    if (!receipt) {
      return res.status(409).json({ success: false, error: 'Transaction receipt not available yet' });
    }
    if (receipt.status !== 1) {
      return res.status(409).json({ success: false, error: 'Transaction reverted' });
    }
    const transaction = await provider.getTransaction(data.txHash);
    if (!transaction) {
      return res.status(409).json({ success: false, error: 'Transaction data unavailable' });
    }
    if (transaction.chainId !== BigInt(chainId)) {
      return res.status(409).json({ success: false, error: 'Transaction chain does not match the prepared intent' });
    }
    if (transaction.from.toLowerCase() !== String(intentScope.address).toLowerCase()) {
      return res.status(409).json({ success: false, error: 'Transaction sender does not match the prepared wallet' });
    }

    const reuseResult = await pool.query(
      `SELECT id FROM financial_operations
       WHERE external_reference = $1 AND id <> $2
       LIMIT 1`,
      [data.txHash, data.financialOperationId]
    );
    if (reuseResult.rows.length > 0) {
      return res.status(409).json({ success: false, error: 'Transaction hash is already used by another operation' });
    }

    const updated = await dexFinancialOps.transitionOperation(
      data.financialOperationId,
      'settlement_pending',
      {
        actor: userId,
        externalReference: data.txHash,
        details: { txHash: data.txHash, submittedBy: userId },
      }
    );
    return res.json({ success: true, data: updated });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid input', details: error.errors });
    }
    logger.error('Error confirming DEX swap:', error);
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to confirm swap',
    });
  }
});

router.post('/swap', isAuthenticated, swapLimiter, async (_req: Request, res: Response) => {
  return res.status(501).json({
    success: false,
    code: 'NON_CUSTODIAL_FLOW_REQUIRED',
    error: 'Server-signed DEX swaps are disabled. Use the non-custodial prepare -> client sign -> verify flow.',
  });
});

/**
 * POST /v1/yuki/dex/swap/batch
 * Execute multiple swaps atomically (for rebalancing)
 * Body: { swaps: Array<{fromAsset, toAsset, amount}>, chain?, slippageTolerance? }
 * Returns: { results: SwapResult[], chain, totalAmountSwapped }
 */
router.post('/swap/batch', isAuthenticated, batchSwapLimiter, async (_req: Request, res: Response) => {
  return res.status(501).json({
    success: false,
    code: 'NON_CUSTODIAL_FLOW_REQUIRED',
    error: 'Server-signed batch DEX swaps are disabled. Use the non-custodial prepare -> client sign -> verify flow.',
  });
});


// ════════════════════════════════════════════════════════════════════════════════
// POOLS & OPPORTUNITIES
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/pools
 * Get liquidity pools information
 * Query: { chain?, limit?, minLiquidity?, searchToken? }
 * Note: For real-time pool data, use /search endpoint with DexScreener
 */
router.get('/pools', async (req: Request, res: Response) => {
  try {
    const {
      chain = 'ethereum',
      dex,
      limit = 20,
      minLiquidity = 10000,
      minVolume24h = 20000,
    } = req.query;

    const chainStr = String(chain).toLowerCase();
    if (chainStr !== 'all' && !DEXSCREENER_SUPPORTED_CHAINS.includes(chainStr as typeof DEXSCREENER_SUPPORTED_CHAINS[number])) {
      return res.status(400).json({
        error: `Unsupported chain: ${chain}`,
        supported: DEXSCREENER_SUPPORTED_CHAINS,
      });
    }

    const parsedLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const requestedMinLiquidity = Number(minLiquidity);
    const parsedMinLiq = Number.isFinite(requestedMinLiquidity) && requestedMinLiquidity >= 0
      ? requestedMinLiquidity
      : 10000;
    const requestedMinVolume = Number(minVolume24h);
    const parsedMinVolume = Number.isFinite(requestedMinVolume) && requestedMinVolume >= 0
      ? requestedMinVolume
      : 20000;
    const chains = chainStr === 'all' ? DEXSCREENER_SUPPORTED_CHAINS : [chainStr];
    const chainPairs = await Promise.all(
      chains.map((chainId) => dexscreenerClient.getTrendingPairsOnChain(chainId, {
        minLiquidityUsd: parsedMinLiq,
        minVolume24h: parsedMinVolume,
        limit: parsedLimit,
      }))
    );
    const rawPairs = chainPairs.flat();

    const dexFilter = typeof dex === 'string' && dex !== 'all' ? dex.toLowerCase() : null;
    const pools = rawPairs
      .filter((p) => !dexFilter || (p.dexId || '').toLowerCase().includes(dexFilter))
      .map((p) => {
        const liq = Number(p.liquidity?.usd || 0);
        const vol24h = Number(p.volume?.h24 || 0);
        const estimatedApy = liq > 0 ? Number((((vol24h * 0.003 * 365) / liq) * 100).toFixed(2)) : 0;
        return {
          id: p.pairAddress,
          chain: p.chainId || chainStr,
          dex: p.dexId || 'dex',
          token0: p.baseToken?.symbol || 'TOKEN0',
          token1: p.quoteToken?.symbol || 'TOKEN1',
          liquidity: liq,
          volume24h: vol24h,
          apy: estimatedApy,
          priceUsd: p.priceUsd ? Number(p.priceUsd) : undefined,
          priceChange24h: p.priceChange?.h24 ?? 0,
          pairAddress: p.pairAddress,
          url: p.url,
        };
      })
      .sort((a, b) => b.liquidity - a.liquidity);

    res.json({
      success: true,
      chain: chainStr,
      supportedChains: DEXSCREENER_SUPPORTED_CHAINS,
      timestamp: new Date().toISOString(),
      count: pools.length,
      pools,
    });
  } catch (error) {
    logger.error('Error in pools endpoint:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to fetch pools'
    });
  }
});

/**
 * GET /v1/yuki/dex/opportunities
 * Get high-yield and arbitrage opportunities from real DexScreener trending pools
 */
router.get('/opportunities', async (req: Request, res: Response) => {
  try {
    const { chain = 'ethereum', minAPY = 5, minLiquidity = 25000, limit = 20 } = req.query;

    const chainStr = String(chain).toLowerCase();
    if (!DEXSCREENER_SUPPORTED_CHAINS.includes(chainStr as typeof DEXSCREENER_SUPPORTED_CHAINS[number])) {
      return res.status(400).json({
        error: `Unsupported chain: ${chain}`,
        supported: DEXSCREENER_SUPPORTED_CHAINS,
      });
    }

    const parsedLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const parsedMinLiq = Number(minLiquidity) || 25000;
    const parsedMinApy = Number(minAPY) || 0;

    const rawPairs = await dexscreenerClient
      .getTrendingPairsOnChain(chainStr, { minLiquidityUsd: parsedMinLiq, limit: parsedLimit })
      .catch(() => []);

    const opportunities = rawPairs
      .map((p) => {
        const liq = Number(p.liquidity?.usd || 0);
        const vol24h = Number(p.volume?.h24 || 0);
        const estApy = liq > 0 ? Number((((vol24h * 0.003 * 365) / liq) * 100).toFixed(2)) : 0;
        const spreadPct = Math.abs(Number(p.priceChange?.h1 || 0));
        return {
          fromToken: p.quoteToken?.symbol || 'USDC',
          toToken: p.baseToken?.symbol || 'TOKEN',
          dex: p.dexId || 'dex',
          priceImpact: liq > 0 ? Number(((1000 / liq) * 100).toFixed(4)) : 0.5,
          estimatedOutput: p.priceUsd ? Number((1000 / Math.max(Number(p.priceUsd), 1e-9)).toFixed(4)) : 0,
          gasEstimate: chainStr === 'ethereum' ? 12 : 0.05,
          profitPotential: Number((estApy / 10 + spreadPct).toFixed(2)),
          apy: estApy,
          liquidity: liq,
          volume24h: vol24h,
        };
      })
      .filter((o) => o.apy >= parsedMinApy)
      .slice(0, parsedLimit);

    res.json({
      success: true,
      chain: chainStr,
      timestamp: new Date().toISOString(),
      count: opportunities.length,
      opportunities,
    });
  } catch (error) {
    logger.error('Error in opportunities endpoint:', error);
    res.status(500).json({
      error: error instanceof Error ? error.message : 'Failed to find opportunities'
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// SUPPORTED DEXES
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/supported
 * Get list of all supported DEXes and chains
 * Returns: Comprehensive DEX availability matrix
 */
router.get('/supported', async (req: Request, res: Response) => {
  try {
    const allDexes = dexService.getSupportedDEXes();
    
    // Group by chain
    const byChain: Record<string, any[]> = {};
    allDexes.forEach((dex: any) => {
      if (!byChain[dex.chain]) {
        byChain[dex.chain] = [];
      }
      byChain[dex.chain].push({
        id: dex.id,
        name: dex.name,
        type: dex.type
      });
    });

    res.json({
      totalDexes: allDexes.length,
      chains: Object.keys(byChain),
      byChain,
      allDexes,
      hint: 'Use /v1/yuki/dex/quote?chain={chain}&dex={dex} to get quotes'
    });
  } catch (error) {
    logger.error('Error fetching supported DEXes:', error);
    res.status(500).json({ error: 'Failed to fetch supported DEXes' });
  }
});

/**
 * GET /v1/yuki/dex/supported/:chain
 * Get supported DEXes for a specific chain
 * Paths: /supported/ethereum, /supported/polygon, /supported/bsc, etc.
 */
router.get('/supported/:chain', async (req: Request, res: Response) => {
  try {
    const { chain } = req.params;
    const chainStr = chain.toLowerCase();
    
    const dexes = dexService.getDEXesByChain(chainStr);
    
    if (dexes.length === 0) {
      return res.status(404).json({
        error: `No DEXes available for chain: ${chain}`,
        supportedChains: ['ethereum', 'polygon', 'arbitrum', 'optimism', 'bsc', 'celo', 'base', 'robinhood']
      });
    }

    res.json({
      chain: chainStr,
      available: dexes.length,
      dexes,
      exampleUsage: {
        quote: `/v1/yuki/dex/quote?fromAsset=USDC&toAsset=DAI&amountIn=1000&chain=${chainStr}&dex=${dexes[0].id}`,
        bestRoute: `/v1/yuki/dex/route/best?fromAsset=USDC&toAsset=DAI&amountIn=1000&chain=${chainStr}`,
        pools: `/v1/yuki/dex/pools?chain=${chainStr}&limit=20`
      }
    });
  } catch (error) {
    logger.error('Error fetching DEXes by chain:', error);
    res.status(500).json({ error: 'Failed to fetch DEXes by chain' });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// DEXSCREENER DISCOVERY (Pairs, Search, Trending)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/search
 * Search for trading pairs by token name/symbol/address
 */
router.get('/search', searchLimiter, searchPairs);

/**
 * GET /v1/yuki/dex/pairs/:chain/:pairAddress
 * Get specific pair details
 */
router.get('/pairs/:chain/:pairAddress', pairDetailLimiter, getPairDetails);

/**
 * GET /v1/yuki/dex/pairs/:chain/token/:tokenAddress
 * Get all pairs for a token
 */
router.get('/pairs/:chain/token/:tokenAddress', searchLimiter, getTokenPairs);

/**
 * GET /v1/yuki/dex/pairs/trending
 * Find trending pairs
 */
router.get('/pairs/trending', trendingLimiter, getTrendingPairs);

// ════════════════════════════════════════════════════════════════════════════════
// HEALTH & CACHE
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/health
 * Health check endpoint
 */
router.get('/health', getDexHealth);

/**
 * GET /v1/yuki/dex/cache
 * Get cache statistics
 */
router.get('/cache', isAuthenticated, requireRole('super_admin'), getCacheStats);

/**
 * DELETE /v1/yuki/dex/cache
 * Clear response cache (admin only)
 */
router.delete('/cache', isAuthenticated, requireRole('super_admin'), clearCache);

// ════════════════════════════════════════════════════════════════════════════════
// SOLANA JUPITER V6 DEX (Quote, Non-Custodial Prepare, Receipt Confirm)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * GET /v1/yuki/dex/solana/quote?inputMint=SOL&outputMint=USDC&amount=1000000000
 */
router.get('/solana/quote', quoteLimiter, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      inputMint: z.string().min(1),
      outputMint: z.string().min(1),
      amount: z.string().regex(/^\d+$/, 'amount must be an integer in base units'),
      slippageBps: z.coerce.number().int().min(1).max(1000).optional(),
    });
    const params = schema.parse(req.query);
    const quote = await solanaDexService.getQuote(params);
    return res.json({ success: true, data: quote });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid Solana quote params', details: error.errors });
    }
    return res.status(502).json({
      success: false,
      error: error instanceof Error ? error.message : 'Jupiter quote failed',
    });
  }
});

/**
 * POST /v1/yuki/dex/solana/swap/prepare
 * Returns base64 unsigned Jupiter V6 versioned transaction for Phantom/Solflare signing.
 */
router.post('/solana/swap/prepare', isAuthenticated, swapLimiter, async (req: Request, res: Response) => {
  try {
    const schema = z.object({
      userPublicKey: z.string().min(32).max(44),
      inputMint: z.string().min(1),
      outputMint: z.string().min(1),
      amount: z.string().regex(/^\d+$/, 'amount must be an integer in base units'),
      slippageBps: z.number().int().min(1).max(1000).optional(),
    });
    const body = schema.parse(req.body);
    const prepared = await solanaDexService.prepareSwap(body);
    return res.json({ success: true, data: prepared });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid Solana swap prepare payload', details: error.errors });
    }
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to prepare Solana swap',
    });
  }
});

/**
 * POST /v1/yuki/dex/solana/swap/confirm
 * Verifies Solana transaction finality on-chain.
 */
router.post('/solana/swap/confirm', isAuthenticated, swapLimiter, async (req: Request, res: Response) => {
  try {
    const { signature } = z.object({ signature: z.string().min(32) }).parse(req.body);
    const status = await solanaDexService.confirmSwap(signature);
    return res.json({ success: true, data: status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid signature', details: error.errors });
    }
    return res.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to confirm Solana swap',
    });
  }
});

export default router;
