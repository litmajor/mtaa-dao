/**
 * Price Oracle Service (Production)
 *
 * Display path  → getPrice / getPrices          (availability-oriented)
 * Valuation path → getValuationPrice / getValuationPrices  (integrity-oriented)
 *
 * Valuation guarantees
 * ─────────────────────────────────────────────────────────────
 * • Allowlisted symbols only (no auto-discovery)
 * • Quorum of independent sources within max deviation
 * • Median of agreeing sources (not first success)
 * • DEX ignored unless liquidity ≥ floor
 * • CEX uses multi-exchange mid (bid/ask), rejects stale/crossed
 * • Circuit breaker on jumps vs last good valuation
 * • Fail closed when confidence is insufficient
 * • Full source audit trail on every valuation
 */

import { logger } from '../utils/logger';
import { db } from '../db';
import { metricsCollector } from '../monitoring/metricsCollector';
import { eq } from 'drizzle-orm';
import { getGatewayAgentService } from '../core/agents/gateway/service';
import { getGatewayService } from './gateway';
import type { GatewayEvent } from './gateway/types';
import { redis } from './redis';
import { ccxtService } from './ccxtService';
import { dexscreenerClient } from './dexscreenerClient';
import { tokenRegistry, type TokenMetadata } from './tokenRegistry';
import { valuationAssets } from '../../shared/schema';
import {
  parseCusdPoolMinimumLiquidityUsd,
  readCeloCusdUniswapPools,
  summarizeCusdUniswapPools,
} from './celoCusdUniswapOracle';
import {
  ChainlinkFeedReader,
  parseChainlinkFeedConfig,
  defaultChainlinkProvider,
  type ChainlinkFeedConfig,
  type ChainlinkFeedKind,
  type ChainlinkMode,
  type ChainlinkObservation,
} from './chainlinkFeedReader';
import {
  CUSD_COMPOSITE_AUTHORITY_ID,
  CUSD_COMPOSITE_IDENTITY,
  CUSD_COMPOSITE_POLICY_VERSION,
  DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY,
  getCUsdCompositeActivationBlockers,
  readCeloCusdCompositeValuation,
  type CUsdCompositeActivationPolicy,
} from './cusdCompositeValuationAuthority';
import {
  applyPercentDiscount,
  decimalStringToFiniteNumber,
} from './exactDecimal';

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

export interface PriceData {
  symbol: string;
  name: string;
  priceUsd: number;
  priceChange24h: number;
  marketCap: number;
  volume24h: number;
  lastUpdated: Date;
  /** Present on display path only when known */
  source?: PriceSource;
}

export type PriceSource =
  | 'gateway'
  | 'coingecko'
  | 'ccxt'
  | 'dexscreener'
  | 'chainlink'
  | 'uniswap-v3'
  | 'cusd-composite';

export interface ChainlinkValuationStatus {
  mode: ChainlinkMode;
  kind: ChainlinkFeedKind;
  status: 'shadow' | 'quorum' | 'agreed' | 'unavailable';
  priceUsd?: number;
  deviationPct?: number;
  feedUpdatedAt?: string;
}

export interface SourceQuote {
  source: PriceSource;
  priceUsd: number;
  /** Extra quality signals */
  liquidityUsd?: number;
  exchangeCount?: number;
  asOf: number;
  raw?: unknown;
}

export type ValuationConfidence = 'high' | 'medium' | 'low' | 'none';

export interface ValuationPrice {
  symbol: string;
  priceUsd: number;
  /** Exact decimal projection when the authority computes a fixed-point value. */
  priceUsdExact?: string;
  /** Exact post-haircut price, when the valuation has an exact price projection. */
  haircutPriceUsdExact?: string;
  /** Present only for an explicitly approved single-authority policy. */
  authorityId?: string;
  confidence: ValuationConfidence;
  /** Sources that participated in the median */
  sourcesUsed: SourceQuote[];
  /** Sources fetched but rejected (outlier, low liquidity, stale, …) */
  sourcesRejected: Array<SourceQuote & { reason: string }>;
  asOf: Date;
  /** Circuit breaker tripped */
  frozen?: boolean;
  haircutPriceUsd?: number; // price after optional risk haircut
  /** Records whether a configured Chainlink feed was unavailable, agreed, or observed. */
  chainlink?: ChainlinkValuationStatus;
}

export interface ValuationOptions {
  /** Require more independent sources than the configured minimum */
  minSources?: number;
  /** Require tighter agreement than the configured maximum */
  maxDeviationPct?: number;
  /** Apply risk haircut (default true for non-stables) */
  applyHaircut?: boolean;
  /** Retained for API compatibility; frozen valuations always fail closed */
  failOnFreeze?: boolean;
}

// ─────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────

const cfg = {
  cacheTtlMs: Number(process.env.PRICE_ORACLE_CACHE_MS ?? 60_000),
  longCacheTtlMs: Number(process.env.PRICE_ORACLE_LONG_CACHE_MS ?? 300_000),
  maxCacheSize: Number(process.env.PRICE_ORACLE_MAX_CACHE ?? 1_000),
  failureCooldownMs: Number(process.env.PRICE_ORACLE_FAILURE_COOLDOWN_MS ?? 5_000),
  dedupTtlSec: Number(process.env.PRICE_ORACLE_DEDUP_TTL_SEC ?? 15),
  rateLimitThreshold: Number(process.env.PRICE_ORACLE_RATE_LIMIT ?? 10),
  rateLimitWindowMs: 60_000,
  maxBackoffMultiplier: 32,

  // Valuation
  valuationMinSources: Number(process.env.VALUATION_MIN_SOURCES ?? 2),
  valuationMaxAgeMs: Number(process.env.VALUATION_MAX_AGE_MS ?? 15_000),
  valuationCexMinExchanges: Number(process.env.VALUATION_CEX_MIN_EXCHANGES ?? 2),
  valuationCexMaxQuoteAgeMs: Number(
    process.env.VALUATION_CEX_MAX_QUOTE_AGE_MS ?? 5_000
  ),
  valuationDexMinLiquidityUsd: Number(
    process.env.VALUATION_DEX_MIN_LIQUIDITY_USD ?? 25_000
  ),
  /** Circuit: freeze if move exceeds this % vs either price anchor */
  circuitMaxJumpPct: Number(process.env.VALUATION_CIRCUIT_JUMP_PCT ?? 8),
  circuitWindowMs: Number(process.env.VALUATION_CIRCUIT_WINDOW_MS ?? 60_000),
};

const CIRCUIT_ANCHOR_HALF_LIFE_MS = 30 * 60_000;

const COINGECKO_API = 'https://api.coingecko.com/api/v3';

type ValuationAssetClass = 'stable' | 'major' | 'mid' | 'alt';

interface ValuationAssetConfig {
  coingeckoId?: string;
  assetClass: ValuationAssetClass;
  maxDeviationPct: number;
  haircutPct: number;
  chain?: string;
  contractAddress?: string;
}

const HARDCODED_NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  BNB: 'BNB',
  USDC: 'USD Coin',
  USDT: 'Tether',
  CELO: 'Celo',
  CUSD: 'Celo Dollar',
  CEUR: 'Celo Euro',
  WBTC: 'Wrapped Bitcoin',
};

const CEX_INCOMPATIBLE_STABLES = new Set(['CUSD', 'CEUR', 'CKES']);
/** Celo-native USDC and USDT: dollar references a Celo stablecoin pool can be read against. */
const CELO_USD_STABLE_REFERENCES = new Set([
  '0xceba9300f2b948710d2653dd7b07f33a8b32118c',
  '0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e',
]);

// ─────────────────────────────────────────────────────────────
// Small utilities
// ─────────────────────────────────────────────────────────────

class TtlMap<T> {
  private entries = new Map<string, { value: T; expiresAt: number }>();

  set(key: string, value: T, ttlMs: number): void {
    this.entries.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  get(key: string): T | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (Date.now() >= e.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  pruneExpired(): void {
    const now = Date.now();
    for (const [k, e] of this.entries) {
      if (now >= e.expiresAt) this.entries.delete(k);
    }
  }

  get size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  forEach(cb: (value: T, key: string) => void): void {
    this.pruneExpired();
    for (const [k, e] of this.entries) cb(e.value, k);
  }
}

function median(values: number[]): number {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function relDeviation(a: number, b: number): number {
  const midpoint = (a + b) / 2;
  if (midpoint <= 0) return Infinity;
  return (Math.abs(a - b) / midpoint) * 100;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object' && 'message' in error) {
    const message = error.message;
    if (message !== undefined && message !== null && String(message)) return String(message);
  }
  try {
    const serialized = JSON.stringify(error);
    if (serialized) return serialized;
  } catch {
    // Fall back to the value's string representation when it is not serializable.
  }
  return String(error);
}

function retryAfterMs(value: string | null, now: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

  const retryAt = Date.parse(value);
  return Number.isNaN(retryAt) ? undefined : Math.max(0, retryAt - now);
}

// ─────────────────────────────────────────────────────────────
// Service
// ─────────────────────────────────────────────────────────────

interface CacheEntry {
  data: PriceData;
  timestamp: number;
}

interface RateLimitState {
  requestCount: number;
  resetTime: number;
  backoffMultiplier: number;
  nextRetryTime: number;
}

interface FailureCooldown {
  gateway?: number;
  coingecko?: number;
  ccxt?: number;
  dexscreener?: number;
  chainlink?: number;
  'uniswap-v3'?: number;
  'cusd-composite'?: number;
}

interface DiscoveryState {
  queue: Set<string>;
  isRunning: boolean;
  lastRun: number;
  discoveredCount: number;
  failedSymbols: TtlMap<number>;
}

interface LastGoodValuation {
  priceUsd: number;
  at: number;
}

export class PriceOracleService {
  private cache = new Map<string, CacheEntry>();
  private pendingRequests = new Map<string, Promise<PriceData | null>>();
  private pendingBatchRequests = new Map<string, Promise<Map<string, PriceData>>>();
  private pendingValuationRequests = new Map<string, Promise<ValuationPrice | null>>();
  private failureCooldowns = new Map<string, FailureCooldown>();
  private lastGoodValuation = new Map<string, LastGoodValuation>();
  private valuationAnchor = new Map<string, LastGoodValuation>();
  private frozenUntil = new Map<string, number>(); // circuit breaker
  private valuationCache = new TtlMap<ValuationPrice>();
  private valuationAllowlist = new Map<string, ValuationAssetConfig>();
  private allowlistVersion = 0;
  private allowlistReady: Promise<number> = Promise.resolve(0);
  /** Why a source last returned nothing, so an empty quorum can be explained instead of guessed. */
  private sourceNotes = new Map<string, string>();
  private note(symbol: string, source: string, reason: string): void {
    this.sourceNotes.set(`${symbol.toUpperCase()}:${source}`, reason);
  }
  private noteFor(symbol: string, source: string): string | undefined {
    return this.sourceNotes.get(`${symbol.toUpperCase()}:${source}`);
  }
  private clearNotes(symbol: string): void {
    const prefix = `${symbol.toUpperCase()}:`;
    for (const key of [...this.sourceNotes.keys()]) if (key.startsWith(prefix)) this.sourceNotes.delete(key);
  }
  private chainlinkReader = new ChainlinkFeedReader({ getProvider: defaultChainlinkProvider });
  private chainlinkFeeds = new Map<string, ChainlinkFeedConfig>();
  private chainlinkDisabled = new Set<string>();
  private chainlinkInvalidSymbols = new Set<string>();
  private chainlinkGlobalConfigInvalid = false;
  private chainlinkReady: Promise<void> = Promise.resolve();
  /** Activation requires a reviewed source change; environment variables cannot enable it. */
  private cusdCompositeActivationPolicy: CUsdCompositeActivationPolicy = {
    ...DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY,
    requiredDepthNotionalsUsd: [],
  };

  private rateLimitState: RateLimitState = {
    requestCount: 0,
    resetTime: Date.now(),
    backoffMultiplier: 1,
    nextRetryTime: 0,
  };

  private discovery: DiscoveryState = {
    queue: new Set(),
    isRunning: false,
    lastRun: 0,
    discoveredCount: 0,
    failedSymbols: new TtlMap(),
  };
  private discoveryTimeout?: ReturnType<typeof setTimeout>;

  /** Display + discovery mappings may grow; valuation eligibility is DB-admin controlled. */
  private symbolToGeckoId = new Map<string, string>();

  private _tokenRegistryCache: Map<string, string> | null = null;
  private _tokenRegistryCacheBuilt = false;
  private _coinGeckoListCache: Array<{ id: string; symbol: string; name: string }> | null =
    null;
  private _coinGeckoListCacheTime = 0;
  private sourceCooldownUntil = new Map<PriceSource, number>();
  private coinGeckoBatchCache = new Map<string, { expiresAt: number; prices: Map<string, PriceData> }>();
  private coinGeckoBatchInFlight = new Map<string, Promise<Map<string, PriceData>>>();
  private coinGeckoValuationCache = new TtlMap<SourceQuote>();
  private coinGeckoValuationUnavailable = new TtlMap<boolean>();
  private coinGeckoRequestQueue: Promise<void> = Promise.resolve();
  private nextCoinGeckoRequestAt = 0;
  private readonly coinGeckoMinimumRequestIntervalMs = 2_000;

  constructor() {
    this.subscribeToGatewayEvents();
    this.chainlinkReady = this.initChainlinkFeeds();
    this.allowlistReady = this.reloadValuationAllowlist();
    void this.allowlistReady.catch((err) => {
      logger.error('[PriceOracle] Failed to load valuation allowlist', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    void this.seedFromTokenRegistry().catch((err) => {
      logger.warn('[PriceOracle] seedFromTokenRegistry failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // ═══════════════════════════════════════════════════════════
  // VALUATION API (strict)
  // ═══════════════════════════════════════════════════════════

  /**
   * Manipulation-resistant valuation price.
   * Fail closed: returns null if quorum/confidence insufficient.
   */
  async getValuationPrice(
    symbol: string,
    options: ValuationOptions = {}
  ): Promise<ValuationPrice | null> {
    await this.allowlistReady;
    const upper = symbol.toUpperCase();
    const allow = this.valuationAllowlist.get(upper);
    if (!allow) {
      logger.warn('[PriceOracle:Valuation] Symbol not allowlisted', { symbol: upper });
      return null;
    }

    const minSources = Math.max(cfg.valuationMinSources, options.minSources ?? 0);
    const maxDeviationPct = Math.min(
      allow.maxDeviationPct,
      options.maxDeviationPct ?? allow.maxDeviationPct
    );
    const applyHaircut = options.applyHaircut !== false;
    const allowlistVersion = this.allowlistVersion;
    const compositeMode = upper === 'CUSD' && this.cusdCompositeActivationPolicy.enabled;
    const cacheKey = `${upper}:${minSources}:${maxDeviationPct}:${applyHaircut ? 'haircut' : 'raw'}:${allowlistVersion}${compositeMode ? `:${CUSD_COMPOSITE_POLICY_VERSION}` : ''}`;
    const circuitStatus = this.getValuationCircuitStatus(upper);
    if (circuitStatus.frozen) {
      logger.error('[PriceOracle:Valuation] Circuit open — cached valuation rejected', {
        symbol: upper,
        retryAt: circuitStatus.retryAt,
      });
      return null;
    }
    // Composite evidence depends on a specific current Chainlink round and pool state.
    // Re-read it on every request rather than allowing a cached quote to bypass those checks.
    const cached = compositeMode ? undefined : this.valuationCache.get(cacheKey);
    const cachedAgeMs = cached ? Date.now() - cached.asOf.getTime() : Number.POSITIVE_INFINITY;
    if (cached && cachedAgeMs >= 0 && cachedAgeMs <= cfg.valuationMaxAgeMs) {
      return cached;
    }
    const pending = this.pendingValuationRequests.get(cacheKey);
    if (pending) return pending;

    const request = this.fetchValuationPrice(upper, allow, options, allowlistVersion);
    this.pendingValuationRequests.set(cacheKey, request);
    try {
      return await request;
    } finally {
      this.pendingValuationRequests.delete(cacheKey);
    }
  }

  async getValuationPolicyVersion(symbol: string): Promise<{
    version: string;
    maxQuoteAgeMs: number;
    minSources: number;
  } | null> {
    await this.allowlistReady;
    await this.chainlinkReady;
    const upper = symbol.toUpperCase();
    const allow = this.valuationAllowlist.get(upper);
    if (!allow) return null;

    const feed = this.chainlinkFeeds.get(upper);
    const compositeEnabled = upper === 'CUSD' && this.cusdCompositeActivationPolicy.enabled;
    const compositeBlockers = compositeEnabled
      ? getCUsdCompositeActivationBlockers(this.cusdCompositeActivationPolicy, this.chainlinkFeeds.get('USDT'))
      : [];
    const compositeApproved = compositeEnabled &&
      compositeBlockers.length === 0 &&
      allow.chain?.toLowerCase() === 'celo' &&
      allow.contractAddress?.toLowerCase() === CUSD_COMPOSITE_IDENTITY.assetAddress.toLowerCase() &&
      !this.chainlinkGlobalConfigInvalid &&
      !this.chainlinkInvalidSymbols.has('USDT') &&
      !this.chainlinkDisabled.has('USDT');
    return {
      version: [
        'strict-v1',
        this.allowlistVersion,
        compositeApproved ? 1 : cfg.valuationMinSources,
        cfg.valuationMaxAgeMs,
        allow.maxDeviationPct,
        feed ? `${feed.address}:${feed.mode}` : 'no-chainlink-feed',
        compositeEnabled ? `${CUSD_COMPOSITE_POLICY_VERSION}:${compositeApproved ? 'approved' : 'blocked'}` : 'generic',
      ].join(':'),
      maxQuoteAgeMs: compositeApproved
        ? Math.min(60_000, cfg.valuationMaxAgeMs * 4)
        : cfg.valuationMaxAgeMs * 4,
      minSources: compositeApproved ? 1 : cfg.valuationMinSources,
    };
  }

  /**
   * Explain, source by source, why a valuation quorum does or does not form for a symbol.
   * Reads live sources once (no cache, no circuit state change) and reports the reason each one is missing.
   */
  async diagnoseValuation(symbol: string) {
    await this.allowlistReady;
    const upper = symbol.toUpperCase();
    const allow = this.valuationAllowlist.get(upper);
    if (!allow) return { symbol: upper, allowlisted: false as const };
    await this.chainlinkReady;
    this.clearNotes(upper);
    const feed = this.chainlinkFeeds.get(upper);
    const [quotes, chainlinkQuote] = await Promise.all([
      this.collectValuationQuotes(upper, allow),
      feed && feed.mode !== 'off' ? this.quoteChainlink(feed) : Promise.resolve(null),
    ]);
    const compositeResult = upper === 'CUSD' && this.cusdCompositeActivationPolicy.enabled
      ? await readCeloCusdCompositeValuation({
          provider: defaultChainlinkProvider(42220),
          chainlinkReader: this.chainlinkReader,
          chainlinkFeed: this.chainlinkFeeds.get('USDT'),
          policy: this.cusdCompositeActivationPolicy,
        })
      : null;
    const now = Date.now();
    const maxAgeMs = cfg.valuationMaxAgeMs * 4;
    const minSources = cfg.valuationMinSources;
    const bySource = new Map<string, SourceQuote>();
    for (const q of [...quotes, ...(chainlinkQuote ? [chainlinkQuote] : [])]) if (!bySource.has(q.source)) bySource.set(q.source, q);
    const sourcePriority: Record<PriceSource, number> = {
      'uniswap-v3': 0,
      chainlink: 1,
      ccxt: 2,
      coingecko: 3,
      dexscreener: 4,
      gateway: 5,
      'cusd-composite': 6,
    };
    const dependencyOwner = new Map<string, PriceSource>();
    const overlappingSources = new Map<PriceSource, PriceSource>();
    for (const quote of [...bySource.values()].sort(
      (left, right) => sourcePriority[left.source] - sourcePriority[right.source]
    )) {
      const owner = this.getQuotePoolDependencies(quote.raw)
        .map((dependency) => dependencyOwner.get(dependency))
        .find((source) => source !== undefined);
      if (owner) {
        overlappingSources.set(quote.source, owner);
      } else {
        for (const dependency of this.getQuotePoolDependencies(quote.raw)) {
          dependencyOwner.set(dependency, quote.source);
        }
      }
    }

    const rows = (['ccxt', 'coingecko', 'dexscreener', 'uniswap-v3', 'chainlink'] as const).map((source) => {
      const q = bySource.get(source);
      let countsTowardQuorum = false;
      let reason: string | undefined;
      if (q) {
        const ageMs = now - q.asOf;
        if (!Number.isFinite(q.priceUsd) || q.priceUsd <= 0) reason = 'invalid price';
        else if (ageMs < 0 || ageMs > maxAgeMs) reason = `stale or future-dated (${ageMs}ms; limit ${maxAgeMs}ms)`;
        else if (overlappingSources.has(source)) reason = `shares underlying pool dependency with ${overlappingSources.get(source)}`;
        else if (source === 'chainlink' && feed?.mode !== 'quorum') reason = `read fine but the feed is in "${feed?.mode}" mode, which does not count toward quorum`;
        else countsTowardQuorum = true;
      } else if (source === 'chainlink' && !feed) {
        reason = `no CHAINLINK_VALUATION_FEEDS entry for ${upper}`;
      } else if (source === 'chainlink' && feed?.mode === 'off') {
        reason = 'feed mode is off';
      } else if (source === 'uniswap-v3' && upper !== 'CUSD') {
        reason = 'only built for CUSD';
      } else {
        reason = this.noteFor(upper, source) ?? 'returned nothing and recorded no reason';
      }
      return { source, priceUsd: q?.priceUsd ?? null, ageMs: q ? now - q.asOf : null, countsTowardQuorum, reason: countsTowardQuorum ? undefined : reason };
    });
    const counted = rows.filter((r) => r.countsTowardQuorum);
    const med = counted.length ? median(counted.map((r) => r.priceUsd as number)) : null;
    let inBand = med === null ? [] : counted.filter((r) => relDeviation(r.priceUsd as number, med) <= allow.maxDeviationPct);
    if (counted.length === 2 && relDeviation(counted[0].priceUsd as number, counted[1].priceUsd as number) > allow.maxDeviationPct) {
      inBand = [];
    }
    const consensusPrice = inBand.length
      ? median(inBand.map((row) => row.priceUsd as number))
      : null;
    const chainlinkAnchorAgrees = Boolean(
      feed?.mode === 'anchor' &&
      chainlinkQuote &&
      consensusPrice !== null &&
      relDeviation(chainlinkQuote.priceUsd, consensusPrice) <= (feed.anchorMaxDeviationPct ?? 0)
    );
    const hasTrustedSource =
      inBand.some((row) => row.source === 'ccxt') ||
      Boolean(
        feed?.mode === 'quorum' &&
        inBand.some((row) => row.source === 'chainlink') &&
        chainlinkQuote &&
        consensusPrice !== null &&
        relDeviation(chainlinkQuote.priceUsd, consensusPrice) <= allow.maxDeviationPct
      ) ||
      chainlinkAnchorAgrees;
    return {
      symbol: upper,
      allowlisted: true as const,
      requiredSources: minSources,
      maxDeviationPct: allow.maxDeviationPct,
      sources: rows,
      cexExcludedByDesign: CEX_INCOMPATIBLE_STABLES.has(upper),
      outliersRemoved: counted.length - inBand.length,
      sourcesInAgreement: inBand.length,
      hasTrustedSource,
      wouldPass: inBand.length >= minSources && hasTrustedSource,
      compositeAuthority: compositeResult
        ? compositeResult.available
          ? {
              authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
              available: true as const,
              priceUsd: compositeResult.valuation.priceUsd,
              observedAt: new Date(compositeResult.valuation.asOf).toISOString(),
              countedAsOneAuthority: true as const,
            }
          : {
              authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
              available: false as const,
              reasons: compositeResult.reasons,
              countedAsOneAuthority: false as const,
            }
        : { authorityId: CUSD_COMPOSITE_AUTHORITY_ID, enabled: false as const },
      circuitOpenUntil: (this.frozenUntil.get(upper) ?? 0) > now ? new Date(this.frozenUntil.get(upper)!).toISOString() : null,
      chainlinkConfigInvalid: this.chainlinkGlobalConfigInvalid || this.chainlinkInvalidSymbols.has(upper),
    };
  }

  private async fetchValuationPrice(
    upper: string,
    allow: ValuationAssetConfig,
    options: ValuationOptions,
    allowlistVersion: number
  ): Promise<ValuationPrice | null> {
    // Circuit still open?
    const frozenUntil = this.frozenUntil.get(upper) ?? 0;
    if (Date.now() < frozenUntil) {
      logger.error('[PriceOracle:Valuation] Circuit open — fail closed', {
        symbol: upper,
        remainingMs: frozenUntil - Date.now(),
        retryAt: new Date(frozenUntil).toISOString(),
      });
      return null;
    }

    const minSources = Math.max(cfg.valuationMinSources, options.minSources ?? 0);
    const maxDev = Math.min(allow.maxDeviationPct, options.maxDeviationPct ?? allow.maxDeviationPct);

    if (upper === 'CUSD' && this.cusdCompositeActivationPolicy.enabled) {
      await this.chainlinkReady;
      const feed = this.chainlinkFeeds.get('USDT');
      const blockers = getCUsdCompositeActivationBlockers(
        this.cusdCompositeActivationPolicy,
        feed,
      );
      if (
        allow.chain?.toLowerCase() !== 'celo' ||
        allow.contractAddress?.toLowerCase() !== CUSD_COMPOSITE_IDENTITY.assetAddress.toLowerCase()
      ) {
        blockers.push('CUSD allowlist asset identity does not match the approved USDm contract');
      }
      if (this.chainlinkGlobalConfigInvalid || this.chainlinkInvalidSymbols.has('USDT')) {
        blockers.push('Chainlink feed configuration is invalid');
      }
      if (this.chainlinkDisabled.has('USDT')) {
        blockers.push('USDT/USD feed failed startup validation');
      }
      if (blockers.length) {
        this.note(upper, 'cusd-composite', blockers.join('; '));
        logger.warn('[PriceOracle:Valuation] cUSD composite activation is blocked', {
          symbol: upper,
          blockers,
        });
        return null;
      }
      if (options.minSources !== undefined && options.minSources > 1) {
        this.note(upper, 'cusd-composite', 'caller requires more than the one approved composite authority');
        return null;
      }

      const result = await readCeloCusdCompositeValuation({
        provider: defaultChainlinkProvider(42220),
        chainlinkReader: this.chainlinkReader,
        chainlinkFeed: feed,
        policy: this.cusdCompositeActivationPolicy,
        maxAgeMs: Math.min(60_000, cfg.valuationMaxAgeMs * 4),
      });
      if (!result.available) {
        this.note(upper, 'cusd-composite', result.reasons.join('; '));
        logger.warn('[PriceOracle:Valuation] cUSD composite unavailable', {
          symbol: upper,
          reasons: result.reasons,
        });
        return null;
      }

      const { valuation } = result;
      const ageMs = Date.now() - valuation.asOf;
      if (ageMs < 0 || ageMs > Math.min(60_000, cfg.valuationMaxAgeMs * 4)) {
        this.note(upper, 'cusd-composite', `composite evidence expired before delivery (${ageMs}ms)`);
        return null;
      }
      let haircutPriceUsdExact: string;
      try {
        haircutPriceUsdExact = options.applyHaircut === false
          ? valuation.priceUsdExact
          : applyPercentDiscount(valuation.priceUsdExact, allow.haircutPct);
      } catch (error) {
        this.note(
          upper,
          'cusd-composite',
          `exact haircut calculation failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      }
      const haircutPriceUsd = decimalStringToFiniteNumber(haircutPriceUsdExact);
      if (haircutPriceUsd === null || haircutPriceUsd <= 0) {
        this.note(upper, 'cusd-composite', 'exact haircut price is not a finite positive number');
        return null;
      }

      const last = this.lastGoodValuation.get(upper);
      const anchor = this.valuationAnchor.get(upper);
      const lastJump = last ? relDeviation(valuation.priceUsd, last.priceUsd) : 0;
      const anchorJump = anchor ? relDeviation(valuation.priceUsd, anchor.priceUsd) : 0;
      if (lastJump > cfg.circuitMaxJumpPct || anchorJump > cfg.circuitMaxJumpPct) {
        this.frozenUntil.set(upper, Date.now() + cfg.circuitWindowMs);
        logger.error('[PriceOracle:Valuation] cUSD composite circuit breaker tripped', {
          symbol: upper,
          previous: last?.priceUsd,
          anchor: anchor?.priceUsd,
          next: valuation.priceUsd,
          jumpPct: Math.max(lastJump, anchorJump),
        });
        return null;
      }

      const valuationAt = Date.now();
      this.lastGoodValuation.set(upper, { priceUsd: valuation.priceUsd, at: valuationAt });
      if (!anchor) {
        this.valuationAnchor.set(upper, { priceUsd: valuation.priceUsd, at: valuationAt });
      } else {
        const elapsedMs = Math.max(0, valuationAt - anchor.at);
        const alpha = 1 - 0.5 ** (elapsedMs / CIRCUIT_ANCHOR_HALF_LIFE_MS);
        this.valuationAnchor.set(upper, {
          priceUsd: anchor.priceUsd + (valuation.priceUsd - anchor.priceUsd) * alpha,
          at: valuationAt,
        });
      }

      const compositeQuote: SourceQuote = {
        source: 'cusd-composite',
        priceUsd: valuation.priceUsd,
        asOf: valuation.asOf,
        raw: valuation.evidence,
      };
      return {
        symbol: upper,
        priceUsd: valuation.priceUsd,
        priceUsdExact: valuation.priceUsdExact,
        authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
        confidence: 'low',
        sourcesUsed: [compositeQuote],
        sourcesRejected: [],
        asOf: new Date(valuation.asOf),
        haircutPriceUsd,
        haircutPriceUsdExact,
      };
    }

    await this.chainlinkReady;
    if (this.chainlinkGlobalConfigInvalid || this.chainlinkInvalidSymbols.has(upper)) {
      logger.error('[PriceOracle:Valuation] Invalid Chainlink feed configuration — fail closed', {
        symbol: upper,
      });
      return null;
    }

    const feed = this.chainlinkFeeds.get(upper);
    const [quotes, chainlinkQuote] = await Promise.all([
      this.collectValuationQuotes(upper, allow),
      feed && feed.mode !== 'off'
        ? this.quoteChainlink(feed)
        : Promise.resolve(null),
    ]);
    if (feed?.mode === 'quorum' && chainlinkQuote) quotes.push(chainlinkQuote);
    const accepted: SourceQuote[] = [];
    const rejected: Array<SourceQuote & { reason: string }> = [];

    const now = Date.now();
    const maxQuoteAgeMs = cfg.valuationMaxAgeMs * 4;
    for (const quote of quotes) {
      const ageMs = now - quote.asOf;
      if (!Number.isFinite(quote.priceUsd) || quote.priceUsd <= 0) {
        rejected.push({ ...quote, reason: 'non-positive or invalid price' });
      } else if (!Number.isFinite(quote.asOf) || ageMs < 0 || ageMs > maxQuoteAgeMs) {
        rejected.push({ ...quote, reason: `stale or future-dated quote (${ageMs}ms)` });
      } else {
        accepted.push(quote);
      }
    }

    // A provider family contributes at most one quote to quorum.
    const bySource = new Map<PriceSource, SourceQuote>();
    for (const quote of accepted) {
      if (!bySource.has(quote.source)) bySource.set(quote.source, quote);
    }
    accepted.length = 0;
    const dependencyOwner = new Map<string, PriceSource>();
    const sourcePriority: Record<PriceSource, number> = {
      'uniswap-v3': 0,
      chainlink: 1,
      ccxt: 2,
      coingecko: 3,
      dexscreener: 4,
      gateway: 5,
      'cusd-composite': 6,
    };
    const independentQuotes = [...bySource.values()].sort(
      (left, right) => sourcePriority[left.source] - sourcePriority[right.source]
    );
    for (const quote of independentQuotes) {
      const dependencies = this.getQuotePoolDependencies(quote.raw);
      const overlappingOwner = dependencies
        .map((dependency) => dependencyOwner.get(dependency))
        .find((owner) => owner !== undefined);
      if (overlappingOwner) {
        rejected.push({
          ...quote,
          reason: `shares underlying pool dependency with ${overlappingOwner}`,
        });
        continue;
      }
      accepted.push(quote);
      for (const dependency of dependencies) dependencyOwner.set(dependency, quote.source);
    }

    // Outlier rejection against the median of independent source families.
    const rawPrices = accepted.map((q) => q.priceUsd);
    if (rawPrices.length === 2) {
      if (relDeviation(rawPrices[0], rawPrices[1]) > maxDev) {
        for (const quote of accepted) {
          rejected.push({ ...quote, reason: `pairwise spread exceeds ${maxDev}%` });
        }
        accepted.length = 0;
      }
    } else if (rawPrices.length > 2) {
      const med = median(rawPrices);
      const kept: SourceQuote[] = [];
      for (const q of accepted) {
        if (relDeviation(q.priceUsd, med) <= maxDev) {
          kept.push(q);
        } else {
          rejected.push({ ...q, reason: `outlier vs median ${med}: ${q.priceUsd}` });
        }
      }
      accepted.length = 0;
      accepted.push(...kept);
    }

    if (accepted.length < minSources) {
      logger.warn('[PriceOracle:Valuation] Quorum failed', {
        symbol: upper,
        accepted: accepted.length,
        required: minSources,
        rejected: rejected.map((r) => ({ source: r.source, reason: r.reason })),
      });
      return null;
    }

    const priceUsd = median(accepted.map((q) => q.priceUsd));
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) return null;

    const chainlinkEvaluation = this.evaluateChainlink(
      upper,
      feed,
      chainlinkQuote,
      priceUsd,
      maxDev
    );
    if (chainlinkEvaluation.reject) return null;

    const hasTrustedSource =
      accepted.some((quote) => quote.source === 'ccxt' || quote.source === 'chainlink') ||
      (feed?.mode === 'anchor' && chainlinkEvaluation.status?.status === 'agreed');
    if (!hasTrustedSource) {
      logger.warn('[PriceOracle:Valuation] No trusted valuation source — fail closed', {
        symbol: upper,
        sources: accepted.map((quote) => quote.source),
      });
      return null;
    }

    // Check both the latest accepted price and the slower-moving anchor.
    const last = this.lastGoodValuation.get(upper);
    const anchor = this.valuationAnchor.get(upper);
    const lastJump = last ? relDeviation(priceUsd, last.priceUsd) : 0;
    const anchorJump = anchor ? relDeviation(priceUsd, anchor.priceUsd) : 0;
    if (lastJump > cfg.circuitMaxJumpPct || anchorJump > cfg.circuitMaxJumpPct) {
      this.frozenUntil.set(upper, Date.now() + cfg.circuitWindowMs);
      logger.error('[PriceOracle:Valuation] Circuit breaker tripped', {
        symbol: upper,
        previous: last?.priceUsd,
        anchor: anchor?.priceUsd,
        next: priceUsd,
        jumpPct: Math.max(lastJump, anchorJump),
      });
      return null;
    }

    const valuationAt = Date.now();
    this.lastGoodValuation.set(upper, { priceUsd, at: valuationAt });
    if (!anchor) {
      this.valuationAnchor.set(upper, { priceUsd, at: valuationAt });
    } else {
      const elapsedMs = Math.max(0, valuationAt - anchor.at);
      const alpha = 1 - 0.5 ** (elapsedMs / CIRCUIT_ANCHOR_HALF_LIFE_MS);
      this.valuationAnchor.set(upper, {
        priceUsd: anchor.priceUsd + (priceUsd - anchor.priceUsd) * alpha,
        at: valuationAt,
      });
    }

    const confidence = this.scoreConfidence(accepted, allow.assetClass);

    const result: ValuationPrice = {
      symbol: upper,
      priceUsd,
      confidence,
      sourcesUsed: accepted,
      sourcesRejected: rejected,
      asOf: new Date(Math.min(...accepted.map((quote) => quote.asOf))),
      haircutPriceUsd: this.applyHaircut(priceUsd, allow, options),
      ...(chainlinkEvaluation.status ? { chainlink: chainlinkEvaluation.status } : {}),
    };
    const cacheKey = `${upper}:${minSources}:${maxDev}:${options.applyHaircut !== false ? 'haircut' : 'raw'}:${allowlistVersion}`;
    if (this.allowlistVersion === allowlistVersion) {
      this.valuationCache.set(cacheKey, result, Math.min(cfg.cacheTtlMs, cfg.valuationMaxAgeMs));
    }

    logger.info('[PriceOracle:Valuation] OK', {
      symbol: upper,
      priceUsd,
      confidence,
      sources: accepted.map((s) => s.source),
      asOf: result.asOf.toISOString(),
    });

    return result;
  }

  private getQuotePoolDependencies(raw: unknown): string[] {
    const dependencies = new Set<string>();
    const visit = (value: unknown, depth: number): void => {
      if (!value || typeof value !== 'object' || depth > 5) return;
      if (Array.isArray(value)) {
        value.slice(0, 50).forEach((item) => visit(item, depth + 1));
        return;
      }
      const record = value as Record<string, unknown>;
      for (const [key, nested] of Object.entries(record)) {
        if (
          ['poolAddress', 'pairAddress', 'address'].includes(key) &&
          typeof nested === 'string' &&
          /^0x[0-9a-f]{40}$/i.test(nested)
        ) {
          dependencies.add(nested.toLowerCase());
        }
        visit(nested, depth + 1);
      }
    };
    visit(raw, 0);
    return [...dependencies];
  }

  getValuationCircuitStatus(symbol: string): { frozen: boolean; retryAt: number | null; remainingMs: number } {
    const upper = symbol.toUpperCase();
    const retryAt = this.frozenUntil.get(upper) ?? null;
    const remainingMs = retryAt ? Math.max(0, retryAt - Date.now()) : 0;
    return { frozen: remainingMs > 0, retryAt: remainingMs > 0 ? retryAt : null, remainingMs };
  }

  async getValuationPrices(
    symbols: string[],
    options: ValuationOptions = {}
  ): Promise<Map<string, ValuationPrice>> {
    const out = new Map<string, ValuationPrice>();
    await this.prefetchCoinGeckoValuations(symbols, options);
    await Promise.all(
      symbols.map(async (s) => {
        const v = await this.getValuationPrice(s, options);
        if (v) out.set(s.toUpperCase(), v);
      })
    );
    return out;
  }

  private async prefetchCoinGeckoValuations(
    symbols: string[],
    options: ValuationOptions
  ): Promise<void> {
    await this.allowlistReady;
    const minSources = options.minSources ?? cfg.valuationMinSources;
    const haircutKey = options.applyHaircut !== false ? 'haircut' : 'raw';
    const maxDeviationPct = options.maxDeviationPct;
    const toFetch = Array.from(new Set(symbols.map((symbol) => symbol.toUpperCase())))
      .filter((symbol) => {
        const allow = this.valuationAllowlist.get(symbol);
        if (!allow?.coingeckoId || !this.symbolToGeckoId.has(symbol)) return false;
        if (this.coinGeckoValuationCache.has(symbol)) return false;
        if (this.coinGeckoValuationUnavailable.has(symbol)) return false;
        const cacheKey = `${symbol}:${minSources}:${maxDeviationPct ?? allow.maxDeviationPct}:${haircutKey}:${this.allowlistVersion}`;
        if (this.valuationCache.has(cacheKey) || this.pendingValuationRequests.has(cacheKey)) return false;
        return !this.hasActiveFailureCooldown(symbol, 'coingecko');
      });

    if (!toFetch.length) return;

    const batchSize = 40;
    for (let index = 0; index < toFetch.length; index += batchSize) {
      await this.getPricesFromCoinGecko(toFetch.slice(index, index + batchSize));
    }
  }

  /** Symbols permitted for settlement / TVL */
  async getValuationAllowlist(): Promise<string[]> {
    await this.allowlistReady;
    return Array.from(this.valuationAllowlist.keys()).sort();
  }

  async isValuationAllowlisted(symbol: string): Promise<boolean> {
    await this.allowlistReady;
    return this.valuationAllowlist.has(symbol.toUpperCase());
  }

  reloadValuationAllowlist(): Promise<number> {
    const reload = this.loadValuationAllowlist();
    this.allowlistReady = reload;
    return reload;
  }

  private async loadValuationAllowlist(): Promise<number> {
    const rows = await db
      .select()
      .from(valuationAssets)
      .where(eq(valuationAssets.isActive, true));
    const next = new Map<string, ValuationAssetConfig>();

    for (const row of rows) {
      const symbol = row.symbol.trim().toUpperCase();
      const assetClass = row.assetClass as ValuationAssetClass;
      const maxDeviationPct = Number(row.maxDeviationPct);
      const haircutPct = Number(row.haircutPct);

      if (
        !symbol ||
        !['stable', 'major', 'mid', 'alt'].includes(assetClass) ||
        !Number.isFinite(maxDeviationPct) ||
        maxDeviationPct <= 0 ||
        maxDeviationPct > 25 ||
        !Number.isFinite(haircutPct) ||
        haircutPct < 0 ||
        haircutPct > 50
      ) {
        logger.error('[PriceOracle] Ignoring invalid valuation asset configuration', {
          symbol: row.symbol,
        });
        continue;
      }

      next.set(symbol, {
        coingeckoId: row.coingeckoId ?? undefined,
        assetClass,
        maxDeviationPct,
        haircutPct,
        chain: row.chain ?? undefined,
        contractAddress: row.contractAddress ?? undefined,
      });
      if (row.coingeckoId) this.symbolToGeckoId.set(symbol, row.coingeckoId);
    }

    this.valuationAllowlist = next;
    this.allowlistVersion += 1;
    this.valuationCache.clear();
    this.coinGeckoValuationCache.clear();
    this.coinGeckoValuationUnavailable.clear();
    logger.info('[PriceOracle] Valuation allowlist reloaded', { count: next.size });
    return next.size;
  }

  private applyHaircut(
    price: number,
    allow: ValuationAssetConfig,
    options: ValuationOptions
  ): number {
    if (options.applyHaircut === false) return price;
    return price * (1 - allow.haircutPct / 100);
  }

  private scoreConfidence(
    sources: SourceQuote[],
    assetClass: string
  ): ValuationConfidence {
    if (sources.length >= 3) return 'high';
    if (sources.length === 2) {
      return assetClass === 'stable' || assetClass === 'major' ? 'high' : 'medium';
    }
    if (sources.length === 1) return 'low';
    return 'none';
  }

  private async collectValuationQuotes(
    symbol: string,
    allow: ValuationAssetConfig
  ): Promise<SourceQuote[]> {
    const quotes: SourceQuote[] = [];

    const tasks: Array<Promise<void>> = [
      this.quoteCex(symbol).then((q) => {
        if (q) quotes.push(q);
      }),
      this.quoteCoinGeckoValuation(symbol, allow.coingeckoId).then((q) => {
        if (q) quotes.push(q);
      }),
      this.quoteDexScreenerValuation(allow, symbol).then((q) => {
        if (q) quotes.push(q);
      }),
      symbol.toUpperCase() === 'CUSD'
        ? this.quoteCusdUniswapValuation().then((q) => {
            if (q) quotes.push(q);
          })
        : Promise.resolve(),
    ];

    await Promise.allSettled(tasks);
    return quotes;
  }

  private async initChainlinkFeeds(): Promise<void> {
    const rawConfig = process.env.CHAINLINK_VALUATION_FEEDS;
    const { feeds, errors, invalidSymbols } = parseChainlinkFeedConfig(rawConfig);
    this.chainlinkInvalidSymbols = invalidSymbols;

    if (rawConfig?.trim() && errors.length > 0 && invalidSymbols.size === 0) {
      this.chainlinkGlobalConfigInvalid = true;
    }
    for (const error of errors) {
      logger.error('[PriceOracle:Chainlink] Invalid feed configuration — skipped', { error });
    }

    const validations = await Promise.allSettled(
      [...feeds.values()]
        .filter((feed) => feed.mode !== 'off')
        .map(async (feed) => {
          try {
            const result = await this.chainlinkReader.validate(feed);
            logger.info('[PriceOracle:Chainlink] Feed validated', {
              symbol: feed.symbol,
              chainId: feed.chainId,
              address: feed.address,
              description: result.description,
              decimals: result.decimals,
              mode: feed.mode,
            });
          } catch (error) {
            this.chainlinkDisabled.add(feed.symbol);
            logger.error('[PriceOracle:Chainlink] Feed validation failed — disabled', {
              symbol: feed.symbol,
              mode: feed.mode,
              onMissing: feed.onMissing,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        })
    );
    for (const result of validations) {
      if (result.status === 'rejected') {
        logger.error('[PriceOracle:Chainlink] Unexpected feed validation failure', {
          error: result.reason instanceof Error ? result.reason.message : String(result.reason),
        });
      }
    }
    this.chainlinkFeeds = feeds;
  }

  private async quoteChainlink(feed: ChainlinkFeedConfig): Promise<SourceQuote | null> {
    if (this.chainlinkDisabled.has(feed.symbol)) {
      this.note(feed.symbol, 'chainlink', 'feed failed startup validation and is disabled');
      return null;
    }
    try {
      const observation = await this.chainlinkReader.read(feed);
      return {
        source: 'chainlink',
        priceUsd: observation.priceUsd,
        asOf: observation.observedAtMs,
        raw: observation,
      };
    } catch (error) {
      this.note(feed.symbol, 'chainlink', `read failed: ${error instanceof Error ? error.message : String(error)}`);
      logger.warn('[PriceOracle:Valuation] Chainlink read failed', {
        symbol: feed.symbol,
        mode: feed.mode,
        chainId: feed.chainId,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private evaluateChainlink(
    symbol: string,
    feed: ChainlinkFeedConfig | undefined,
    quote: SourceQuote | null,
    marketPriceUsd: number,
    maxDeviationPct: number
  ): { reject: boolean; status?: ChainlinkValuationStatus } {
    if (!feed || feed.mode === 'off') return { reject: false };
    const base = { mode: feed.mode, kind: feed.kind };

    if (!quote) {
      if (feed.mode === 'anchor' && feed.onMissing === 'fail') {
        logger.error('[PriceOracle:Valuation] Chainlink anchor unavailable — fail closed', {
          symbol,
        });
        return { reject: true };
      }
      return {
        reject: false,
        status: { ...base, status: 'unavailable' },
      };
    }

    const observation = quote.raw as ChainlinkObservation;
    const deviationPct = relDeviation(quote.priceUsd, marketPriceUsd);
    const detail = {
      priceUsd: quote.priceUsd,
      deviationPct,
      feedUpdatedAt: new Date(observation.updatedAtMs).toISOString(),
    };

    if (feed.mode === 'shadow') {
      logger.info('[PriceOracle:Valuation:ChainlinkShadow]', {
        symbol,
        kind: feed.kind,
        marketPriceUsd,
        chainlinkAgeSeconds: observation.ageSeconds,
        heartbeatSeconds: observation.heartbeatSeconds,
        chainId: observation.chainId,
        roundId: observation.roundId,
        ...detail,
      });
      return {
        reject: false,
        status: { ...base, status: 'shadow', ...detail },
      };
    }

    if (feed.mode === 'quorum') {
      if (deviationPct > maxDeviationPct) {
        logger.error('[PriceOracle:Valuation] Chainlink quorum deviation — fail closed', {
          symbol,
          marketPriceUsd,
          limitPct: maxDeviationPct,
          ...detail,
        });
        return { reject: true };
      }
      return {
        reject: false,
        status: { ...base, status: 'quorum', ...detail },
      };
    }

    if (deviationPct > (feed.anchorMaxDeviationPct ?? 0)) {
      logger.error('[PriceOracle:Valuation] Chainlink anchor deviation — fail closed', {
        symbol,
        marketPriceUsd,
        limitPct: feed.anchorMaxDeviationPct,
        ...detail,
      });
      return { reject: true };
    }
    return {
      reject: false,
      status: { ...base, status: 'agreed', ...detail },
    };
  }

  /** CEX: median mid across exchanges, stale/crossed rejected */
  private async quoteCex(symbol: string): Promise<SourceQuote | null> {
    const pairSymbols = symbol.toUpperCase().split(/[/:_-]/);
    if (pairSymbols.some((part) => CEX_INCOMPATIBLE_STABLES.has(part))) return null;

    try {
      const exchanges = ['binance', 'coinbase', 'kraken', 'bybit', 'kucoin', 'okx'];
      // Only direct USD markets qualify; stable-quoted markets would assume a peg
      // and can conceal stablecoin depegs.
      const pair = `${symbol}/USD`;
      const exchangeQuotes = await Promise.all(
        exchanges.map(async (exchange) => {
          try {
            const t = await ccxtService.getTickerFromExchange(exchange, pair);
            if (!t) return null;
            if (
              !Number.isFinite(t.timestamp) ||
              t.timestamp <= 0 ||
              t.timestamp > Date.now() + 1_000 ||
              Date.now() - t.timestamp > cfg.valuationCexMaxQuoteAgeMs
            ) return null;
            if (!(t.bid > 0 && t.ask > 0) || t.ask < t.bid) return null;
            const mid = (t.bid + t.ask) / 2;
            return mid > 0 ? { mid, timestamp: t.timestamp } : null;
          } catch {
            return null;
          }
        })
      );
      const validQuotes = exchangeQuotes.filter(
        (quote): quote is NonNullable<typeof quote> => quote !== null
      );

      if (validQuotes.length < cfg.valuationCexMinExchanges) return null;

      return {
        source: 'ccxt',
        priceUsd: median(validQuotes.map((quote) => quote.mid)),
        exchangeCount: validQuotes.length,
        asOf: Math.min(...validQuotes.map((quote) => quote.timestamp)),
      };
    } catch (err) {
      logger.debug('[PriceOracle:Valuation] CEX quote failed', {
        symbol,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  /** DEX quote for chain-specific assets; only liquid pools qualify. */
  private async quoteDexScreenerValuation(
    allow: ValuationAssetConfig,
    symbol = ''
  ): Promise<SourceQuote | null> {
    if (!allow.chain || !allow.contractAddress) {
      this.note(symbol, 'dexscreener', 'asset has no chain or contract address in valuation_assets');
      return null;
    }
    if (!Number.isFinite(cfg.valuationDexMinLiquidityUsd) || cfg.valuationDexMinLiquidityUsd < 0) {
      logger.error('[PriceOracle:Valuation] Invalid DEX liquidity floor', {
        floor: cfg.valuationDexMinLiquidityUsd,
      });
      this.note(symbol, 'dexscreener', 'invalid VALUATION_DEX_MIN_LIQUIDITY_USD');
      return null;
    }

    try {
      const tokenAddress = allow.contractAddress.toLowerCase();
      const pairs = await dexscreenerClient.getTokenPairsOnChain(
        allow.chain.toLowerCase(),
        allow.contractAddress
      );
      const tally = { pairs: pairs.length, wrongChain: 0, belowLiquidity: 0, quoteSideOnly: 0, badPrice: 0 };
      // On Celo, a pool where the asset is the QUOTE token against USDC or USDT can be read
      // backwards (USD price of the base / its price in the asset). Off by default: it widens
      // what counts as evidence, so turn it on only after the diagnostic shows it is needed.
      const acceptQuoteSide = process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE === 'true' && allow.chain.toLowerCase() === 'celo';
      const prices = pairs
        .filter((pair) => {
          const ok = pair.chainId.toLowerCase() === allow.chain!.toLowerCase();
          if (!ok) tally.wrongChain++;
          return ok;
        })
        .map((pair) => {
          const liquidityUsd = Number(pair.liquidity?.usd);
          if (!Number.isFinite(liquidityUsd) || liquidityUsd < cfg.valuationDexMinLiquidityUsd) {
            tally.belowLiquidity++;
            return null;
          }

          let priceUsd: number;
          if (pair.baseToken.address.toLowerCase() === tokenAddress) {
            priceUsd = Number(pair.priceUsd);
          } else if (pair.quoteToken?.address?.toLowerCase() === tokenAddress) {
            if (!acceptQuoteSide || !CELO_USD_STABLE_REFERENCES.has(pair.baseToken.address.toLowerCase())) {
              tally.quoteSideOnly++;
              return null;
            }
            priceUsd = Number(pair.priceUsd) / Number(pair.priceNative);
          } else {
            tally.quoteSideOnly++;
            return null;
          }

          if (!(Number.isFinite(priceUsd) && priceUsd > 0)) {
            tally.badPrice++;
            return null;
          }
          return { priceUsd, liquidityUsd, pairAddress: pair.pairAddress, dexId: pair.dexId };
        })
        .filter((pair): pair is NonNullable<typeof pair> => pair !== null)
        .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
        .slice(0, 5);

      if (prices.length === 0) {
        this.note(
          symbol,
          'dexscreener',
          `no usable pair of ${tally.pairs} returned: ${tally.belowLiquidity} below the $${cfg.valuationDexMinLiquidityUsd} liquidity floor, ` +
            `${tally.quoteSideOnly} where the asset is only the quote token${acceptQuoteSide ? ' (or not against USDC/USDT)' : ''}, ${tally.wrongChain} on another chain, ${tally.badPrice} with no price`
        );
        return null;
      }

      return {
        source: 'dexscreener',
        priceUsd: median(prices.map((pair) => pair.priceUsd)),
        liquidityUsd: prices.reduce((total, pair) => total + pair.liquidityUsd, 0),
        asOf: Date.now(),
        raw: prices,
      };
    } catch (error) {
      this.note(symbol, 'dexscreener', `request failed: ${error instanceof Error ? error.message : String(error)}`);
      logger.debug('[PriceOracle:Valuation] DEX quote failed', {
        chain: allow.chain,
        contractAddress: allow.contractAddress,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async quoteCusdUniswapValuation(): Promise<SourceQuote | null> {
    const minLiquidityUsd = parseCusdPoolMinimumLiquidityUsd();
    if (minLiquidityUsd === null) {
      logger.error('[PriceOracle:Valuation] Invalid CUSD pool liquidity floor', {
        floor: process.env.CUSD_POOL_MIN_LIQUIDITY_USD,
      });
      return null;
    }

    try {
      const celoFeedConfig = this.chainlinkFeeds.get('CELO');
      const usdcFeedConfig = this.chainlinkFeeds.get('USDC');
      const [celoFeed, usdcFeed] = await Promise.all([
        celoFeedConfig ? this.quoteChainlink(celoFeedConfig) : Promise.resolve(null),
        usdcFeedConfig ? this.quoteChainlink(usdcFeedConfig) : Promise.resolve(null),
      ]);
      const referencePrices = {
        CELO: celoFeed?.priceUsd,
        USDC: usdcFeed?.priceUsd,
      };

      const result = await readCeloCusdUniswapPools(
        defaultChainlinkProvider(42220),
        referencePrices,
      );
      const summary = summarizeCusdUniswapPools(result.pools, minLiquidityUsd);

      if (!summary) {
        this.note('CUSD', 'uniswap-v3', `no qualifying pool (floor $${minLiquidityUsd}); rejected: ${result.rejectedPools.map((r) => r.reason).join('; ') || 'none read'}${referencePrices.CELO && referencePrices.USDC ? '' : '; Chainlink USD reference unavailable for ' + [!referencePrices.CELO && 'CELO', !referencePrices.USDC && 'USDC'].filter(Boolean).join(', ')}`);
        logger.warn('[PriceOracle:Valuation] CUSD Uniswap quorum unavailable', {
          minLiquidityUsd,
          qualifyingPools: 0,
          rejectedPools: result.rejectedPools,
        });
        return null;
      }

      logger.debug('[PriceOracle:Valuation] CUSD Uniswap source quote', {
        minLiquidityUsd,
        pools: summary.pools.map((pool) => ({
          poolAddress: pool.poolAddress,
          fee: pool.fee,
          liquidityUsd: pool.liquidityUsd,
          spotTwapDivergencePct: pool.spotTwapDivergencePct,
        })),
      });

      return {
        source: 'uniswap-v3',
        priceUsd: summary.priceUsd,
        liquidityUsd: summary.liquidityUsd,
        asOf: summary.asOf,
        raw: {
          pools: summary.pools,
          rejectedPools: result.rejectedPools,
        },
      };
    } catch (error) {
      this.note('CUSD', 'uniswap-v3', `read failed: ${error instanceof Error ? error.message : String(error)}`);
      logger.debug('[PriceOracle:Valuation] CUSD Uniswap quote failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  private async quoteCoinGeckoValuation(
    symbol: string,
    fixedId?: string
  ): Promise<SourceQuote | null> {
    const id = fixedId || this.symbolToGeckoId.get(symbol);
    if (!id) {
      this.note(symbol, 'coingecko', 'asset has no coingecko id in valuation_assets');
      return null;
    }

    const cached = this.coinGeckoValuationCache.get(symbol.toUpperCase());
    if (cached) return cached;
    if (this.coinGeckoValuationUnavailable.has(symbol.toUpperCase())) {
      this.note(symbol, 'coingecko', 'no fresh batch quote is available');
      return null;
    }
    if (this.hasActiveFailureCooldown(symbol, 'coingecko')) {
      this.note(symbol, 'coingecko', 'source failure cooldown is active');
      return null;
    }

    try {
      const res = await this.requestCoinGecko(
        `${COINGECKO_API}/simple/price?ids=${id}&vs_currencies=usd&include_last_updated_at=true`,
        { signal: AbortSignal.timeout(5_000) }
      );
      if (res.status === 429) {
        this.note(symbol, 'coingecko', 'rate limited (429)');
        this.applyBackoff(res.headers.get('Retry-After'));
        this.markFetchFailed(symbol, 'coingecko');
        logger.warn('[PriceOracle:Valuation] CoinGecko rate limited', {
          symbol,
          retryAfter: res.headers.get('Retry-After'),
        });
        return null;
      }
      if (!res.ok) {
        this.note(symbol, 'coingecko', `request failed with HTTP ${res.status}`);
        this.markFetchFailed(symbol, 'coingecko');
        logger.warn('[PriceOracle:Valuation] CoinGecko request failed', {
          symbol,
          status: res.status,
          statusText: res.statusText,
        });
        return null;
      }
      this.incrementRateLimitCounter();

      const data = (await res.json()) as Record<
        string,
        { usd?: number; last_updated_at?: number }
      >;
      const row = data[id];
      if (
        !Number.isFinite(row?.usd) ||
        !row?.usd ||
        row.usd <= 0 ||
        row?.last_updated_at === undefined ||
        !Number.isFinite(row?.last_updated_at)
      ) {
        this.note(symbol, 'coingecko', `no usable price or last_updated_at for id "${id}" (id wrong or renamed?)`);
        this.markFetchFailed(symbol, 'coingecko');
        return null;
      }

      const asOf = row.last_updated_at * 1000;
      if (Date.now() - asOf > cfg.valuationMaxAgeMs * 4 || asOf > Date.now() + 1_000) {
        this.note(symbol, 'coingecko', `quote is ${Math.round((Date.now() - asOf) / 1000)}s old; the limit is ${Math.round((cfg.valuationMaxAgeMs * 4) / 1000)}s`);
        this.markFetchFailed(symbol, 'coingecko');
        return null;
      }

      return {
        source: 'coingecko',
        priceUsd: row.usd,
        asOf: asOf || Date.now(),
      };
    } catch (error) {
      this.note(symbol, 'coingecko', `request threw: ${getErrorMessage(error)}`);
      this.markFetchFailed(symbol, 'coingecko');
      logger.warn('[PriceOracle:Valuation] CoinGecko request threw', {
        symbol,
        error: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      return null;
    }
  }

  // ═══════════════════════════════════════════════════════════
  // DISPLAY API (soft — existing behavior, tightened slightly)
  // ═══════════════════════════════════════════════════════════

  async getPrice(symbol: string): Promise<PriceData | null> {
    const upper = symbol.toUpperCase();

    if (
      this.hasActiveFailureCooldown(upper, 'gateway') &&
      this.hasActiveFailureCooldown(upper, 'coingecko') &&
      this.hasActiveFailureCooldown(upper, 'ccxt') &&
      this.hasActiveFailureCooldown(upper, 'dexscreener')
    ) {
      return this.getFromCache(upper, cfg.longCacheTtlMs);
    }

    const cached = this.getFromCache(upper);
    if (cached) return cached;

    if (this.pendingRequests.has(upper)) {
      return this.pendingRequests.get(upper)!;
    }

    const p = this._fetchPriceDisplay(upper);
    this.pendingRequests.set(upper, p);
    try {
      return await p;
    } finally {
      this.pendingRequests.delete(upper);
    }
  }

  async getPrices(symbols: string[]): Promise<Map<string, PriceData>> {
    const unique = Array.from(new Set(symbols.map((s) => s.toUpperCase())));
    const key = unique.sort().join(',');
    if (this.pendingBatchRequests.has(key)) {
      return this.pendingBatchRequests.get(key)!;
    }
    const promise = this._getBatchPricesDisplay(unique);
    this.pendingBatchRequests.set(key, promise);
    try {
      return await promise;
    } finally {
      this.pendingBatchRequests.delete(key);
    }
  }

  private async _fetchPriceDisplay(symbol: string): Promise<PriceData | null> {
    // Gateway
    if (!this.hasActiveFailureCooldown(symbol, 'gateway')) {
      try {
        const resp = await this.requestPricesFromGateway([symbol], 2_000);
        const row = resp?.payload?.data?.[0];
        if (row && Number.isFinite(row.price) && row.price > 0) {
          const data = this.toPriceData(symbol, row.price, row);
          this.setCache(symbol, data);
          return data;
        }
      } catch {
        this.markFetchFailed(symbol, 'gateway');
      }
    }

    const geckoId = this.symbolToGeckoId.get(symbol);
    if (!geckoId) {
      this.queueForDiscovery(symbol); // display only
    } else if (!this.hasActiveFailureCooldown(symbol, 'coingecko')) {
      const g = await this.fetchCoinGeckoSingle(symbol, geckoId);
      if (g) return g;
    }

    if (!this.hasActiveFailureCooldown(symbol, 'dexscreener')) {
      const d = await this.getPriceFromDexScreener(symbol);
      if (d) {
        this.setCache(symbol, d);
        return d;
      }
    }

    if (!this.hasActiveFailureCooldown(symbol, 'ccxt')) {
      const c = await this.getPriceFromCCXT(symbol);
      if (c) {
        this.setCache(symbol, c);
        return c;
      }
    }

    return this.getFromCache(symbol, cfg.longCacheTtlMs);
  }

  private async _getBatchPricesDisplay(
    symbols: string[]
  ): Promise<Map<string, PriceData>> {
    const prices = new Map<string, PriceData>();
    const missing: string[] = [];

    for (const s of symbols) {
      const c = this.getFromCache(s);
      if (c) prices.set(s, c);
      else missing.push(s);
    }
    if (!missing.length) return prices;

    for (const s of missing) {
      if (!this.symbolToGeckoId.has(s)) this.queueForDiscovery(s);
    }

    const gw = missing.filter((s) => !this.hasActiveFailureCooldown(s, 'gateway'));
    if (gw.length) {
      const map = await this.getPricesFromGateway(gw);
      for (const [k, v] of map) prices.set(k, v);
    }

    let left = missing.filter((s) => !prices.has(s) && this.symbolToGeckoId.has(s));
    const cg = left.filter((s) => !this.hasActiveFailureCooldown(s, 'coingecko'));
    if (cg.length) {
      const map = await this.getPricesFromCoinGecko(cg);
      for (const [k, v] of map) prices.set(k, v);
    }

    left = missing.filter((s) => !prices.has(s));
    for (const s of left) {
      if (!this.hasActiveFailureCooldown(s, 'dexscreener')) {
        const d = await this.getPriceFromDexScreener(s);
        if (d) {
          prices.set(s, d);
          this.setCache(s, d);
        }
      }
    }

    left = missing.filter((s) => !prices.has(s));
    for (const s of left) {
      if (!this.hasActiveFailureCooldown(s, 'ccxt')) {
        const c = await this.getPriceFromCCXT(s);
        if (c) {
          prices.set(s, c);
          this.setCache(s, c);
        }
      }
    }

    return prices;
  }

  // ═══════════════════════════════════════════════════════════
  // Shared source helpers (display)
  // ═══════════════════════════════════════════════════════════

  private toPriceData(
    symbol: string,
    priceUsd: number,
    extra?: { change24h?: number; marketCap?: number; volume24h?: number }
  ): PriceData {
    return {
      symbol: symbol.toUpperCase(),
      name: this.getCoinName(symbol),
      priceUsd,
      priceChange24h: extra?.change24h ?? 0,
      marketCap: extra?.marketCap ?? 0,
      volume24h: extra?.volume24h ?? 0,
      lastUpdated: new Date(),
    };
  }

  private async fetchCoinGeckoSingle(
    symbol: string,
    coinId: string
  ): Promise<PriceData | null> {
    try {
      const res = await this.requestCoinGecko(
        `${COINGECKO_API}/simple/price?ids=${coinId}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&include_last_updated_at=true`,
        { signal: AbortSignal.timeout(8_000) }
      );
      if (res.status === 429) {
        this.applyBackoff(res.headers.get('Retry-After'));
        this.markFetchFailed(symbol, 'coingecko');
        logger.warn('[PriceOracle] CoinGecko rate limited', {
          symbol,
          retryAfter: res.headers.get('Retry-After'),
        });
        return null;
      }
      if (!res.ok) {
        this.markFetchFailed(symbol, 'coingecko');
        logger.warn('[PriceOracle] CoinGecko request failed', {
          symbol,
          status: res.status,
          statusText: res.statusText,
        });
        return null;
      }
      this.incrementRateLimitCounter();
      const data = (await res.json()) as Record<
        string,
        {
          usd: number;
          usd_24h_change?: number;
          usd_market_cap?: number;
          usd_24h_vol?: number;
          last_updated_at?: number;
        }
      >;
      const row = data[coinId];
      if (!row?.usd) {
        this.markFetchFailed(symbol, 'coingecko');
        return null;
      }
      const priceData: PriceData = {
        symbol,
        name: this.getCoinName(symbol),
        priceUsd: row.usd,
        priceChange24h: row.usd_24h_change ?? 0,
        marketCap: row.usd_market_cap ?? 0,
        volume24h: row.usd_24h_vol ?? 0,
        lastUpdated: new Date((row.last_updated_at ?? Date.now() / 1000) * 1000),
        source: 'coingecko',
      };
      this.setCache(symbol, priceData);
      return priceData;
    } catch (error) {
      this.markFetchFailed(symbol, 'coingecko');
      logger.warn('[PriceOracle] CoinGecko request threw', {
        symbol,
        error: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      return null;
    }
  }

  private async getPricesFromGateway(
    symbols: string[]
  ): Promise<Map<string, PriceData>> {
    const prices = new Map<string, PriceData>();
    try {
      const resp = await this.requestPricesFromGateway(symbols, 2_000);
      for (const row of resp?.payload?.data || []) {
        if (row?.price > 0) {
          const d = this.toPriceData(row.symbol, row.price, row);
          d.source = 'gateway';
          prices.set(d.symbol, d);
          this.setCache(d.symbol, d);
        }
      }
    } catch {
      for (const s of symbols) this.markFetchFailed(s, 'gateway');
    }
    return prices;
  }

  private async getPricesFromCoinGecko(
    symbols: string[]
  ): Promise<Map<string, PriceData>> {
    const idToSym = new Map<string, string>();
    for (const s of symbols) {
      const id = this.symbolToGeckoId.get(s);
      if (id) idToSym.set(id, s);
    }
    if (!idToSym.size) return new Map();

    const ids = Array.from(idToSym.keys()).sort().join(',');
    const cached = this.coinGeckoBatchCache.get(ids);
    if (cached && cached.expiresAt > Date.now()) {
      return new Map(cached.prices);
    }

    const existing = this.coinGeckoBatchInFlight.get(ids);
    if (existing) return new Map(await existing);

    const request = this.fetchCoinGeckoBatch(symbols, idToSym, ids);
    this.coinGeckoBatchInFlight.set(ids, request);
    try {
      return await request;
    } finally {
      this.coinGeckoBatchInFlight.delete(ids);
    }
  }

  private async fetchCoinGeckoBatch(
    symbols: string[],
    idToSym: Map<string, string>,
    ids: string,
  ): Promise<Map<string, PriceData>> {
    const prices = new Map<string, PriceData>();
    try {
      const res = await this.requestCoinGecko(
        `${COINGECKO_API}/simple/price?ids=${ids}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true&include_last_updated_at=true`,
        { signal: AbortSignal.timeout(10_000) }
      );
      if (res.status === 429) {
        this.applyBackoff(res.headers.get('Retry-After'));
        for (const s of symbols) this.markFetchFailed(s, 'coingecko');
        logger.warn('[PriceOracle] CoinGecko batch rate limited', {
          symbols,
          retryAfter: res.headers.get('Retry-After'),
        });
      } else if (res.ok) {
        this.incrementRateLimitCounter();
        const data = (await res.json()) as Record<
          string,
          {
            usd: number;
            usd_24h_change?: number;
            usd_market_cap?: number;
            usd_24h_vol?: number;
            last_updated_at?: number;
          }
        >;
        for (const [id, row] of Object.entries(data)) {
          if (!row?.usd) continue;
          const sym = idToSym.get(id) || id.toUpperCase();
          const asOf = Number.isFinite(row.last_updated_at)
            ? row.last_updated_at! * 1000
            : undefined;
          const d: PriceData = {
            symbol: sym,
            name: this.getCoinName(sym),
            priceUsd: row.usd,
            priceChange24h: row.usd_24h_change ?? 0,
            marketCap: row.usd_market_cap ?? 0,
            volume24h: row.usd_24h_vol ?? 0,
            lastUpdated: new Date(asOf ?? Date.now()),
            source: 'coingecko',
          };
          prices.set(sym, d);
          this.setCache(sym, d);
          if (
            asOf !== undefined &&
            asOf <= Date.now() + 1_000 &&
            Date.now() - asOf <= cfg.valuationMaxAgeMs * 4
          ) {
            const quoteTtl = Math.max(1, cfg.valuationMaxAgeMs * 4 - (Date.now() - asOf));
            this.coinGeckoValuationCache.set(sym, {
              source: 'coingecko',
              priceUsd: row.usd,
              asOf,
            }, quoteTtl);
            this.coinGeckoValuationUnavailable.delete(sym);
          }
        }
        for (const symbol of symbols) {
          if (!this.coinGeckoValuationCache.has(symbol)) {
            this.coinGeckoValuationUnavailable.set(symbol, true, cfg.failureCooldownMs);
          }
        }
      } else {
        for (const s of symbols) this.markFetchFailed(s, 'coingecko');
        logger.warn('[PriceOracle] CoinGecko batch request failed', {
          symbols,
          status: res.status,
          statusText: res.statusText,
        });
      }
    } catch (error) {
      for (const s of symbols) this.markFetchFailed(s, 'coingecko');
      logger.warn('[PriceOracle] CoinGecko batch request threw', {
        symbols,
        error: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    }

    this.coinGeckoBatchCache.set(ids, {
      expiresAt: Date.now() + (prices.size ? 60_000 : cfg.failureCooldownMs),
      prices: new Map(prices),
    });
    return prices;
  }

  private async getPriceFromCCXT(symbol: string): Promise<PriceData | null> {
    try {
      const result = await ccxtService.getBestPrice(symbol, [
        'binance',
        'coinbase',
        'kraken',
      ]);
      if (!result?.best?.last || result.best.last <= 0) return null;
      return {
        symbol,
        name: this.getCoinName(symbol),
        priceUsd: result.best.last,
        priceChange24h: 0,
        marketCap: 0,
        volume24h: result.best.volume || 0,
        lastUpdated: new Date(result.best.timestamp || Date.now()),
        source: 'ccxt',
      };
    } catch {
      this.markFetchFailed(symbol, 'ccxt');
      return null;
    }
  }

  private async getPriceFromDexScreener(symbol: string): Promise<PriceData | null> {
    const meta = this.findTokenMetadata(symbol);
    if (!meta?.address || !meta.chain) {
      this.markFetchFailed(symbol, 'dexscreener');
      return null;
    }
    try {
      const pairs = await dexscreenerClient.getTokenPairsOnChain(
        meta.chain,
        meta.address
      );
      const best = pairs
        .filter((p) => Number(p.priceUsd) > 0)
        .sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0))[0];
      if (!best?.priceUsd) throw new Error('no pair');
      const priceUsd = Number(best.priceUsd);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) throw new Error('bad price');
      return {
        symbol,
        name: this.getCoinName(symbol),
        priceUsd,
        priceChange24h: best.priceChange?.h24 ?? 0,
        marketCap: best.marketCap ?? 0,
        volume24h: best.volume?.h24 ?? 0,
        lastUpdated: new Date(),
        source: 'dexscreener',
      };
    } catch {
      this.markFetchFailed(symbol, 'dexscreener');
      return null;
    }
  }

  private findTokenMetadata(symbol: string): TokenMetadata | null {
    const upper = symbol.toUpperCase();
    const candidates = tokenRegistry
      .getAllTokens()
      .filter((t) => t.symbol?.toUpperCase() === upper);
    if (!candidates.length) return null;
    return candidates.find((t) => t.chain === 'celo') || candidates[0];
  }

  // ═══════════════════════════════════════════════════════════
  // Gateway wiring
  // ═══════════════════════════════════════════════════════════

  private subscribeToGatewayEvents(): void {
    try {
      const gateway = getGatewayService();
      gateway.on('gatewayEvent', this.handleGatewayEvent.bind(this));
    } catch (error) {
      logger.warn('[PriceOracle] Gateway subscribe failed', { error });
    }
  }

  private handleGatewayEvent(event: GatewayEvent): void {
    if (event.type !== 'price_update') return;
    const symbol = String(event.data.symbol || '').toUpperCase();
    const price = Number(event.data.price ?? 0);
    if (!symbol || price <= 0) return;
    const data = this.toPriceData(symbol, price, event.data as any);
    data.source = 'gateway';
    this.setCache(symbol, data);
  }

  private async requestPricesFromGateway(
    symbols: string[],
    timeoutMs = 2000
  ): Promise<{ payload?: { data?: Array<{ symbol: string; price: number; change24h?: number; marketCap?: number; volume24h?: number }> } } | null> {
    const gatewayService = getGatewayAgentService();
    if (!gatewayService.isHealthy()) return null;
    try {
      const p = gatewayService.requestPrices(symbols, undefined, undefined) as Promise<any>;
      return await Promise.race([
        p,
        new Promise<null>((_, rej) =>
          setTimeout(() => rej(new Error('Gateway timeout')), timeoutMs)
        ),
      ]);
    } catch {
      return null;
    }
  }

  // ═══════════════════════════════════════════════════════════
  // Discovery (DISPLAY ONLY — never valuation allowlist)
  // ═══════════════════════════════════════════════════════════

  private queueForDiscovery(symbol: string): void {
    const upper = symbol.toUpperCase();
    if (this.symbolToGeckoId.has(upper)) return;
    if (this.valuationAllowlist.has(upper)) return; // discovery never grants valuation permission
    const retryAt = this.discovery.failedSymbols.get(upper);
    if (retryAt !== undefined) {
      if (retryAt > Date.now()) {
        logger.debug(`[PriceOracle:Discovery] Skipping ${upper}; discovery retry cooldown active`, { retryAt });
        return;
      }
      this.discovery.failedSymbols.delete(upper);
    }
    if (this.discovery.queue.has(upper)) return;
    this.discovery.queue.add(upper);
    if (this.discoveryTimeout) clearTimeout(this.discoveryTimeout);
    this.discoveryTimeout = setTimeout(() => void this.runDiscovery(), 500);
  }

  private async runDiscovery(): Promise<void> {
    if (process.env.COINGECKO_DISCOVERY_ENABLED === 'false') {
      this.discovery.queue.clear();
      return;
    }
    if (this.discovery.isRunning || !this.discovery.queue.size) return;
    this.discovery.isRunning = true;
    const batch = Array.from(this.discovery.queue).slice(0, 20);
    for (const s of batch) this.discovery.queue.delete(s);

    try {
      const found = new Map<string, string>();
      if (!this._coinGeckoListCache || Date.now() - this._coinGeckoListCacheTime > 24 * 60 * 60 * 1000) {
        const res = await this.requestCoinGecko(`${COINGECKO_API}/coins/list?include_platform=false`, {
          signal: AbortSignal.timeout(10_000),
        });
        if (res.status === 429) {
          this.applyBackoff(res.headers.get('Retry-After'));
          this.sourceCooldownUntil.set('coingecko', Date.now() + cfg.failureCooldownMs);
          logger.warn('[PriceOracle:Discovery] CoinGecko rate limited', {
            symbols: batch,
            retryAfter: res.headers.get('Retry-After'),
          });
        } else if (res.ok) {
          this.incrementRateLimitCounter();
          this._coinGeckoListCache = await res.json() as Array<{ id: string; symbol: string; name: string }>;
          this._coinGeckoListCacheTime = Date.now();
        } else {
          logger.warn('[PriceOracle:Discovery] CoinGecko list request failed', {
            status: res.status,
            statusText: res.statusText,
          });
        }
      }

      if (this._coinGeckoListCache) {
        for (const symbol of batch) {
          const match = this._coinGeckoListCache
            .filter((coin) => coin.symbol.toUpperCase() === symbol)
            .sort((a, b) => a.id.localeCompare(b.id))[0];
          if (match) found.set(symbol, match.id);
        }
      }

      for (const [sym, id] of found) {
        this.symbolToGeckoId.set(sym, id);
        this.discovery.discoveredCount++;
        // Discovery only updates display mappings; valuation assets are admin-controlled.
      }

      const failed = batch.filter((s) => !found.has(s));
      for (const s of failed) {
        this.discovery.failedSymbols.set(s, Date.now() + 3_600_000, 3_600_000);
      }
    } catch (error) {
      logger.warn('[PriceOracle:Discovery] CoinGecko discovery failed', {
        symbols: batch,
        error: getErrorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      for (const symbol of batch) {
        this.discovery.failedSymbols.set(symbol, Date.now() + 3_600_000, 3_600_000);
      }
    } finally {
      this.discovery.isRunning = false;
      if (this.discovery.queue.size) {
        setTimeout(() => void this.runDiscovery(), 1_500);
      }
    }
  }

  registerSymbolMapping(symbol: string, coinGeckoId: string): void {
    this.symbolToGeckoId.set(symbol.toUpperCase(), coinGeckoId);
    this.discovery.failedSymbols.delete(symbol.toUpperCase());
  }

  /** Register display/discovery mappings without changing valuation approval. */
  registerSymbolMappings(mappings: Map<string, string>): void {
    for (const [symbol, coinGeckoId] of mappings) {
      this.registerSymbolMapping(symbol, coinGeckoId);
    }
  }

  // ═══════════════════════════════════════════════════════════
  // Cache / rate limit / cooldowns
  // ═══════════════════════════════════════════════════════════

  private getFromCache(symbol: string, maxAge = cfg.cacheTtlMs): PriceData | null {
    const e = this.cache.get(symbol.toUpperCase());
    if (e && Date.now() - e.timestamp < maxAge) return e.data;
    return null;
  }

  private setCache(symbol: string, data: PriceData): void {
    const key = symbol.toUpperCase();
    if (this.cache.size >= cfg.maxCacheSize && !this.cache.has(key)) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, { data, timestamp: Date.now() });
  }

  private markFetchFailed(symbol: string, source: PriceSource): void {
    const key = symbol.toUpperCase();
    const expiresAt = Date.now() + cfg.failureCooldownMs;
    if (source === 'coingecko') {
      this.sourceCooldownUntil.set(source, expiresAt);
    }
    const existing = this.failureCooldowns.get(key) || {};
    existing[source] = Date.now() + cfg.failureCooldownMs;
    this.failureCooldowns.set(key, existing);
  }

  private hasActiveFailureCooldown(symbol: string, source?: PriceSource): boolean {
    const c = this.failureCooldowns.get(symbol.toUpperCase());
    if (!c) return false;
    const now = Date.now();
    if (source) {
      const sourceCooldown = this.sourceCooldownUntil.get(source) ?? 0;
      if (source === 'coingecko' && now < sourceCooldown) return true;
      return !!(c[source] && now < c[source]!);
    }
    return Object.values(c).some((t) => t && now < t);
  }

  private shouldApplyBackoff(): boolean {
    const now = Date.now();
    if (now < this.rateLimitState.nextRetryTime) return true;
    if (now - this.rateLimitState.resetTime >= cfg.rateLimitWindowMs) {
      this.rateLimitState.requestCount = 0;
      this.rateLimitState.resetTime = now;
      return false;
    }
    if (this.rateLimitState.requestCount >= cfg.rateLimitThreshold) {
      this.rateLimitState.nextRetryTime = this.rateLimitState.resetTime + cfg.rateLimitWindowMs;
      return true;
    }
    return false;
  }

  private applyBackoff(retryAfter?: string | null): void {
    const now = Date.now();
    const backoff = Math.min(1000 * this.rateLimitState.backoffMultiplier, 60_000);
    const providerDelay = retryAfterMs(retryAfter ?? null, now) ?? 0;
    this.rateLimitState.nextRetryTime = now + Math.max(backoff, providerDelay);
    this.rateLimitState.backoffMultiplier = Math.min(
      this.rateLimitState.backoffMultiplier * 2,
      cfg.maxBackoffMultiplier
    );
  }

  private incrementRateLimitCounter(): void {
    this.rateLimitState.backoffMultiplier = 1;
    this.rateLimitState.nextRetryTime = 0;
    const now = Date.now();
    if (now - this.rateLimitState.resetTime > cfg.rateLimitWindowMs) {
      this.rateLimitState.requestCount = 1;
      this.rateLimitState.resetTime = now;
    } else {
      this.rateLimitState.requestCount++;
    }
  }

  private async waitForBackoff(): Promise<void> {
    const wait = this.rateLimitState.nextRetryTime - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }

  private async requestCoinGecko(url: string, init: RequestInit): Promise<Response> {
    const previous = this.coinGeckoRequestQueue;
    let release!: () => void;
    this.coinGeckoRequestQueue = new Promise<void>((resolve) => {
      release = resolve;
    });

    await previous;
    try {
      if (this.shouldApplyBackoff()) await this.waitForBackoff();
      const intervalWait = this.nextCoinGeckoRequestAt - Date.now();
      if (intervalWait > 0) {
        await new Promise((resolve) => setTimeout(resolve, intervalWait));
      }
      this.nextCoinGeckoRequestAt = Date.now() + this.coinGeckoMinimumRequestIntervalMs;
      const requestStartedAt = Date.now();
      try {
        const response = await fetch(url, init);
        metricsCollector.reportExternalApiRequest(
          'coingecko',
          response.status,
          Date.now() - requestStartedAt
        );
        return response;
      } catch (error) {
        metricsCollector.reportExternalApiRequest(
          'coingecko',
          undefined,
          Date.now() - requestStartedAt,
          true
        );
        throw error;
      }
    } finally {
      release();
    }
  }
  private getCoinName(symbol: string): string {
    const uc = symbol.toUpperCase();
    if (!this._tokenRegistryCacheBuilt) {
      this._tokenRegistryCache = this.buildNameCache();
      this._tokenRegistryCacheBuilt = true;
    }
    return this._tokenRegistryCache?.get(uc) || HARDCODED_NAMES[uc] || uc;
  }

  private buildNameCache(): Map<string, string> {
    try {
      const m = new Map<string, string>();
      for (const t of tokenRegistry.getAllTokens()) {
        if (t.symbol && t.name) m.set(t.symbol.toUpperCase(), t.name);
      }
      return m;
    } catch {
      return new Map();
    }
  }

  private async seedFromTokenRegistry(): Promise<void> {
    try {
      for (const t of tokenRegistry.getAllTokens()) {
        if (t.symbol && t.coingeckoId) {
          const sym = t.symbol.toUpperCase();
          if (!this.symbolToGeckoId.has(sym)) {
            this.symbolToGeckoId.set(sym, t.coingeckoId);
          }
        }
      }
    } catch {
      /* optional */
    }
  }

  // ═══════════════════════════════════════════════════════════
  // Portfolio helper — valuation-grade when possible
  // ═══════════════════════════════════════════════════════════

  /**
   * Prefer valuation prices for allowlisted assets; skip unknowns (fail closed per leg).
   */
  async calculatePortfolioValue(
    holdings: Array<{ symbol: string; balance: number }>,
    opts?: { preferValuation?: boolean }
  ): Promise<{ totalUsd: number; missing: string[]; legs: Array<{ symbol: string; valueUsd: number; confidence?: string }> }> {
    const preferValuation = opts?.preferValuation !== false;
    let totalUsd = 0;
    const missing: string[] = [];
    const legs: Array<{ symbol: string; valueUsd: number; confidence?: string }> = [];

    const maxConcurrency = 4;
    for (let index = 0; index < holdings.length; index += maxConcurrency) {
      const batch = holdings.slice(index, index + maxConcurrency);
      const results = await Promise.all(batch.map(async (holding) => {
        const sym = holding.symbol.toUpperCase();
        if (preferValuation && await this.isValuationAllowlisted(sym)) {
          const valuation = await this.getValuationPrice(sym);
          if (!valuation) return { sym, missing: true as const };
          const px = valuation.haircutPriceUsd ?? valuation.priceUsd;
          return {
            sym,
            missing: false as const,
            valueUsd: holding.balance * px,
            confidence: valuation.confidence,
          };
        }

        const price = await this.getPrice(sym);
        if (!price) return { sym, missing: true as const };
        return {
          sym,
          missing: false as const,
          valueUsd: holding.balance * price.priceUsd,
        };
      }));

      for (const result of results) {
        if (result.missing) {
          missing.push(result.sym);
          continue;
        }
        totalUsd += result.valueUsd;
        legs.push('confidence' in result
          ? { symbol: result.sym, valueUsd: result.valueUsd, confidence: result.confidence }
          : { symbol: result.sym, valueUsd: result.valueUsd });
      }
    }

    return { totalUsd, missing, legs };
  }

  clearCache(): void {
    this.cache.clear();
  }

  getCacheStats() {
    return {
      size: this.cache.size,
      assets: Array.from(this.cache.keys()),
      valuationFrozen: Array.from(this.frozenUntil.entries()).filter(
        ([, until]) => until > Date.now()
      ),
      discovery: {
        queued: this.discovery.queue.size,
        discovered: this.discovery.discoveredCount,
        failed: this.discovery.failedSymbols.size,
      },
    };
  }

  getSupportedCurrencies(): string[] {
    return Array.from(this.symbolToGeckoId.keys());
  }
}

export const priceOracle = new PriceOracleService();