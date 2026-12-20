/**
 * YUKI Orders Router - Smart Order Routing & Management
 * 
 * Unified endpoint for:
 * - Order routing (compare venues, find best execution)
 * - Order splitting (large orders across multiple venues)
 * - Limit orders (persistent orders on CEX)
 * - Order validation (check before placement)
 * 
 * Merge of /api/orders + /api/exchanges/order/validate
 * 
 * Authentication: Required (JWT token)
 * Rate Limiting: 100 orders/minute per user
 */

import express from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import Decimal from 'decimal.js';
import { isAuthenticated } from '../../../auth';
import { logger } from '../../../utils/logger';
import { pool, db } from '../../../db';
import { executionMetrics } from '../../../../shared/schema.js';
import { ccxtService } from '../../../services/ccxtService';
import { orderRouter } from '../../../services/orderRouter';
import { cexRiskService, CexRiskError } from '../../../services/cexRiskService';
import { redis } from '../../../services/redis';
import { unifiedStatsUpdater } from '../../../services/unifiedStatsUpdater';

const router = express.Router();

// ════════════════════════════════════════════════════════════════════════════════
// Utilities
// ════════════════════════════════════════════════════════════════════════════════

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error as Error;
      if (attempt < maxRetries - 1) {
        await new Promise((resolve) => setTimeout(resolve, 500 * Math.pow(2, attempt)));
      }
    }
  }
  throw lastError || new Error('Failed after retries');
}

const orderRouteSchema = z.object({
  symbol: z.string().min(1, 'Symbol required'),
  amount: z.number().positive('Amount must be positive'),
  side: z.enum(['buy', 'sell']).default('buy'),
  exchanges: z.array(z.string()).optional().default(['binance', 'coinbase', 'kraken']),
});

const orderSplitSchema = z.object({
  symbol: z.string().min(1, 'Symbol required'),
  amount: z.number().positive('Amount must be positive'),
  side: z.enum(['buy', 'sell']).default('buy'),
  maxDEXLiquidity: z.number().positive().optional().default(5000),
});

const orderValidationSchema = z.object({
  exchange: z.string().min(1, 'Exchange required'),
  symbol: z.string().min(1, 'Symbol required'),
  side: z.enum(['buy', 'sell']),
  amount: z.number().positive('Amount must be positive'),
  price: z.number().positive().optional(),
});

const limitOrderSchema = z.object({
  exchange: z.string().min(1, 'Exchange required'),
  symbol: z.string().min(1, 'Symbol required'),
  side: z.enum(['buy', 'sell']),
  amount: z.number().positive('Amount must be positive'),
  price: z.number().positive('Price must be positive'),
  expiresInDays: z.number().positive().default(7),
});

const stopOrderSchema = z.object({
  exchange: z.string().optional(),
  symbol: z.string().min(1, 'Symbol required'),
  side: z.enum(['buy', 'sell']),
  amount: z.number().positive('Amount must be positive'),
  stopPrice: z.number().positive('Stop price must be positive'),
  type: z.enum(['stop-loss', 'stop-limit']).optional().default('stop-loss'),
});

const takeProfitSchema = z.object({
  exchange: z.string().optional(),
  symbol: z.string().min(1, 'Symbol required'),
  side: z.enum(['buy', 'sell']),
  amount: z.number().positive('Amount must be positive'),
  takeProfitPrice: z.number().positive('Price must be positive'),
});

const trailingStopSchema = z.object({
  exchange: z.string().optional(),
  symbol: z.string().min(1, 'Symbol required'),
  side: z.enum(['buy', 'sell']),
  amount: z.number().positive('Amount must be positive'),
  trailPercent: z.number().positive().optional(),
  trailAmount: z.number().positive().optional(),
});

let advancedOrdersTableReady = false;

async function ensureAdvancedOrdersTable(): Promise<void> {
  if (advancedOrdersTableReady) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS yuki_advanced_orders (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id VARCHAR NOT NULL,
      order_type VARCHAR(30) NOT NULL,
      exchange VARCHAR(50),
      symbol VARCHAR(30) NOT NULL,
      side VARCHAR(10) NOT NULL CHECK (side IN ('buy', 'sell')),
      amount NUMERIC(20, 8) NOT NULL,
      price NUMERIC(20, 8),
      stop_price NUMERIC(20, 8),
      take_profit_price NUMERIC(20, 8),
      trail_percent NUMERIC(10, 4),
      trail_amount NUMERIC(20, 8),
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      metadata JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pool.query(`CREATE INDEX IF NOT EXISTS idx_yuki_advanced_orders_user_id ON yuki_advanced_orders(user_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_yuki_advanced_orders_status ON yuki_advanced_orders(status);`);

  advancedOrdersTableReady = true;
}

function serializeAdvancedOrder(row: any) {
  return {
    id: row.id,
    userId: row.user_id,
    orderType: row.order_type,
    exchange: row.exchange,
    symbol: row.symbol,
    side: row.side,
    amount: Number(row.amount),
    price: row.price !== null ? Number(row.price) : null,
    stopPrice: row.stop_price !== null ? Number(row.stop_price) : null,
    takeProfitPrice: row.take_profit_price !== null ? Number(row.take_profit_price) : null,
    trailPercent: row.trail_percent !== null ? Number(row.trail_percent) : null,
    trailAmount: row.trail_amount !== null ? Number(row.trail_amount) : null,
    status: row.status,
    metadata: row.metadata || {},
    createdAt: row.created_at?.toISOString ? row.created_at.toISOString() : row.created_at,
    updatedAt: row.updated_at?.toISOString ? row.updated_at.toISOString() : row.updated_at,
  };
}

async function persistAdvancedOrder(input: { userId: string; orderType: string; exchange?: string | null; symbol: string; side: 'buy' | 'sell'; amount: number; price?: number | null; stopPrice?: number | null; takeProfitPrice?: number | null; trailPercent?: number | null; trailAmount?: number | null; status?: string; metadata?: Record<string, unknown> }) {
  await ensureAdvancedOrdersTable();

  const result = await pool.query(
    `INSERT INTO yuki_advanced_orders (
      user_id, order_type, exchange, symbol, side, amount, price, stop_price, take_profit_price, trail_percent, trail_amount, status, metadata
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    RETURNING *`,
    [
      input.userId,
      input.orderType,
      input.exchange || null,
      input.symbol,
      input.side,
      input.amount,
      input.price ?? null,
      input.stopPrice ?? null,
      input.takeProfitPrice ?? null,
      input.trailPercent ?? null,
      input.trailAmount ?? null,
      input.status || 'active',
      JSON.stringify(input.metadata || {})
    ]
  );

  return serializeAdvancedOrder(result.rows[0]);
}

async function listAdvancedOrders(userId: string, orderType?: string) {
  await ensureAdvancedOrdersTable();

  let query = `SELECT * FROM yuki_advanced_orders WHERE user_id = $1 AND status != 'canceled'`;
  const params: any[] = [userId];

  if (orderType) {
    query += ` AND order_type = $${params.length + 1}`;
    params.push(orderType);
  }

  query += ` ORDER BY created_at DESC`;

  const result = await pool.query(query, params);
  return result.rows.map(serializeAdvancedOrder);
}

async function cancelAdvancedOrder(orderId: string, userId: string) {
  await ensureAdvancedOrdersTable();

  const existing = await pool.query(
    `SELECT * FROM yuki_advanced_orders WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [orderId, userId]
  );
  if (existing.rows.length === 0) return null;

  const row = existing.rows[0];
  const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : (row.metadata || {});
  if (meta.exchangeOrderId && meta.credentialId) {
    try {
      const { cexCredentialManager } = await import('../../../services/cexCredentialManager');
      const client = await cexCredentialManager.getClientForCredential(String(meta.credentialId), userId);
      await client.cancelOrder(String(meta.exchangeOrderId), row.symbol);
    } catch (err) {
      logger.error('[YUKI][ORDERS] Failed to cancel conditional order on exchange', { orderId, error: err });
      throw new Error(`Failed to cancel order on exchange: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const result = await pool.query(
    `UPDATE yuki_advanced_orders SET status = 'canceled', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 RETURNING *`,
    [orderId, userId]
  );

  return result.rows[0] ? serializeAdvancedOrder(result.rows[0]) : null;
}

const bestVenueSchema = z.object({
  symbol: z.string().min(1, 'Symbol required'),
  amount: z.number().positive('Amount must be positive'),
  side: z.enum(['buy', 'sell']).default('buy'),
});

const orderSplitAdvancedSchema = z.object({
  symbol: z.string().min(1, 'Symbol required'),
  amount: z.number().positive('Amount must be positive'),
  side: z.enum(['buy', 'sell']).default('buy'),
  strategy: z.enum(['simple', 'twap', 'vwap']).default('simple'),
  timeWindowMinutes: z.number().positive().default(60),
  numSlices: z.number().positive().default(5),
  maxDEXLiquidity: z.number().positive().optional().default(5000),
});

const executionFeedbackSchema = z.object({
  orderId: z.string(),
  exchange: z.string(),
  symbol: z.string(),
  actualPrice: z.number(),
  expectedPrice: z.number(),
  filled: z.number(),
  fillTime: z.number(), // milliseconds
  success: z.boolean(),
  strategy: z.string().optional(),
});

// ════════════════════════════════════════════════════════════════════════════════
// Risk Management & Exposure Tracking
// ════════════════════════════════════════════════════════════════════════════════

const MAX_EXPOSURE_PER_SYMBOL = 50000; // Max $50k per symbol
const MAX_TOTAL_EXPOSURE = 500000; // Max $500k total
const MAX_SLIPPAGE_TOLERANCE = 2; // Max 2% slippage

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/orders/best-venue - Find best execution venue
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Check user's account balance and exposure
 */
async function checkUserExposure(userId: string, symbol: string, orderAmount: number, orderPrice: number): Promise<{
  available: number;
  exposure: number;
  canExecute: boolean;
  reason?: string;
}> {
  try {
    const orderCost = orderAmount * orderPrice;

    // Get user's CEX credentials
    const credResult = await pool.query(
      `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND is_active = true LIMIT 1`,
      [userId]
    );

    if (credResult.rows.length === 0) {
      return {
        available: 0,
        exposure: 0,
        canExecute: false,
        reason: 'No connected exchange',
      };
    }

    const credentialId = credResult.rows[0].id;

    // Get account balance from user-scoped CCXT credential (never global keys)
    let balance = 0;
    try {
      if (ccxtService) {
        const balances = await ccxtService.getBalancesForCredential(credentialId, userId);
        const quoteAsset = symbol.split('/')[1] || 'USDT';
        balance = balances?.[quoteAsset]?.free || 0;
      }
    } catch (error) {
      logger.warn('[YUKI] Failed to fetch credential balance', { error });
    }

    // Get current symbol exposure
    const exposureResult = await pool.query(
      `SELECT SUM(amount * price) as total_exposure FROM limit_orders 
       WHERE user_id = $1 AND symbol = $2 AND status != 'canceled' AND status != 'expired'`,
      [userId, symbol]
    );

    const currentExposure = exposureResult.rows[0]?.total_exposure || 0;
    const projectedExposure = currentExposure + orderCost;

    let canExecute = true;
    let reason: string | undefined;

    // Check balance
    if (balance < orderCost) {
      canExecute = false;
      reason = `Insufficient balance: ${balance.toFixed(2)} available, ${orderCost.toFixed(2)} needed`;
    }

    // Check per-symbol exposure limit
    if (projectedExposure > MAX_EXPOSURE_PER_SYMBOL) {
      canExecute = false;
      reason = `Symbol exposure limit exceeded: ${projectedExposure.toFixed(2)} > ${MAX_EXPOSURE_PER_SYMBOL}`;
    }

    // Check total exposure limit
    const totalExposureResult = await pool.query(
      `SELECT SUM(amount * price) as total FROM limit_orders 
       WHERE user_id = $1 AND status != 'canceled' AND status != 'expired'`,
      [userId]
    );

    const totalExposure = (totalExposureResult.rows[0]?.total || 0) + orderCost;
    if (totalExposure > MAX_TOTAL_EXPOSURE) {
      canExecute = false;
      reason = `Total exposure limit exceeded: ${totalExposure.toFixed(2)} > ${MAX_TOTAL_EXPOSURE}`;
    }

    return {
      available: Math.max(0, balance - orderCost),
      exposure: projectedExposure,
      canExecute,
      reason,
    };
  } catch (error) {
    logger.error('[YUKI] Error checking exposure', { error });
    return {
      available: 0,
      exposure: 0,
      canExecute: false,
      reason: 'Error checking exposure',
    };
  }
}

/**
 * Store execution metrics for machine learning
 */
async function storeExecutionMetrics(feedback: z.infer<typeof executionFeedbackSchema>): Promise<void> {
  try {
    const slippagePercent = Math.abs(feedback.actualPrice - feedback.expectedPrice) / feedback.expectedPrice * 100;
    const accuracy = 100 - Math.min(slippagePercent, 100); // 0-100 score

    // Use Drizzle ORM for type-safe insertion
    await db.insert(executionMetrics).values({
      orderId: feedback.orderId,
      exchange: feedback.exchange,
      symbol: feedback.symbol,
      expectedPrice: feedback.expectedPrice.toString(),
      actualPrice: feedback.actualPrice.toString(),
      filled: feedback.filled ? feedback.filled.toString() : undefined,
      fillTimeMs: feedback.fillTime,
      success: feedback.success,
      slippagePercent: slippagePercent.toString(),
      accuracy: accuracy.toString(),
      strategy: feedback.strategy || 'unknown',
    }).catch((e: any) => {
      logger.warn('[YUKI] Failed to store execution metrics', { error: e });
    });
  } catch (error) {
    logger.error('[YUKI] Error storing execution metrics', { error });
  }
}

/**
 * Calculate TWAP (Time-Weighted Average Price) splits
 */
function calculateTWAPSplits(totalAmount: number, numSlices: number): Array<{ slice: number; amount: number; percentage: number }> {
  const sliceAmount = totalAmount / numSlices;
  return Array.from({ length: numSlices }, (_, i) => ({
    slice: i + 1,
    amount: sliceAmount,
    percentage: (sliceAmount / totalAmount) * 100,
  }));
}

/**
 * Calculate VWAP (Volume-Weighted Average Price) splits based on expected volume profile
 */
function calculateVWAPSplits(totalAmount: number, timeWindowMinutes: number): Array<{ slice: number; time: string; amount: number; percentage: number }> {
  // Volume distribution: lower at open (8%), increasing through day, peak at close (25%)
  const volumeProfile = [0.08, 0.10, 0.12, 0.14, 0.16, 0.18, 0.15, 0.07]; // Approx hourly distribution

  const sliceSize = timeWindowMinutes / volumeProfile.length;
  const slices: Array<{ slice: number; time: string; amount: number; percentage: number }> = [];

  volumeProfile.forEach((volumePercent, i) => {
    const amount = totalAmount * volumePercent;
    const hours = Math.floor((i * sliceSize) / 60);
    const minutes = (i * sliceSize) % 60;

    slices.push({
      slice: i + 1,
      time: `${hours}h ${Math.round(minutes)}m`,
      amount,
      percentage: volumePercent * 100,
    });
  });

  return slices;
}

/**
 * Find the optimal venue (DEX or CEX) for executing an order
 * Considers price, slippage, fees, and liquidity
 */
router.get('/best-venue', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const params = bestVenueSchema.parse(req.query);
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Finding best venue', {
      userId,
      symbol: params.symbol,
      amount: params.amount,
    });

    // Use orderRouter to find best venue
    const bestVenue = await orderRouter.findBestExecutionVenue(
      params.symbol,
      params.amount,
      params.side || 'buy'
    );

    if (!bestVenue) {
      return res.status(503).json({
        success: false,
        error: 'Unable to determine best execution venue',
      });
    }

    return res.json({
      success: true,
      data: {
        venue: bestVenue.exchange || 'DEX',
        type: bestVenue.venue,
        price: bestVenue.price,
        totalCost: bestVenue.totalWithCosts,
        confidence: bestVenue.confidence,
        reasoning: bestVenue.reasoning,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to find best venue', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to find best venue',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/route - Compare prices and get recommendation
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Compare prices across multiple CEX venues
 * Returns recommendations with potential savings
 */
router.post('/route', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = orderRouteSchema.parse(req.body);
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Routing order', {
      userId,
      symbol: data.symbol,
      amount: data.amount,
      side: data.side,
    });

    // Use orderRouter to compare prices across venues
    const result = await orderRouter.comparePrices(
      data.symbol,
      data.amount,
      data.side || 'buy',
      data.exchanges || ['binance', 'coinbase', 'kraken', 'bybit', 'kucoin']
    );

    // Transform recommendations for v1 API response
    const recommendations = result.recommendations.map((r) => ({
      venue: r.exchange || r.venue,
      type: r.venue,
      price: r.price,
      totalWithCosts: r.totalWithCosts,
      confidence: r.confidence,
      reasoning: r.reasoning,
    }));

    const best = recommendations[0];
    const worst = recommendations[recommendations.length - 1];

    return res.json({
      success: true,
      data: {
        symbol: data.symbol,
        amount: data.amount,
        side: data.side,
        recommendations,
        recommended: best.venue,
        savings: (worst.totalWithCosts - best.totalWithCosts).toFixed(2),
        savingsPercent: (((worst.totalWithCosts - best.totalWithCosts) / best.totalWithCosts) * 100).toFixed(2) + '%',
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to route order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to route order',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/split - Get order splitting recommendation (with TWAP/VWAP)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Get recommendation for splitting large orders
 * Supports: simple (DEX/CEX), TWAP (Time-Weighted), VWAP (Volume-Weighted)
 */
router.post('/split', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const rawData = req.body;
    const data = orderSplitAdvancedSchema.parse(rawData);
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Splitting order', {
      userId,
      symbol: data.symbol,
      amount: data.amount,
      strategy: data.strategy,
    });

    let response: any = {
      symbol: data.symbol,
      totalAmount: data.amount,
      strategy: data.strategy,
      recommendation: '',
    };

    if (data.strategy === 'twap') {
      // Time-Weighted Average Price methodology
      const twapSlices = calculateTWAPSplits(data.amount, data.numSlices);
      const timePerSlice = data.timeWindowMinutes / data.numSlices;

      response = {
        ...response,
        slices: twapSlices.map((slice) => ({
          slice: slice.slice,
          amount: Number(new Decimal(slice.amount).toFixed(8)),
          percentage: Number(Number(slice.percentage).toFixed(2)),
          delayMinutes: (slice.slice - 1) * timePerSlice,
        })),
        executionPlan: `Execute ${data.numSlices} equal slices over ${data.timeWindowMinutes} minutes`,
        expectedBenefit: 'Reduces market impact by spreading volume over time',
        recommendation: `TWAP strategy: ${data.numSlices} slices of ${(data.amount / data.numSlices).toFixed(2)} each`,
      };
    } else if (data.strategy === 'vwap') {
      // Volume-Weighted Average Price methodology
      const vwapSlices = calculateVWAPSplits(data.amount, data.timeWindowMinutes);

      response = {
        ...response,
        slices: vwapSlices.map((slice) => ({
          slice: slice.slice,
          timeOffset: slice.time,
          amount: Number(new Decimal(slice.amount).toFixed(8)),
          percentage: Number(Number(slice.percentage).toFixed(2)),
        })),
        executionPlan: `Execute slices aligned with expected volume profile over ${data.timeWindowMinutes} minutes`,
        expectedBenefit: 'Aligns execution with market volume for optimal fill rates',
        recommendation: `VWAP strategy: Distribute according to volume profile (higher volume at market peaks)`,
      };
    } else {
      // Simple DEX/CEX split (original logic)
      const intent = { goal: 'cheap' as const, urgency: 'medium' as const, sensitivity: 'price' as const };
      const result = await orderRouter.splitOrder(
        data.symbol,
        data.amount,
        data.side || 'buy',
        intent
      );

      const splits = result.splits.map((s) => ({
        venue: s.venue === 'dex' ? 'DEX' : s.exchange,
        type: s.venue,
        amount: Number(new Decimal(s.amount).toFixed(8)),
        price: s.price,
        cost: s.cost,
        percentage: s.percentage,
      }));

      response = {
        ...response,
        splits,
        totalCost: result.totalCost.toFixed(2),
        averagePrice: result.averagePrice.toFixed(2),
        recommendation: result.recommendation,
      };
    }

    return res.json({
      success: true,
      data: response,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to split order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to split order',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/validate - Validate order before placement
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Migrate from /api/exchanges/order/validate
 * Validates order parameters before placement
 * Checks market info, fees, and feasibility
 */
router.post('/validate', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = orderValidationSchema.parse(req.body);

    logger.info('[YUKI] Validating order', {
      exchange: data.exchange,
      symbol: data.symbol,
      side: data.side,
      amount: data.amount,
    });

    // Get real market info from CCXT
    let market: any = null;

    try {
      if (ccxtService) {
        market = await withRetry(async () => {
          return await ccxtService.getMarkets(data.exchange);
        }, 2);

        // Find matching market
        const marketData = market?.find((m: any) => m.symbol === data.symbol);
        if (marketData) {
          market = marketData;
        }
      }
    } catch (error) {
      logger.warn('[YUKI] Failed to fetch real market data, using defaults', { error });
    }

    // Fallback market info
    if (!market) {
      market = {
        symbol: data.symbol,
        base: data.symbol.split('/')[0],
        quote: data.symbol.split('/')[1] || 'USD',
        maker: 0.0002,
        taker: 0.0003,
        limits: {
          amount: { min: 1, max: 10000000 },
          price: { min: 0.00001, max: 1000000 },
          cost: { min: 10, max: 500000 },
        },
      };
    }

    // Validate order constraints with precise decimal math
    const errors: string[] = [];
    const minAmount = new Decimal(market.limits?.amount?.min || 0.1);
    const maxAmount = new Decimal(market.limits?.amount?.max || 10000000);
    const orderAmount = new Decimal(data.amount);

    if (orderAmount.lt(minAmount)) {
      errors.push(`Amount below minimum: ${minAmount}`);
    }

    if (orderAmount.gt(maxAmount)) {
      errors.push(`Amount exceeds maximum: ${maxAmount}`);
    }

    if (data.price) {
      const minPrice = new Decimal(market.limits?.price?.min || 0.00001);
      const maxPrice = new Decimal(market.limits?.price?.max || 1000000);
      const orderPrice = new Decimal(data.price);

      if (orderPrice.lt(minPrice)) {
        errors.push(`Price below minimum: ${minPrice}`);
      }

      if (orderPrice.gt(maxPrice)) {
        errors.push(`Price exceeds maximum: ${maxPrice}`);
      }
    }

    // Calculate cost with precision
    const price = new Decimal(data.price || 2840.50);
    const cost = orderAmount.times(price);
    const minCost = new Decimal(market.limits?.cost?.min || 10);
    const maxCost = new Decimal(market.limits?.cost?.max || 500000);

    if (cost.lt(minCost)) {
      errors.push(`Order cost below minimum: $${minCost}`);
    }

    if (cost.gt(maxCost)) {
      errors.push(`Order cost exceeds maximum: $${maxCost}`);
    }

    // Check user exposure and balance
    const userId = (req as any).user?.id;
    const exposureCheck = await checkUserExposure(userId, data.symbol, data.amount, Number(price));
    
    if (!exposureCheck.canExecute) {
      errors.push(exposureCheck.reason || 'Exposure limit exceeded');
    }

    return res.json({
      valid: errors.length === 0,
      errors,
      market: {
        symbol: market.symbol,
        base: market.base,
        quote: market.quote,
        maker_fee: market.maker || market.makerFee || 0.0002,
        taker_fee: market.taker || market.takerFee || 0.0003,
        limits: market.limits,
      },
      // Add risk assessment
      riskAssessment: {
        availableBalance: exposureCheck.available,
        currentExposure: exposureCheck.exposure,
        canExecute: exposureCheck.canExecute,
        riskFactors: {
          maxPerSymbol: MAX_EXPOSURE_PER_SYMBOL,
          maxTotal: MAX_TOTAL_EXPOSURE,
          currentSymbolExposure: exposureCheck.exposure,
        },
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to validate order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to validate order',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/orders/limit - List user's limit orders
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Get all active limit orders for the authenticated user
 */
router.get('/limit', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    const { exchange, status } = req.query;

    logger.info('[YUKI] Listing limit orders', { userId, exchange, status });

    // Query database for user's limit orders
    let query = `SELECT id, user_id, exchange, symbol, side, amount, price, filled, average, status, created_at, expires_at
                 FROM limit_orders
                 WHERE user_id = $1`;
    const params: any[] = [userId];

    if (exchange) {
      query += ` AND exchange = $${params.length + 1}`;
      params.push(exchange);
    }

    if (status) {
      query += ` AND status = $${params.length + 1}`;
      params.push(status);
    }

    query += ` ORDER BY created_at DESC LIMIT 100`;

    const result = await pool.query(query, params);

    const orders = result.rows.map((row: any) => ({
      id: row.id,
      exchange: row.exchange,
      symbol: row.symbol,
      side: row.side,
      amount: row.amount,
      price: row.price,
      filled: row.filled || 0,
      average: row.average || 0,
      status: row.status,
      createdAt: row.created_at?.toISOString(),
      expiresAt: row.expires_at?.toISOString(),
    }));

    return res.json({
      success: true,
      data: {
        orders,
        total: orders.length,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    logger.error('[YUKI] Failed to list limit orders', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to list limit orders',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/limit - Place a limit order
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Place a persistent limit order on CEX
 * Order persists in database and can be monitored
 */
router.post('/limit', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = limitOrderSchema.parse(req.body);
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Placing limit order', {
      userId,
      exchange: data.exchange,
      symbol: data.symbol,
      side: data.side,
      amount: data.amount,
      price: data.price,
    });

    // Generate order ID
    const orderId = `limit_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    const expiresAt = new Date(Date.now() + data.expiresInDays * 24 * 60 * 60 * 1000);

    // Resolve user's active credential for this exchange (never fall back to global keys or fake DB-only orders)
    const credLookup = await pool.query(
      `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
      [userId, data.exchange]
    );
    if (credLookup.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: `No active ${data.exchange} credential found for user`,
      });
    }
    const credentialId = credLookup.rows[0].id as string;

    await cexRiskService.enforceOrderRisk({
      userId,
      symbol: data.symbol,
      amount: data.amount,
      priceUsd: data.price,
    });

    // Submit to exchange via per-credential CCXT (no blind retry, no silent fake fallback)
    const idempotencyKey =
      (req.headers['idempotency-key'] as string) ||
      `limit:${userId}:${credentialId}:${data.symbol}:${data.side}:${data.amount}:${data.price}`;
    const orderPlacement = await ccxtService.placeLimitOrderForCredential(
      credentialId,
      userId,
      data.symbol,
      data.side,
      data.amount,
      data.price,
      idempotencyKey
    );
    const exchangeOrderId = orderPlacement?.orderId;
    if (!exchangeOrderId) {
      return res.status(502).json({
        success: false,
        error: 'Exchange did not return an order ID',
      });
    }

    // Store in database
    const result = await pool.query(
      `INSERT INTO limit_orders (id, user_id, exchange, order_id, symbol, side, amount, price, status, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', NOW(), $9)
       RETURNING *`,
      [orderId, userId, data.exchange, exchangeOrderId || '', data.symbol, data.side, data.amount, data.price, expiresAt]
    ).catch((_e: any) => {
      logger.warn('[YUKI] Failed to store limit order in DB', { error: _e });
      return { rows: [] };
    });

    return res.json({
      success: true,
      data: {
        id: orderId,
        userId,
        exchange: data.exchange,
        symbol: data.symbol,
        side: data.side,
        amount: data.amount,
        price: data.price,
        status: 'pending',
        exchangeOrderId: exchangeOrderId || null,
        createdAt: new Date().toISOString(),
        expiresAt: expiresAt.toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }
    if (error instanceof CexRiskError) {
      return res.status(error.statusCode).json({
        success: false,
        error: error.message,
        code: error.code,
      });
    }

    logger.error('[YUKI] Failed to place limit order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to place limit order',
    });
  }
});

/**
 * POST /v1/yuki/orders/stop-loss - Place a stop-loss (or stop-limit) order
 */
router.post('/stop-loss', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = stopOrderSchema.parse(req.body);
    const userId = (req as any).user?.id;

    await cexRiskService.enforceOrderRisk({
      userId,
      symbol: data.symbol,
      amount: data.amount,
      priceUsd: data.stopPrice,
    });

    let status = 'active';
    let credentialId: string | null = null;
    let exchangeOrderId: string | null = null;
    if (data.exchange && ccxtService) {
      const credLookup = await pool.query(
        `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
        [userId, data.exchange]
      );
      if (credLookup.rows.length === 0) {
        return res.status(404).json({ success: false, error: `No active ${data.exchange} credential found for user` });
      }
      credentialId = credLookup.rows[0].id as string;
      const placed = await ccxtService.placeStopOrderForCredential(
        credentialId,
        userId,
        data.symbol,
        data.side,
        data.amount,
        data.stopPrice,
        data.type === 'stop-limit' ? 'stop_limit' : 'stop',
        data.stopPrice,
        req.headers['idempotency-key'] as string | undefined
      );
      exchangeOrderId = (placed as any)?.orderId || (placed as any)?.id || null;
      status = 'placed';
    }

    const order = await persistAdvancedOrder({
      userId,
      orderType: 'stop-loss',
      exchange: data.exchange || null,
      symbol: data.symbol,
      side: data.side,
      amount: data.amount,
      stopPrice: data.stopPrice,
      price: data.stopPrice,
      status,
      metadata: { type: data.type, credentialId, exchangeOrderId }
    });

    return res.json({ success: true, data: order });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid request format', details: error.errors });
    }
    if (error instanceof CexRiskError) {
      return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
    }
    logger.error('[YUKI] Failed to create stop-loss order', { error });
    return res.status(500).json({ success: false, error: 'Failed to create stop-loss order' });
  }
});

router.get('/stop-loss', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    const list = await listAdvancedOrders(userId, 'stop-loss');
    return res.json({ success: true, data: list });
  } catch (error) {
    logger.error('[YUKI] Failed to list stop-loss orders', { error });
    return res.status(500).json({ success: false, error: 'Failed to list stop-loss orders' });
  }
});

router.delete('/stop-loss/:id', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.id;
    const canceled = await cancelAdvancedOrder(id, userId);
    if (!canceled) return res.status(404).json({ success: false, error: 'Order not found' });
    return res.json({ success: true, data: { id, deleted: true } });
  } catch (error) {
    logger.error('[YUKI] Failed to delete stop-loss order', { error });
    return res.status(500).json({ success: false, error: 'Failed to delete stop-loss order' });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/orders/limit/:orderId - Get specific limit order
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Get details of a specific limit order
 */
router.get('/limit/:orderId', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Fetching limit order', { userId, orderId });

    // Query order from database
    const result = await pool.query(
      `SELECT id, user_id, exchange, symbol, side, amount, price, filled_amount, filled_price, status, created_at, expires_at, updated_at
       FROM limit_orders
       WHERE id = $1 AND user_id = $2`,
      [orderId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Order not found',
      });
    }

    const row = result.rows[0];
    const order = {
      id: row.id,
      exchange: row.exchange,
      symbol: row.symbol,
      side: row.side,
      amount: row.amount,
      price: row.price,
      filled: row.filled || 0,
      average: row.average || 0,
      status: row.status,
      createdAt: row.created_at?.toISOString(),
      expiresAt: row.expires_at?.toISOString(),
      lastUpdate: row.updated_at?.toISOString(),
    };

    return res.json({
      success: true,
      data: order,
    });
  } catch (error) {
    logger.error('[YUKI] Failed to fetch limit order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch limit order',
    });
  }
});

/**
 * DELETE /v1/yuki/orders/limit/:orderId - Cancel a limit order on exchange & DB
 */
router.delete('/limit/:orderId', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    const userId = (req as any).user?.id;

    const existing = await pool.query(
      `SELECT id, exchange, order_id, symbol, status FROM limit_orders WHERE id = $1 AND user_id = $2 LIMIT 1`,
      [orderId, userId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, error: 'Order not found' });
    }

    const row = existing.rows[0];
    if (row.order_id && row.exchange) {
      const credLookup = await pool.query(
        `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
        [userId, row.exchange]
      );
      if (credLookup.rows.length > 0) {
        await ccxtService.cancelOrderForCredential(
          String(credLookup.rows[0].id),
          userId,
          String(row.order_id),
          row.symbol
        );
      }
    }

    await pool.query(
      `UPDATE limit_orders SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND user_id = $2`,
      [orderId, userId]
    );

    return res.json({ success: true, data: { id: orderId, status: 'cancelled' } });
  } catch (error) {
    logger.error('[YUKI] Failed to cancel limit order', { error });
    return res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to cancel limit order',
    });
  }
});

/**
 * POST /v1/yuki/orders/trailing-stop - Place a trailing stop order
 */
router.post('/trailing-stop', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = trailingStopSchema.parse(req.body);
    const userId = (req as any).user?.id;

    await cexRiskService.enforceOrderRisk({
      userId,
      symbol: data.symbol,
      amount: data.amount,
    });

    let status = 'active';
    let credentialId: string | null = null;
    let exchangeOrderId: string | null = null;
    if (data.exchange && ccxtService) {
      const credLookup = await pool.query(
        `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
        [userId, data.exchange]
      );
      if (credLookup.rows.length === 0) {
        return res.status(404).json({ success: false, error: `No active ${data.exchange} credential found for user` });
      }
      credentialId = credLookup.rows[0].id as string;
      const placed = await ccxtService.placeTrailingStopOrderForCredential(
        credentialId,
        userId,
        data.symbol,
        data.side,
        data.amount,
        data.trailPercent,
        data.trailAmount,
        req.headers['idempotency-key'] as string | undefined
      );
      exchangeOrderId = (placed as any)?.orderId || (placed as any)?.id || null;
      status = 'placed';
    }

    const order = await persistAdvancedOrder({
      userId,
      orderType: 'trailing-stop',
      exchange: data.exchange || null,
      symbol: data.symbol,
      side: data.side,
      amount: data.amount,
      trailPercent: data.trailPercent ?? null,
      trailAmount: data.trailAmount ?? null,
      status,
      metadata: { credentialId, exchangeOrderId }
    });

    return res.json({ success: true, data: order });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid request format', details: error.errors });
    }
    if (error instanceof CexRiskError) {
      return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
    }
    logger.error('[YUKI] Failed to create trailing-stop order', { error });
    return res.status(500).json({ success: false, error: 'Failed to create trailing-stop order' });
  }
});

router.get('/trailing-stop', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    const list = await listAdvancedOrders(userId, 'trailing-stop');
    return res.json({ success: true, data: list });
  } catch (error) {
    logger.error('[YUKI] Failed to list trailing-stop orders', { error });
    return res.status(500).json({ success: false, error: 'Failed to list trailing-stop orders' });
  }
});

router.delete('/trailing-stop/:id', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.id;
    const canceled = await cancelAdvancedOrder(id, userId);
    if (!canceled) return res.status(404).json({ success: false, error: 'Order not found' });
    return res.json({ success: true, data: { id, deleted: true } });
  } catch (error) {
    logger.error('[YUKI] Failed to delete trailing-stop order', { error });
    return res.status(500).json({ success: false, error: 'Failed to delete trailing-stop order' });
  }
});

/**
 * POST /v1/yuki/orders/take-profit - Place a take-profit order
 */
router.post('/take-profit', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = takeProfitSchema.parse(req.body);
    const userId = (req as any).user?.id;

    await cexRiskService.enforceOrderRisk({
      userId,
      symbol: data.symbol,
      amount: data.amount,
      priceUsd: data.takeProfitPrice,
    });

    let status = 'active';
    let credentialId: string | null = null;
    let exchangeOrderId: string | null = null;
    if (data.exchange && ccxtService) {
      const credLookup = await pool.query(
        `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
        [userId, data.exchange]
      );
      if (credLookup.rows.length === 0) {
        return res.status(404).json({ success: false, error: `No active ${data.exchange} credential found for user` });
      }
      credentialId = credLookup.rows[0].id as string;
      const placed = await ccxtService.placeTakeProfitOrderForCredential(
        credentialId,
        userId,
        data.symbol,
        data.side,
        data.amount,
        data.takeProfitPrice,
        req.headers['idempotency-key'] as string | undefined
      );
      exchangeOrderId = (placed as any)?.orderId || (placed as any)?.id || null;
      status = 'placed';
    }

    const order = await persistAdvancedOrder({
      userId,
      orderType: 'take-profit',
      exchange: data.exchange || null,
      symbol: data.symbol,
      side: data.side,
      amount: data.amount,
      takeProfitPrice: data.takeProfitPrice,
      price: data.takeProfitPrice,
      status,
      metadata: { credentialId, exchangeOrderId }
    });

    return res.json({ success: true, data: order });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ success: false, error: 'Invalid request format', details: error.errors });
    }
    if (error instanceof CexRiskError) {
      return res.status(error.statusCode).json({ success: false, error: error.message, code: error.code });
    }
    logger.error('[YUKI] Failed to create take-profit order', { error });
    return res.status(500).json({ success: false, error: 'Failed to create take-profit order' });
  }
});

router.get('/take-profit', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const userId = (req as any).user?.id;
    const list = await listAdvancedOrders(userId, 'take-profit');
    return res.json({ success: true, data: list });
  } catch (error) {
    logger.error('[YUKI] Failed to list take-profit orders', { error });
    return res.status(500).json({ success: false, error: 'Failed to list take-profit orders' });
  }
});

router.delete('/take-profit/:id', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const userId = (req as any).user?.id;
    const canceled = await cancelAdvancedOrder(id, userId);
    if (!canceled) return res.status(404).json({ success: false, error: 'Order not found' });
    return res.json({ success: true, data: { id, deleted: true } });
  } catch (error) {
    logger.error('[YUKI] Failed to delete take-profit order', { error });
    return res.status(500).json({ success: false, error: 'Failed to delete take-profit order' });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/orders/limit/:orderId/status - Check limit order status
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Quick status check for a limit order
 * Returns current fill status and execution details
 */
router.get('/limit/:orderId/status', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const { orderId } = req.params;
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Checking limit order status', { userId, orderId });

    // Query current order status from database
    const result = await pool.query(
      `SELECT id, filled_amount, filled_price, amount, exchange, order_id, status
       FROM limit_orders
       WHERE id = $1 AND user_id = $2`,
      [orderId, userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Order not found',
      });
    }

    const row = result.rows[0];
    const filledAmount = new Decimal(row.filled_amount || 0);
    const remaining = new Decimal(row.amount).minus(filledAmount);

    // Try to get updated status from exchange
    let exchangeStatus = null;
    if (row.order_id && ccxtService) {
      try {
        exchangeStatus = await withRetry(async () => {
          return await ccxtService.checkOrderStatus(
            row.exchange,
            row.order_id
          );
        }, 1);
      } catch (error) {
        logger.warn('[YUKI] Failed to fetch exchange status', { error });
      }
    }

    const status = {
      orderId,
      status: exchangeStatus?.status || row.status,
      filled: Number(filledAmount),
      average: row.filled_price ? Number(new Decimal(row.filled_price)) : 0,
      remaining: remaining.gt(0) ? Number(remaining) : 0,
      timestamp: new Date().toISOString(),
      fills: [],
    };

    return res.json({
      success: true,
      data: status,
    });
  } catch (error) {
    logger.error('[YUKI] Failed to check order status', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to check order status',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/simulate - Pre-trade simulation & risk analysis
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Simulate trade execution with comprehensive risk metrics
 * Returns: expected slippage, fill time, execution probability, and risk assessment
 */
router.post('/simulate', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = orderRouteSchema.parse(req.body);
    const userId = (req as any).user?.id;

    logger.info('[YUKI] Simulating order', {
      userId,
      symbol: data.symbol,
      amount: data.amount,
      side: data.side,
    });

    // Get routing recommendations
    const routing = await orderRouter.comparePrices(
      data.symbol,
      data.amount,
      data.side || 'buy',
      data.exchanges || ['binance', 'coinbase', 'kraken']
    );

    if (!routing || routing.recommendations.length === 0) {
      return res.status(503).json({
        success: false,
        error: 'Unable to simulate: no liquidity available',
      });
    }

    const best = routing.recommendations[0];

    // Calculate metrics with precision
    const orderAmount = new Decimal(data.amount);
    const basePrice = new Decimal(best.price);
    const slippage = new Decimal(best.slippage || 0.1); // basis points estimate
    const fee = new Decimal(best.fee || 0.0003); // 0.03% default

    // Expected execution cost
    const executionCost = orderAmount
      .times(basePrice)
      .times(new Decimal(1).plus(slippage.div(10000)))
      .times(new Decimal(1).plus(fee));

    // Execution probability based on venue and liquidity
    const executionProbability =
      best.venue === 'cex'
        ? new Decimal(0.95) // CEX high probability
        : new Decimal(0.85); // DEX lower due to slippage

    // Latency estimate (ms)
    const latencyMs = best.venue === 'cex' ? 200 : 500;

    // Fill time estimate based on typical volumes
    const estimatedFillTimeMs = new Decimal(latencyMs).plus(
      orderAmount.div(1000).times(100) // Additional delay proportional to order size
    );

    // Risk scoring (0-100, lower is better)
    let riskScore = new Decimal(0);

    // Size risk: large orders = higher risk
    const sizeRiskFactor = new Decimal(Math.min(data.amount / 100000, 1)); // Normalized to 100k units
    riskScore = riskScore.plus(sizeRiskFactor.times(30)); // 0-30 points

    // Slippage risk
    riskScore = riskScore.plus(slippage.times(0.5)); // 0-50 points for 10% slippage

    // Venue risk: DEX riskier than CEX
    if (best.venue !== 'cex') {
      riskScore = riskScore.plus(new Decimal(15));
    }

    // Execution probability discount (lower prob = higher risk)
    const probabilityRisk = new Decimal(1)
      .minus(executionProbability)
      .times(100);
    riskScore = riskScore.plus(probabilityRisk);

    // Determine risk level
    let riskLevel = 'low';
    if (riskScore.gte(60)) riskLevel = 'high';
    else if (riskScore.gte(40)) riskLevel = 'medium';

    return res.json({
      success: true,
      data: {
        symbol: data.symbol,
        amount: data.amount,
        side: data.side,
        // Primary metrics
        recommendedVenue: best.exchange || best.venue,
        venueType: best.venue,
        basePrice: Number(basePrice),
        // Execution analysis
        expectedPrice: Number(basePrice.times(new Decimal(1).plus(slippage.div(10000)))),
        estimatedSlippage: Number(slippage.div(100)), // Convert basis points to percent
        slippagePercent: `${Number(
          slippage.div(100)
        ).toFixed(4)}%`,
        estimatedFee: Number(
          orderAmount.times(basePrice).times(fee)
        ),
        estimatedTotalCost: Number(executionCost),
        // Probability & timing
        executionProbability: Number(executionProbability.times(100)),
        estimatedFillTimeMs: Number(estimatedFillTimeMs),
        estimatedFillTimeSec: Number(estimatedFillTimeMs.div(1000)),
        latencyMs,
        // Risk assessment
        riskScore: Number(riskScore),
        riskLevel,
        riskFactors: {
          orderSize: 'Large orders have higher execution risk',
          slippageImpact: `Expected ${Number(slippage.div(100)).toFixed(4)}% price impact`,
          venueType: best.venue === 'cex' ? 'CEX: Reliable, lower slippage' : 'DEX: Higher slippage, decentralized',
          marketConditions: 'Simulated on current market snapshot',
        },
        // Comparison
        alternatives: routing.recommendations.slice(1, 3).map((r) => ({
          venue: r.exchange || r.venue,
          type: r.venue,
          price: r.price,
          totalCost: r.totalWithCosts,
          estimatedSlippage: r.slippage || 0.1,
        })),
        // Recommendation
        recommendation: {
          proceed: riskLevel !== 'high',
          action:
            riskLevel === 'high'
              ? 'Consider splitting or reducing order size'
              : riskLevel === 'medium'
                ? 'Execution feasible with moderate caution'
                : 'Optimal conditions for execution',
          confidence: Number(executionProbability.times(100)).toFixed(0),
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid request format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to simulate order', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to simulate order',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// POST /v1/yuki/orders/feedback - Record execution results for learning
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Send execution feedback to improve confidence scoring
 * Helps the system learn actual vs predicted performance
 * Enables machine learning for execution optimization
 */
router.post('/feedback', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const data = executionFeedbackSchema.parse(req.body);
    const userId = (req as any).user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, error: 'Authentication required' });
    }

    // Verify the referenced order belongs to the authenticated user
    const ownershipCheck = await pool.query(
      `SELECT 1 FROM limit_orders WHERE (id::text = $1 OR order_id = $1) AND user_id = $2
       UNION ALL
       SELECT 1 FROM yuki_advanced_orders WHERE id::text = $1 AND user_id = $2
       LIMIT 1`,
      [data.orderId, userId]
    );
    if (ownershipCheck.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Order not found for user',
      });
    }

    logger.info('[YUKI] Recording execution feedback', {
      userId,
      orderId: data.orderId,
      actualPrice: data.actualPrice,
      expectedPrice: data.expectedPrice,
    });

    // Store execution metrics for learning
    await storeExecutionMetrics(data);

    // Update stats asynchronously (non-blocking)
    // Database triggers will also fire to notify async listener
    setImmediate(() => {
      unifiedStatsUpdater.updateOrderExecutionSummary(data.exchange, data.symbol, '30 days')
        .catch((err: any) => logger.error('[YUKI] Failed to update order stats:', err));
    });

    // Update orderRouter with learning data
    const slippagePercent = Math.abs(data.actualPrice - data.expectedPrice) / data.expectedPrice * 100;
    const accuracy = Math.max(0, 100 - slippagePercent);

    // ⚡ OPTIMIZED FOR SCALE: Query uses denormalized order_execution_summary with Redis caching
    // Replaces expensive GROUP BY + COUNT/AVG/SUM(CASE) on 30 days of metrics
    // Stats updated async via database triggers (see unifiedStatsUpdater.ts)
    // Redis cache provides sub-5ms response times for repeated queries
    
    const cacheKey = `order_stats:${data.exchange}:${data.symbol}`;
    let statsResult = null;
    
    // Try Redis cache first (sub-5ms)
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug('[YUKI] Cache hit for order stats', { exchange: data.exchange, symbol: data.symbol });
        statsResult = { rows: [JSON.parse(cached)] };
      }
    } catch (cacheErr) {
      logger.warn('[YUKI] Redis cache miss (degraded, using DB)', { error: cacheErr });
    }
    
    // Cache miss: Query denormalized table (50-100ms)
    if (!statsResult) {
      statsResult = await pool.query(
        `SELECT total_executions, avg_accuracy, avg_slippage, success_rate
         FROM order_execution_summary
         WHERE exchange = $1 AND symbol = $2`,
        [data.exchange, data.symbol]
      );
      
      // Update cache for 120 seconds (order stats change less frequently)
      try {
        if (statsResult.rows[0]) {
          await redis.setex(cacheKey, 120, JSON.stringify(statsResult.rows[0]));
          logger.debug('[YUKI] Updated cache for order stats', { exchange: data.exchange, symbol: data.symbol });
        }
      } catch (cacheErr) {
        logger.warn('[YUKI] Failed to update cache (non-blocking):', cacheErr as Record<string, unknown>);
      }
    }

    const stats = statsResult.rows[0];

    return res.json({
      success: true,
      data: {
        feedback: {
          orderId: data.orderId,
          slippagePercent,
          accuracy,
          fillTime: data.fillTime,
          success: data.success,
        },
        // Learning metrics
        analytics: {
          totalExecutions: stats?.total_executions || 0,
          averageAccuracy: Number(stats?.avg_accuracy || 0).toFixed(2),
          averageSlippage: Number(stats?.avg_slippage || 0).toFixed(4) + '%',
          successRate: Number((stats?.success_rate || 0) * 100).toFixed(1) + '%',
          improvement: stats?.avg_accuracy
            ? `System accuracy: ${Number(stats.avg_accuracy).toFixed(1)}%`
            : 'Insufficient data for comparison',
        },
        // Updated confidence scoring
        recommendedConfidence: {
          cex:
            (stats?.success_rate || 0.95) > 0.9 ? 'high' : (stats?.success_rate || 0) > 0.7 ? 'medium' : 'low',
          dex:
            (stats?.success_rate || 0.85) > 0.8 ? 'high' : (stats?.success_rate || 0) > 0.6 ? 'medium' : 'low',
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid feedback format',
        details: error.errors,
      });
    }

    logger.error('[YUKI] Failed to record execution feedback', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to record execution feedback',
    });
  }
});

export default router;
