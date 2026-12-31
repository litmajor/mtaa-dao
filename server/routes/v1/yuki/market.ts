
/**
 * YUKI Market Router - Real-Time Market Data & Analysis
 * 
 * Routes for price feeds, market opportunities, and liquidity information:
 * - GET /v1/yuki/market/prices         - Real-time token prices
 * - GET /v1/yuki/market/opportunities  - Actionable market opportunities
 * - GET /v1/yuki/market/liquidity/:symbol - Liquidity depth by symbol
 * 
 * Authentication: Optional (some endpoints public, others user-scoped)
 * Rate Limiting: Higher for public endpoints (300/min), lower for user-specific (60/min)
 */

import express, { type Request, type Response } from 'express';
import { z } from 'zod';
import { isAuthenticated } from '../../../auth';
import { logger } from '../../../utils/logger';
import { pool } from '../../../db';
import { ccxtService } from '../../../services/ccxtService';
import { marketUniverseBuilder } from '../../../services/marketUniverseBuilder';
import { priceOracle } from '../../../services/priceOracle';
import { dexService } from '../../../services/dexRoutingService';
import { orderRouter } from '../../../services/orderRouter';
import { unifiedStatsUpdater } from '../../../services/unifiedStatsUpdater';
import { VenueStatsCache } from '../../../services/unifiedStatsCache';
import { redis } from '../../../services/redis';
import { strategyDashboardService } from '../../../services/strategyDashboardService';

const router = express.Router();

const inMemoryTopCache = new Map<string, { data: any; expiresAt: number }>();
let isWarmingTopMarkets = false;

async function warmTopMarketsCache(): Promise<void> {
  if (isWarmingTopMarkets) return;
  isWarmingTopMarkets = true;
  try {
    const exchanges = ccxtService.getAvailableExchanges();
    if (exchanges.length === 0) return;

    const allowedQuotes = new Set(['USDT', 'USDC', 'USD', 'BUSD', 'DAI', 'TUSD', 'USTC']);
    const agg = new Map<string, any>();

    const results = await Promise.allSettled(
      exchanges.map(async (exchange) => {
        const tickers = await Promise.race([
          ccxtService.getTickersFromExchange(exchange),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Warm timeout')), 5_000)),
        ]);
        let count = 0;
        for (const ticker of tickers) {
          if (ticker.symbol.includes(':')) continue;
          const [rawBase, rawQuote] = ticker.symbol.split('/');
          const base = (rawBase || '').toUpperCase();
          const quote = (rawQuote || '').split(':')[0].toUpperCase();
          if (!base || !allowedQuotes.has(quote)) continue;
          count++;
          const entry = agg.get(base) || {
            symbol: base,
            priceSum: 0,
            samples: 0,
            bidSum: 0,
            bidSamples: 0,
            askSum: 0,
            askSamples: 0,
            volume24h: 0,
            changeSum: 0,
            changeSamples: 0,
            timestamp: 0,
            markets: [],
            exchanges: new Set<string>(),
          };
          entry.priceSum += ticker.last;
          entry.samples += 1;
          if (ticker.bid > 0) {
            entry.bidSum += ticker.bid;
            entry.bidSamples += 1;
          }
          if (ticker.ask > 0) {
            entry.askSum += ticker.ask;
            entry.askSamples += 1;
          }
          entry.volume24h += ticker.volume;
          if (typeof ticker.percentage === 'number') {
            entry.changeSum += ticker.percentage;
            entry.changeSamples += 1;
          }
          entry.timestamp = Math.max(entry.timestamp, ticker.timestamp);
          entry.markets.push({
            exchange,
            symbol: ticker.symbol,
            last: ticker.last,
            bid: ticker.bid,
            ask: ticker.ask,
            volume24h: ticker.volume,
            change24h: ticker.percentage ?? null,
            timestamp: ticker.timestamp,
          });
          entry.exchanges.add(exchange);
          agg.set(base, entry);
        }
        return { exchange, spotTickerCount: count };
      })
    );

    if (agg.size === 0) return;

    const exchangeStatus = Object.fromEntries(
      results.map((r, i) => [
        exchanges[i],
        r.status === 'fulfilled'
          ? { ok: r.value.spotTickerCount > 0, tickerCount: r.value.spotTickerCount }
          : { ok: false, tickerCount: 0, error: 'Warm failed' },
      ])
    );

    const allSorted = Array.from(agg.values())
      .map((v) => ({
        symbol: v.symbol,
        name: v.symbol,
        price: v.priceSum / v.samples,
        bid: v.bidSamples > 0 ? v.bidSum / v.bidSamples : null,
        ask: v.askSamples > 0 ? v.askSum / v.askSamples : null,
        change24h: v.changeSamples > 0 ? v.changeSum / v.changeSamples : 0,
        marketCap: null,
        circulatingSupply: null,
        volume24h: v.volume24h,
        timestamp: v.timestamp,
        markets: v.markets,
        exchanges: Array.from(v.exchanges),
        category: 'cefi',
      }))
      .sort((a, b) => b.volume24h - a.volume24h);

    for (const lim of [100, 500]) {
      const assets = allSorted.slice(0, lim).map((a, idx) => ({ ...a, rank: idx + 1 }));
      const payload = { assets, exchanges: exchangeStatus, timestamp: new Date().toISOString(), warmed: true };
      const key = `yuki:market:top:${lim}:${[...exchanges].sort().join(',')}`;
      inMemoryTopCache.set(key, { data: payload, expiresAt: Date.now() + 120_000 });
      try {
        await redis.set(key, JSON.stringify(payload), 120);
      } catch {
        // ignore redis write errors during warm
      }
    }
    logger.info(`[MARKET] Warmed top markets cache (${allSorted.length} assets)`);
  } catch (err) {
    logger.debug('[MARKET] Background top-markets warm skipped', { err });
  } finally {
    isWarmingTopMarkets = false;
  }
}

if (process.env.NODE_ENV !== 'test') {
  setTimeout(() => void warmTopMarketsCache(), 3_000).unref();
  setInterval(() => void warmTopMarketsCache(), 120_000).unref();
}

// GET /v1/yuki/market/universe - Cached CEX asset coverage, without loading every ticker.
router.get('/universe', isAuthenticated, async (req: Request, res: Response) => {
  const parsePositiveInteger = (value: unknown, fallback: number): number => {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
  };
  const page = parsePositiveInteger(req.query.page, 1);
  const pageSize = Math.min(parsePositiveInteger(req.query.pageSize, 50), 100);
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toUpperCase() : '';
  const exchange = typeof req.query.exchange === 'string' ? req.query.exchange.trim().toLowerCase() : '';
  const coverage = typeof req.query.coverage === 'string' ? req.query.coverage : 'all';

  if (!['all', 'arbitrage', 'single', 'dex'].includes(coverage)) {
    return res.status(400).json({
      success: false,
      error: { message: 'coverage must be all, arbitrage, single, or dex' },
    });
  }

  const availableExchanges = ccxtService.getAvailableExchanges();
  if (exchange && exchange !== 'all' && !availableExchanges.includes(exchange)) {
    return res.status(400).json({
      success: false,
      error: { message: `Unsupported exchange: ${exchange}`, available: availableExchanges },
    });
  }

  try {
    let assets = marketUniverseBuilder.getUniverse();
    if (assets.length === 0) {
      assets = await marketUniverseBuilder.buildUniverse(availableExchanges);
    }

    if (assets.length === 0) {
      return res.status(503).json({
        success: false,
        error: { message: 'Market universe is not available yet' },
      });
    }

    const filtered = assets.filter((asset) => {
      if (search && ![
        asset.symbol,
        asset.coingeckoId ?? '',
        asset.chain ?? '',
        asset.category ?? '',
      ].some((value) => value.toUpperCase().includes(search))) {
        return false;
      }
      if (exchange && exchange !== 'all' && !asset.availableOn.includes(exchange)) return false;
      if (coverage === 'arbitrage' && !asset.arbitrageEligible) return false;
      if (coverage === 'single' && asset.arbitrageEligible) return false;
      if (coverage === 'dex' && !asset.dexMarkets?.length) return false;
      return true;
    });

    const offset = (page - 1) * pageSize;
    return res.json({
      success: true,
      data: {
        assets: filtered.slice(offset, offset + pageSize),
        total: filtered.length,
        page,
        pageSize,
        availableExchanges,
        stats: marketUniverseBuilder.getStats(),
      },
    });
  } catch (error) {
    logger.error('[MARKET] Failed to read market universe', {
      error: error instanceof Error ? error.message : String(error),
    });
    return res.status(503).json({
      success: false,
      error: { message: 'Unable to load market universe' },
    });
  }
});

// GET /v1/yuki/market/top - Aggregated top assets across exchanges
router.get('/top', async (req: Request, res: Response) => {
  try {
    const parsedLimit = Number.parseInt((req.query.limit as string) || '100', 10);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1) {
      return res.status(400).json({
        success: false,
        error: { message: 'Limit must be a positive integer' },
      });
    }
    const limit = Math.min(parsedLimit, 500);
    const exchangesQuery = (req.query.exchanges as string) || '';
    const availableExchanges = ccxtService.getAvailableExchanges();
    const requestedExchanges = exchangesQuery
      ? exchangesQuery.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
      : availableExchanges;
    const invalidExchanges = requestedExchanges.filter((exchange) => !availableExchanges.includes(exchange));
    if (invalidExchanges.length > 0) {
      return res.status(400).json({
        success: false,
        error: { message: `Unsupported exchanges: ${invalidExchanges.join(', ')}` },
      });
    }
    const exchanges = requestedExchanges.filter((exchange) => availableExchanges.includes(exchange));
    if (exchanges.length === 0) {
      return res.status(503).json({
        success: false,
        error: { message: 'No requested exchanges are available' },
      });
    }

    const cacheKey = `yuki:market:top:${limit}:${[...exchanges].sort().join(',')}`;
    const staleCacheKey = `${cacheKey}:stale`;
    const memHit = inMemoryTopCache.get(cacheKey);
    if (memHit && memHit.expiresAt > Date.now()) {
      return res.json({ success: true, data: memHit.data });
    }
    let staleResponseData: unknown;
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        return res.json({ success: true, data: JSON.parse(cached) });
      }
      const stale = await redis.get(staleCacheKey);
      if (stale) staleResponseData = JSON.parse(stale);
    } catch (error) {
      logger.debug('[MARKET] Failed to read cached top assets', { error });
    }

    const allowedQuotes = new Set(['USDT', 'USDC', 'USD', 'BUSD', 'DAI', 'TUSD', 'USTC']);
    const agg = new Map<string, {
      symbol: string;
      priceSum: number;
      samples: number;
      bidSum: number;
      bidSamples: number;
      askSum: number;
      askSamples: number;
      volume24h: number;
      changeSum: number;
      changeSamples: number;
      timestamp: number;
      markets: Array<{
        exchange: string;
        symbol: string;
        last: number;
        bid: number;
        ask: number;
        volume24h: number;
        change24h: number | null;
        timestamp: number;
      }>;
      exchanges: Set<string>;
    }>();
    const exchangeResults = await Promise.allSettled(exchanges.map(async (exchange) => {
      try {
        let deadline: NodeJS.Timeout | undefined;
        const tickers = await Promise.race([
          ccxtService.getTickersFromExchange(exchange),
          new Promise<never>((_, reject) => {
            deadline = setTimeout(
              () => reject(new Error(`Bulk ticker request timed out after 4000ms for ${exchange}`)),
              4_000
            );
          }),
        ]).finally(() => {
          if (deadline) clearTimeout(deadline);
        });
        let spotTickerCount = 0;
        for (const ticker of tickers) {
          if (ticker.symbol.includes(':')) continue;
          const [rawBase, rawQuote] = ticker.symbol.split('/');
          const base = (rawBase || '').toUpperCase();
          const quote = (rawQuote || '').split(':')[0].toUpperCase();
          if (!base || !allowedQuotes.has(quote)) continue;
          spotTickerCount++;
          const entry = agg.get(base) || {
            symbol: base,
            priceSum: 0,
            samples: 0,
            bidSum: 0,
            bidSamples: 0,
            askSum: 0,
            askSamples: 0,
            volume24h: 0,
            changeSum: 0,
            changeSamples: 0,
            timestamp: 0,
            markets: [],
            exchanges: new Set<string>(),
          };
          entry.priceSum += ticker.last;
          entry.samples += 1;
          if (ticker.bid > 0) {
            entry.bidSum += ticker.bid;
            entry.bidSamples += 1;
          }
          if (ticker.ask > 0) {
            entry.askSum += ticker.ask;
            entry.askSamples += 1;
          }
          entry.volume24h += ticker.volume;
          if (typeof ticker.percentage === 'number') {
            entry.changeSum += ticker.percentage;
            entry.changeSamples += 1;
          }
          entry.timestamp = Math.max(entry.timestamp, ticker.timestamp);
          entry.markets.push({
            exchange,
            symbol: ticker.symbol,
            last: ticker.last,
            bid: ticker.bid,
            ask: ticker.ask,
            volume24h: ticker.volume,
            change24h: ticker.percentage ?? null,
            timestamp: ticker.timestamp,
          });
          entry.exchanges.add(exchange);
          agg.set(base, entry);
        }
        return { exchange, spotTickerCount };
      } catch (e: any) {
        logger.warn(`[MARKET] Failed to fetch bulk tickers from ${exchange}: ${e.message}`);
        throw e;
      }
    }));

    const exchangeStatus = Object.fromEntries(exchangeResults.map((result, index) => {
      const exchange = exchanges[index];
      if (result.status === 'rejected') {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        return [exchange, { ok: false, tickerCount: 0, error: message }];
      }
      return [exchange, {
        ok: result.value.spotTickerCount > 0,
        tickerCount: result.value.spotTickerCount,
        ...(result.value.spotTickerCount === 0 ? { error: 'No supported spot tickers returned' } : {}),
      }];
    }));
    const exchangeSummary = exchangeResults.map((result, index) => {
      if (result.status === 'rejected') {
        const message = result.reason instanceof Error ? result.reason.message : String(result.reason);
        return `${exchanges[index]}: ${message}`;
      }
      return `${exchanges[index]}: ${result.value.spotTickerCount} spot tickers`;
    }).join('; ');

    if (exchangeResults.every((result) => result.status === 'rejected') || agg.size === 0) {
      if (staleResponseData !== undefined) {
        logger.warn('[MARKET] Live CEX market data unavailable; serving stale top-assets cache');
        res.setHeader('X-Market-Data-Stale', 'true');
        return res.json({ success: true, data: staleResponseData });
      }

      // Fallback to PriceOracle (with 3s timeout) + DexScreener trending pairs so CEX/DEX discovery stays online
      const fallbackTokens = ['BTC', 'ETH', 'SOL', 'CELO', 'AVAX', 'ARB', 'OP', 'MATIC', 'LINK', 'AAVE', 'UNI', 'USDC', 'USDT', 'cUSD'];
      const oraclePrices = await Promise.race([
        priceOracle.getPrices(fallbackTokens),
        new Promise<Map<string, any>>((resolve) => setTimeout(() => resolve(new Map()), 3_000)),
      ]).catch(() => new Map<string, any>());
      const dexVenues = dexService.getSupportedDEXes().map((d) => `${d.name} (${d.chain})`);
      const fallbackAssets = fallbackTokens
        .map((sym, idx) => {
          const p = oraclePrices.get(sym);
          const priceUsd = Number(p?.priceUsd ?? 0);
          if (!(priceUsd > 0)) return null;
          const isDexPrimary = ['CELO', 'cUSD', 'ARB', 'OP', 'AAVE', 'UNI', 'USDC', 'USDT'].includes(sym);
          return {
            rank: idx + 1,
            symbol: sym,
            name: sym,
            price: priceUsd,
            bid: priceUsd * 0.999,
            ask: priceUsd * 1.001,
            change24h: Number(p?.priceChange24h ?? 0),
            marketCap: null,
            circulatingSupply: null,
            volume24h: Number(p?.volume24h ?? 0),
            timestamp: Date.now(),
            markets: [],
            exchanges: isDexPrimary ? dexVenues.slice(0, 4) : ['oracle', ...dexVenues.slice(0, 2)],
            category: isDexPrimary ? 'defi' : 'cefi',
          };
        })
        .filter((a): a is NonNullable<typeof a> => a !== null)
        .slice(0, limit);

      if (fallbackAssets.length === 0) {
        try {
          const { dexscreenerClient } = await import('../../../services/dexscreenerClient');
          const pairs = await Promise.race([
            dexscreenerClient.getTrendingPairsOnChain('ethereum', { minLiquidityUsd: 50000, limit: 25 }),
            new Promise<any[]>((resolve) => setTimeout(() => resolve([]), 3_000)),
          ]);
          for (const pair of pairs) {
            const sym = pair?.baseToken?.symbol;
            const priceUsd = Number(pair?.priceUsd || 0);
            if (!sym || !(priceUsd > 0)) continue;
            fallbackAssets.push({
              rank: fallbackAssets.length + 1,
              symbol: sym,
              name: pair.baseToken?.name || sym,
              price: priceUsd,
              bid: priceUsd * 0.999,
              ask: priceUsd * 1.001,
              change24h: Number(pair?.priceChange?.h24 ?? 0),
              marketCap: pair?.fdv ?? null,
              circulatingSupply: null,
              volume24h: Number(pair?.volume?.h24 ?? 0),
              timestamp: Date.now(),
              markets: [],
              exchanges: [pair.dexId || 'uniswap'],
              category: 'defi',
            });
          }
        } catch {
          // ignore
        }
      }

      if (fallbackAssets.length > 0) {
        res.setHeader('X-Market-Data-Fallback', 'oracle-dex');
        return res.json({
          success: true,
          data: {
            assets: fallbackAssets,
            exchanges: exchangeStatus,
            timestamp: new Date().toISOString(),
            fallback: 'oracle-dex',
          },
        });
      }

      return res.status(503).json({
        success: false,
        error: { message: `Live market data is unavailable. ${exchangeSummary}` },
        exchanges: exchangeStatus,
      });
    }

    const dexAssets: any[] = [];
    try {
      const dexTokens = ['CELO', 'cUSD', 'AERO', 'UNI', 'AAVE', 'ARB', 'OP'];
      const dexPrices = await priceOracle.getPrices(dexTokens);
      const dexVenues = dexService.getSupportedDEXes().map((d) => `${d.name} (${d.chain})`);
      for (const sym of dexTokens) {
        if (agg.has(sym)) continue;
        const p = dexPrices.get(sym);
        const priceUsd = Number(p?.priceUsd ?? 0);
        if (!(priceUsd > 0)) continue;
        dexAssets.push({
          symbol: sym,
          name: sym,
          price: priceUsd,
          bid: priceUsd * 0.999,
          ask: priceUsd * 1.001,
          change24h: Number(p?.priceChange24h ?? 0),
          marketCap: null,
          circulatingSupply: null,
          volume24h: Number(p?.volume24h ?? 0),
          timestamp: Date.now(),
          markets: [],
          exchanges: dexVenues.slice(0, 4),
          category: 'defi',
        });
      }
    } catch {
      // ignore dex enrichment failure
    }

    const assets = [...Array.from(agg.values())
      .map((v) => ({
        symbol: v.symbol,
        name: v.symbol,
        price: v.priceSum / v.samples,
        bid: v.bidSamples > 0 ? v.bidSum / v.bidSamples : null,
        ask: v.askSamples > 0 ? v.askSum / v.askSamples : null,
        change24h: v.changeSamples > 0 ? v.changeSum / v.changeSamples : 0,
        marketCap: null,
        circulatingSupply: null,
        volume24h: v.volume24h,
        timestamp: v.timestamp,
        markets: v.markets,
        exchanges: Array.from(v.exchanges),
        category: 'cefi',
      })), ...dexAssets]
      .sort((a, b) => b.volume24h - a.volume24h)
      .slice(0, limit)
      .map((asset, index) => ({ ...asset, rank: index + 1 }));

    const responseData = {
      assets,
      exchanges: exchangeStatus,
      timestamp: new Date().toISOString(),
    };
    try {
      const serialized = JSON.stringify(responseData);
      await Promise.all([
        redis.setex(cacheKey, 15, serialized),
        redis.setex(staleCacheKey, 300, serialized),
      ]);
    } catch (error) {
      logger.debug('[MARKET] Failed to cache top assets (non-blocking)', { error });
    }

    return res.json({ success: true, data: responseData });
  } catch (error: any) {
    logger.error('[MARKET] Failed to aggregate top assets', { error });
    return res.status(500).json({ success: false, error: { message: error.message } });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// Schemas
// ════════════════════════════════════════════════════════════════════════════════

const symbolSchema = z.object({
  symbol: z.string().min(1, 'Symbol required'),
});

const pricesQuerySchema = z.object({
  symbols: z.string().optional(), // comma-separated
  include_charts: z.enum(['true', 'false']).optional().default('false'),
});

const opportunitiesQuerySchema = z.object({
  type: z.enum(['arbitrage', 'liquidity_gap', 'volatility']).optional(),
  minProfit: z.string().optional().default('0.5'), // % profit threshold
  limit: z.string().optional().default('20'),
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/market/prices - Real-time token prices
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Get real-time prices for tokens across connected venues
 * Returns spot and futures prices where available
 */
router.get('/prices', async (req: Request, res: Response) => {
  try {
    const query = pricesQuerySchema.parse(req.query);
    const symbols = query.symbols?.split(',').map((s) => s.trim()) || ['BTC/USD', 'ETH/USD'];

    logger.info('[MARKET] Fetching prices', { symbols, userId: (req as any).user?.id });

    const prices: any = {};
    const errors: string[] = [];

    for (const symbol of symbols) {
      try {
        // Fetch from primary price oracle
        const price = await priceOracle.getPrice(symbol);

        if (price && typeof price === 'object' && ('priceUsd' in price || 'price' in price)) {
          const priceValue = Number((price as any).priceUsd ?? (price as any).price ?? 0);
          prices[symbol] = {
            symbol,
            price: priceValue,
            currency: 'USD',
            timestamp: new Date().toISOString(),
            source: (price as any).source || 'priceOracle',
            confidence: (price as any).confidence ?? 0.95,
          };

          // Optionally include 24h chart summary from real oracle telemetry (no Math.random())
          if (query.include_charts === 'true') {
            const change24h = Number((price as any).priceChange24h ?? 0);
            const volume24h = Number((price as any).volume24h ?? 0);
            const pct = Number.isFinite(change24h) ? Math.abs(change24h) / 100 : 0;
            prices[symbol].chart = {
              high24h: Number((priceValue * (1 + pct)).toFixed(6)),
              low24h: Number((priceValue * Math.max(0, 1 - pct)).toFixed(6)),
              change24h,
              volume24h,
            };
          }
        } else {
          errors.push(`No price data for ${symbol}`);
          prices[symbol] = {
            symbol,
            price: null,
            error: 'Price not available',
          };
        }
      } catch (e) {
        logger.warn(`[MARKET] Failed to fetch price for ${symbol}`, { error: e });
        errors.push(`Failed to fetch ${symbol}`);
        prices[symbol] = {
          symbol,
          price: null,
          error: 'Fetch failed',
        };
      }
    }

    return res.json({
      success: errors.length === 0,
      data: {
        prices,
        timestamp: new Date().toISOString(),
        symbols_requested: symbols.length,
        symbols_available: Object.keys(prices).filter((k) => prices[k].price !== null).length,
      },
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid query parameters',
        details: error.errors,
      });
    }

    logger.error('[MARKET] Failed to fetch prices', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch market prices',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/market/opportunities - Market opportunities (arbitrage, gaps)
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Identify actionable market opportunities:
 * - Arbitrage opportunities between venues
 * - Liquidity gaps (buy/sell imbalances)
 * - High volatility periods (for options traders)
 */
router.get('/opportunities', isAuthenticated, async (req: Request, res: Response) => {
  try {
    const query = opportunitiesQuerySchema.parse(req.query);
    const userId = (req as any).user?.id;
    const minProfit = parseFloat(query.minProfit);
    const limit = parseInt(query.limit);

    logger.info('[MARKET] Scanning opportunities', {
      userId,
      type: query.type,
      minProfit,
      limit,
    });

    // Get user's connected exchanges for venue comparison
    const exchangesResult = await pool.query(
      `SELECT id, exchange FROM cex_credentials WHERE user_id = $1 AND is_active = true LIMIT 5`,
      [userId]
    );

    const venues = exchangesResult.rows.map((r: any) => r.exchange?.toLowerCase());

    // ⚡ OPTIMIZED FOR SCALE: Query uses denormalized venue_execution_stats with Redis caching
    // Replaces expensive GROUP BY + COUNT/AVG on execution_metrics log
    // Stats updated async via database triggers (see unifiedStatsUpdater.ts)
    // Redis cache provides sub-5ms response times for repeated requests
    
    let metricsResult = null;
    const cacheKey = `venue_stats:${userId}`;
    
    // Try Redis cache first (sub-5ms)
    try {
      const cached = await redis.get(cacheKey);
      if (cached) {
        logger.debug('[MARKET] Cache hit for venue stats', { userId });
        metricsResult = { rows: JSON.parse(cached) };
      }
    } catch (cacheErr) {
      logger.warn('[MARKET] Cache miss (degraded, using DB)', { error: cacheErr });
    }
    
    // Cache miss: Query denormalized table (50-100ms)
    if (!metricsResult) {
      metricsResult = await pool.query(
        `SELECT 
          symbol, 
          venue,
          avg_price,
          price_range,
          trade_count,
          last_trade,
          avg_slippage
         FROM venue_execution_stats 
         WHERE user_id = $1
         ORDER BY price_range DESC
         LIMIT 100`,
        [userId]
      );
      
      // Update cache for 60 seconds (opportunities change frequently)
      try {
        if (metricsResult.rows.length > 0) {
          await redis.setex(cacheKey, 60, JSON.stringify(metricsResult.rows));
          logger.debug('[MARKET] Updated cache for venue stats', { userId });
          
          // Cache individual venue stats for VenueStatsCache (for granular access)
          for (const row of metricsResult.rows) {
            setImmediate(async () => {
              try {
                await VenueStatsCache.set(userId, row.symbol, row.venue, row);
              } catch (e) {
                logger.warn('[MARKET] Failed to cache individual stat:', { error: e });
              }
            });
          }
        }
      } catch (cacheErr) {
        logger.warn('[MARKET] Failed to update cache (non-blocking):', { error: cacheErr });
      }
    }

    const opportunities: any[] = [];

    // Detect arbitrage opportunities (price differences > threshold)
    if (!query.type || query.type === 'arbitrage') {
      const symbolGroups = new Map<string, any[]>();
      metricsResult.rows.forEach((row: any) => {
        if (!symbolGroups.has(row.symbol)) {
          symbolGroups.set(row.symbol, []);
        }
        symbolGroups.get(row.symbol)!.push(row);
      });

      for (const [symbol, priceData] of symbolGroups) {
        if (priceData.length > 1) {
          const prices = priceData.map((p: any) => p.avg_price).sort((a: number, b: number) => a - b);
          const profitPct = ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100;

          if (profitPct > minProfit) {
            const buyVenue = priceData.find((p: any) => p.avg_price === prices[0])?.venue;
            const sellVenue = priceData.find((p: any) => p.avg_price === prices[prices.length - 1])?.venue;
            
            opportunities.push({
              id: `arb_${symbol}_${Date.now()}`,
              type: 'arbitrage',
              symbol,
              buyVenue,
              sellVenue,
              buyPrice: prices[0],
              sellPrice: prices[prices.length - 1],
              profitPct: parseFloat(profitPct.toFixed(2)),
              confidence: 0.85,
              ttl: 300, // seconds until stale
              scannedAt: new Date().toISOString(),
            });
          }
        }
      }
    }

    // Detect liquidity gaps (high volatility)
    if (!query.type || query.type === 'liquidity_gap') {
      metricsResult.rows.forEach((row: any) => {
        const volatility = row.price_range > 0 ? (row.price_range / row.avg_price) * 100 : 0;
        if (volatility > 2) {
          opportunities.push({
            id: `gap_${row.symbol}_${row.venue}_${Date.now()}`,
            type: 'liquidity_gap',
            symbol: row.symbol,
            venue: row.venue,
            avgPrice: parseFloat(row.avg_price.toFixed(2)),
            volatility: parseFloat(volatility.toFixed(2)),
            confidence: Math.min(0.9, row.trade_count / 100), // More trades = more confidence
            lastTrade: row.last_trade,
            scannedAt: new Date().toISOString(),
          });
        }
      });
    }

    // Volatility opportunities
    if (!query.type || query.type === 'volatility') {
      metricsResult.rows.forEach((row: any) => {
        const volatility = row.price_range > 0 ? (row.price_range / row.avg_price) * 100 : 0;
        if (volatility > 5) {
          opportunities.push({
            id: `vol_${row.symbol}_${Date.now()}`,
            type: 'volatility',
            symbol: row.symbol,
            venue: row.venue,
            volatility: parseFloat(volatility.toFixed(2)),
            potentialMove: `±${parseFloat(((row.price_range / row.avg_price) * 50).toFixed(2))}%`,
            confidence: 0.8,
            scannedAt: new Date().toISOString(),
          });
        }
      });
    }

    // Record arbitrage route events and update unified stats after scanning.
    setImmediate(async () => {
      try {
        for (const opp of opportunities.filter((o) => o.type === 'arbitrage')) {
          orderRouter.recordArbitrageRoute({
            id: opp.id,
            userId,
            symbol: opp.symbol,
            buyVenue: opp.buyVenue || 'unknown',
            sellVenue: opp.sellVenue || 'unknown',
            buyPrice: opp.buyPrice,
            sellPrice: opp.sellPrice,
            profitPct: opp.profitPct,
            confidence: opp.confidence,
            scannedAt: opp.scannedAt,
          });
        }

        if (typeof unifiedStatsUpdater.updateVenueExecutionStats === 'function') {
          for (const row of metricsResult.rows) {
            await unifiedStatsUpdater.updateVenueExecutionStats(userId, row.symbol, row.venue, '1 day');
          }
        }
      } catch (e) {
        logger.warn('[MARKET] Failed to record arbitrage routes or update unified venue stats:', { error: e });
      }
    });

    return res.json({
      success: true,
      data: {
        opportunities: opportunities.slice(0, limit),
        total: opportunities.length,
        minProfit,
        venues: venues,
        scanTime: new Date().toISOString(),
        // Strategy triggers: include strategies with upcoming rebalances
        strategyTriggers: await (async () => {
          try {
            const top = await strategyDashboardService.getStrategyRankings('aum', 10);
            const now = Date.now();
            return top.map((s) => ({
              id: s.id,
              name: s.name,
              nextRebalance: s.nextRebalance,
              lastRebalance: s.lastRebalance,
              triggerDue: Number(s.nextRebalance) !== Infinity && (Number(s.nextRebalance) - now) <= 60 * 60 * 1000, // due within 1h
              riskLevel: s.riskLevel,
            }));
          } catch (e) {
            logger.warn('[MARKET] Failed to fetch strategy triggers', { error: e });
            return [];
          }
        })(),
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid query parameters',
        details: error.errors,
      });
    }

    logger.error('[MARKET] Failed to scan opportunities', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to scan market opportunities',
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════════
// GET /v1/yuki/market/liquidity/:symbol - Liquidity depth by symbol
// ════════════════════════════════════════════════════════════════════════════════

/**
 * Get liquidity depth (order book depth) for a symbol across venues
 * Shows cumulative liquidity at various price levels
 */
router.get('/liquidity/:symbol', async (req: Request, res: Response) => {
  try {
    const { symbol } = symbolSchema.parse(req.params);
    const limit = parseInt((req.query.limit as string) || '20');

    logger.info('[MARKET] Fetching liquidity depth', { symbol, limit });

    const liquidityData: any = {
      symbol,
      bids: [], // Buy side liquidity
      asks: [], // Sell side liquidity
      venues: [],
    };

    // Try to fetch order book data from connected exchanges
    try {
      // Get a sample exchange for order book data
      const ccxt = (ccxtService as any).exchanges['binance'] || (ccxtService as any).exchanges['coinbase'];

      if (ccxt) {
        const orderBook = await ccxt.fetchOrderBook(symbol, limit);

        if (orderBook) {
          // Aggregate bids (buy side)
          let bidAccum = 0;
          liquidityData.bids = orderBook.bids.slice(0, limit).map((bid: any[]) => {
            bidAccum += bid[1];
            return {
              price: bid[0],
              size: bid[1],
              cumulativeSize: bidAccum,
            };
          });

          // Aggregate asks (sell side)
          let askAccum = 0;
          liquidityData.asks = orderBook.asks.slice(0, limit).map((ask: any[]) => {
            askAccum += ask[1];
            return {
              price: ask[0],
              size: ask[1],
              cumulativeSize: askAccum,
            };
          });

          // Calculate spreads and liquidity metrics
          const bestBid = liquidityData.bids[0]?.price || 0;
          const bestAsk = liquidityData.asks[0]?.price || 0;
          const spread = bestAsk - bestBid;
          const spreadBps = bestBid > 0 ? (spread / bestBid) * 10000 : 0;

          liquidityData.metrics = {
            bestBid,
            bestAsk,
            bid_ask_spread: parseFloat(spread.toFixed(8)),
            spread_bps: parseFloat(spreadBps.toFixed(2)),
            mid_price: parseFloat(((bestBid + bestAsk) / 2).toFixed(8)),
            total_bid_liquidity: liquidityData.bids.reduce(
              (sum: number, b: any) => sum + b.size,
              0
            ),
            total_ask_liquidity: liquidityData.asks.reduce(
              (sum: number, a: any) => sum + a.size,
              0
            ),
          };
        }
      }
    } catch (e) {
      logger.warn(`[MARKET] Could not fetch order book for ${symbol}`, { error: e });
    }

    return res.json({
      success: true,
      data: {
        ...liquidityData,
        timestamp: new Date().toISOString(),
        source: 'CCXT aggregator',
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Invalid symbol format',
        details: error.errors,
      });
    }

    logger.error('[MARKET] Failed to fetch liquidity depth', { error });
    return res.status(500).json({
      success: false,
      error: 'Failed to fetch liquidity depth',
    });
  }
});

export default router;
