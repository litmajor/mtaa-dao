/**
 * Price Service - Fetch and Cache Asset Prices
 * 
 * Fetches current prices for treasury assets from:
 * 1. Local database (assetPriceHistory table - cached prices)
 * 2. The shared price oracle (batched provider fallback)
 * 3. Legacy fallback prices for non-cUSD assets
 */

import { db } from '../db';
import { assetPriceHistory } from '../../shared/schema';
import { desc, sql } from 'drizzle-orm';
import { priceOracle, type PriceData as OraclePriceData, type PriceSource } from './priceOracle';
import {
  CUSD_COMPOSITE_AUTHORITY_ID,
  CUSD_COMPOSITE_IDENTITY,
  isValidCUsdCompositeEvidence,
} from './cusdCompositeValuationAuthority';

interface PriceData {
  symbol: string;
  chain?: string;
  priceUsd: number | null;
  timestamp: Date;
  source: 'cache' | 'oracle' | PriceSource | 'fallback' | 'unavailable';
  availability: 'available' | 'unavailable';
  reason?: string;
}

export interface FinancialPriceData {
  symbol: string;
  priceUsd: number | null;
  priceUsdExact?: string | null;
  availability: 'available' | 'unavailable';
  observedAt: Date | null;
  sourceIdentity: string | null;
  authorityId?: string | null;
  sourceDependencies: string[];
  policyVersion: string | null;
  maxAgeMs: number | null;
  sourcesUsed: PriceSource[];
  rejectedSources: Array<{ source: string; reason: string }>;
  reason?: string;
}

// Coingecko token IDs mapping (symbol -> coingecko id)
const COINGECKO_IDS: Record<string, string> = {
  'CELO': 'celo',
  'ETH': 'ethereum',
  'USDC': 'usd-coin',
  'cUSD': 'celo-dollar',
  'cKES': 'celo-kenyan-shilling',
  'CKES': 'celo-kenyan-shilling',
  'USDT': 'tether',
  'DAI': 'dai',
  'BTC': 'bitcoin',
  'wETH': 'ethereum',
  'wBTC': 'bitcoin',
  'aUSDC': 'usd-coin',
  'aDAI': 'dai',
};

// Default fallback prices
const FALLBACK_PRICES: Record<string, number> = {
  'CELO': 0.75,
  'cKES': 0.00775,
  'CKES': 0.00775,
  'USDC': 1.0,
  'cEUR': 1.08,
  'USDT': 1.0,
  'DAI': 1.0,
  'ETH': 2500,
  'BTC': 42000,
  'wETH': 2500,
  'wBTC': 42000,
  'aUSDC': 1.0,
  'aDAI': 1.0,
};

const APPROVED_PRICE_SOURCES = new Set<PriceSource>([
  'gateway',
  'coingecko',
  'ccxt',
  'dexscreener',
  'chainlink',
  'uniswap-v3',
  'cusd-composite',
]);

priceOracle.registerSymbolMappings(
  new Map(Object.entries(COINGECKO_IDS).map(([symbol, id]) => [symbol.toUpperCase(), id]))
);

/**
 * Get price for a single asset
 * Uses cache first, then real-time API if needed
 */
export async function getAssetPrice(
  symbol: string,
  chain?: string
): Promise<PriceData> {
  const prices = await getAssetPrices([symbol], chain ? { [symbol]: chain } : undefined);
  return prices[symbol];
}

/**
 * Get prices for multiple assets at once
 */
export async function getAssetPrices(
  symbols: string[],
  chains?: Record<string, string>
): Promise<Record<string, PriceData>> {
  const prices: Record<string, PriceData> = {};
  const uniqueSymbols = [...new Set(symbols)];

  const cachedPrices = await Promise.all(uniqueSymbols.map(async (symbol) => ({
    symbol,
    price: await getCachedPrice(symbol),
  })));
  const uncachedSymbols: string[] = [];

  for (const { symbol, price } of cachedPrices) {
    if (
      price &&
      price.priceUsd !== null &&
      Number.isFinite(price.priceUsd) &&
      price.priceUsd > 0 &&
      isRecent(price.timestamp, 3600)
    ) {
      prices[symbol] = { ...price, chain: chains?.[symbol], source: 'cache' };
    } else {
      uncachedSymbols.push(symbol);
    }
  }

  let livePrices = new Map<string, OraclePriceData>();
  if (uncachedSymbols.length) {
    try {
      livePrices = await priceOracle.getPrices(uncachedSymbols);
    } catch (error) {
      console.warn('Failed to fetch treasury prices from the price oracle:', error);
    }
  }

  await Promise.all(uncachedSymbols.map(async (symbol) => {
    const livePrice = livePrices.get(symbol.toUpperCase());
    if (
      livePrice &&
      Number.isFinite(livePrice.priceUsd) &&
      livePrice.priceUsd > 0
    ) {
      const timestamp = livePrice.lastUpdated;
      prices[symbol] = {
        symbol,
        chain: chains?.[symbol],
        priceUsd: livePrice.priceUsd,
        timestamp,
        source: livePrice.source ?? 'oracle',
        availability: 'available',
      };
      await storeDisplayPriceInCache(symbol, livePrice);
      return;
    }

    if (isCusdSymbol(symbol)) {
      prices[symbol] = {
        symbol,
        chain: chains?.[symbol],
        priceUsd: null,
        timestamp: new Date(),
        source: 'unavailable',
        availability: 'unavailable',
        reason: livePrice
          ? 'The price oracle returned an invalid USD price'
          : 'No reliable cUSD/USD market price is currently available',
      };
      return;
    }

    prices[symbol] = {
      symbol,
      chain: chains?.[symbol],
      priceUsd: FALLBACK_PRICES[symbol] || 1,
      timestamp: new Date(),
      source: 'fallback',
      availability: 'available',
    };
  }));

  return prices;
}

/**
 * Get historical prices for a symbol over a time range
 */
export async function getPriceHistory(
  symbol: string,
  days: number = 30
): Promise<any[]> {
  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - days);

  try {
    const history = await db
      .select({
        price: assetPriceHistory.priceUsd,
        timestamp: assetPriceHistory.recordedAt,
        marketCap: assetPriceHistory.marketCap,
        volume24h: assetPriceHistory.volume24h,
        change24h: assetPriceHistory.priceChange24h,
      })
      .from(assetPriceHistory)
      .where(
        sql`asset_symbol = ${symbol} AND recorded_at >= ${cutoffDate}`
      )
      .orderBy(desc(assetPriceHistory.recordedAt));

    return history;
  } catch (error) {
    console.error(`Error fetching price history for ${symbol}:`, error);
    return [];
  }
}

/**
 * Get cached price from database
 */
async function getCachedPrice(symbol: string): Promise<PriceData | null> {
  try {
    const result = await db
      .select({
        priceUsd: assetPriceHistory.priceUsd,
        recordedAt: assetPriceHistory.recordedAt,
      })
      .from(assetPriceHistory)
      .where(sql`asset_symbol = ${symbol}`)
      .orderBy(desc(assetPriceHistory.recordedAt))
      .limit(1);

    if (result.length === 0) {
      return null;
    }

    const priceUsd = Number(result[0].priceUsd);
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
      return null;
    }

    return {
      symbol,
      priceUsd,
      timestamp: result[0].recordedAt || new Date(),
      source: 'cache',
      availability: 'available',
    };
  } catch (error) {
    console.warn(`Error getting cached price for ${symbol}:`, error);
    return null;
  }
}

/**
 * Store price in cache for future use
 */
async function storeDisplayPriceInCache(
  symbol: string,
  price: OraclePriceData
): Promise<void> {
  const source = price.source ?? 'oracle';
  const observedAt = price.lastUpdated instanceof Date && Number.isFinite(price.lastUpdated.getTime())
    ? price.lastUpdated
    : null;
  try {
    await db.insert(assetPriceHistory).values({
      assetSymbol: symbol,
      priceUsd: price.priceUsd.toString(),
      valuationKind: 'display',
      sourceIdentity: `display:${source}`,
      sourceDependencies: [`source-family:${source}:${symbol.toUpperCase()}`],
      observedAt,
      sourceEvidence: [{
        source,
        priceUsd: price.priceUsd,
        asOf: observedAt?.toISOString() ?? '',
        dependencyIds: [`source-family:${source}:${symbol.toUpperCase()}`],
      }],
      recordedAt: new Date(),
    });
  } catch (error) {
    console.error(`Error storing display price for ${symbol}:`, error);
  }
}

function getSourceDependencyIds(
  source: PriceSource,
  symbol: string,
  raw: unknown
): string[] {
  if (
    source === 'cusd-composite' &&
    raw &&
    typeof raw === 'object' &&
    'dependencyIds' in raw &&
    Array.isArray((raw as { dependencyIds?: unknown }).dependencyIds) &&
    (raw as { dependencyIds: unknown[] }).dependencyIds.every((value) => typeof value === 'string')
  ) {
    return [...new Set((raw as { dependencyIds: string[] }).dependencyIds)];
  }
  const dependencyIds = new Set<string>();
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
        dependencyIds.add(`${source}:pool:${nested.toLowerCase()}`);
      }
      if (key === 'exchange' && typeof nested === 'string' && nested.trim()) {
        dependencyIds.add(`${source}:exchange:${nested.trim().toLowerCase()}`);
      }
      visit(nested, depth + 1);
    }
  };
  visit(raw, 0);
  if (!dependencyIds.size) dependencyIds.add(`source-family:${source}:${symbol.toUpperCase()}`);
  return [...dependencyIds];
}

function invalidFinancialPrice(
  symbol: string,
  reason: string,
  rejectedSources: Array<{ source: string; reason: string }> = []
): FinancialPriceData {
  return {
    symbol,
    priceUsd: null,
    priceUsdExact: null,
    availability: 'unavailable',
    observedAt: null,
    sourceIdentity: null,
    authorityId: null,
    sourceDependencies: [],
    policyVersion: null,
    maxAgeMs: null,
    sourcesUsed: [],
    rejectedSources,
    reason,
  };
}

async function persistStrictValuation(
  valuation: NonNullable<Awaited<ReturnType<typeof priceOracle.getValuationPrice>>>,
  policyVersion: string
): Promise<void> {
  const sourceEvidence = valuation.sourcesUsed.map((quote) => ({
    source: quote.source,
    priceUsd: quote.priceUsd,
    asOf: new Date(quote.asOf).toISOString(),
    dependencyIds: getSourceDependencyIds(quote.source, valuation.symbol, quote.raw),
    ...(valuation.authorityId === CUSD_COMPOSITE_AUTHORITY_ID
      ? { evidence: quote.raw }
      : {}),
  }));
  const sourceDependencies = [...new Set(sourceEvidence.flatMap((source) => source.dependencyIds))];
  const sourceFamilies = [...new Set(valuation.sourcesUsed.map((quote) => quote.source))].sort();
  const isComposite = valuation.authorityId === CUSD_COMPOSITE_AUTHORITY_ID &&
    valuation.symbol.toUpperCase() === 'CUSD' &&
    sourceFamilies.length === 1 &&
    sourceFamilies[0] === 'cusd-composite';
  const authorityComponents = [
    ...sourceFamilies,
    ...(valuation.chainlink?.status === 'agreed' ? ['chainlink-anchor'] : []),
  ];

  try {
    await db.insert(assetPriceHistory).values({
      assetSymbol: valuation.symbol,
      priceUsd: valuation.priceUsdExact ?? valuation.priceUsd.toString(),
      valuationKind: 'strict',
      sourceIdentity: isComposite
        ? `strict-authority:${CUSD_COMPOSITE_AUTHORITY_ID}`
        : `strict-quorum:${authorityComponents.join('+')}`,
      sourceDependencies,
      observedAt: valuation.asOf,
      policyVersion,
      sourceEvidence,
      recordedAt: new Date(),
    });
  } catch (error) {
    console.error(`Error storing strict valuation for ${valuation.symbol}:`, error);
  }
}

/**
 * Financial prices never read asset_price_history or the display-price API.
 * The strict oracle owns cache reuse and rechecks its circuit, trust and freshness policy.
 */
export async function getFinancialAssetPrices(
  symbols: string[]
): Promise<Record<string, FinancialPriceData>> {
  const uniqueSymbols = [...new Set(symbols.map((symbol) => symbol.trim()).filter(Boolean))];
  const result: Record<string, FinancialPriceData> = {};
  if (!uniqueSymbols.length) return result;

  let valuations: Map<string, Awaited<ReturnType<typeof priceOracle.getValuationPrice>>>;
  try {
    valuations = await priceOracle.getValuationPrices(uniqueSymbols);
  } catch (error) {
    console.error('Failed to fetch strict financial valuations:', error);
    for (const symbol of uniqueSymbols) {
      result[symbol] = invalidFinancialPrice(symbol, 'Strict financial valuation request failed');
    }
    return result;
  }

  await Promise.all(uniqueSymbols.map(async (symbol) => {
    const valuation = valuations.get(symbol.toUpperCase());
    if (!valuation) {
      let reason = 'No strict valuation passed current quorum, trust, freshness, deviation, and circuit checks';
      try {
        const allowlisted = await priceOracle.isValuationAllowlisted(symbol);
        const circuit = priceOracle.getValuationCircuitStatus(symbol);
        if (!allowlisted) {
          reason = 'Asset is not approved by the strict valuation allowlist';
        } else if (circuit.frozen && circuit.retryAt) {
          reason = `Strict valuation circuit is open until ${new Date(circuit.retryAt).toISOString()}`;
        }
      } catch (error) {
        console.warn(`Could not verify strict valuation status for ${symbol}:`, error);
      }
      result[symbol] = invalidFinancialPrice(symbol, reason);
      return;
    }

    let policy: Awaited<ReturnType<typeof priceOracle.getValuationPolicyVersion>>;
    try {
      policy = await priceOracle.getValuationPolicyVersion(symbol);
    } catch (error) {
      console.error(`Could not load strict valuation policy for ${symbol}:`, error);
      result[symbol] = invalidFinancialPrice(symbol, 'Current strict valuation policy could not be verified');
      return;
    }
    const observedAt = valuation.asOf instanceof Date ? valuation.asOf : null;
    const ageMs = observedAt ? Date.now() - observedAt.getTime() : Number.POSITIVE_INFINITY;
    const sourceNames = valuation.sourcesUsed.map((quote) => quote.source);
    const uniqueSourceFamilies = new Set(sourceNames);
    const isApprovedComposite = symbol.trim().toUpperCase() === 'CUSD' &&
      valuation.authorityId === CUSD_COMPOSITE_AUTHORITY_ID &&
      sourceNames.length === 1 &&
      sourceNames[0] === 'cusd-composite' &&
      isValidCUsdCompositeEvidence(
        valuation.sourcesUsed[0]?.raw,
        valuation.priceUsd,
        valuation.priceUsdExact,
      );
    const validSources = uniqueSourceFamilies.size >= (policy?.minSources ?? Number.POSITIVE_INFINITY) &&
      valuation.sourcesUsed.every((quote) =>
        APPROVED_PRICE_SOURCES.has(quote.source) &&
        Number.isFinite(quote.asOf) &&
        quote.asOf > 0 &&
        Date.now() - quote.asOf >= 0 &&
        Date.now() - quote.asOf <= (policy?.maxQuoteAgeMs ?? 0)
      ) &&
      (
        isApprovedComposite ||
        sourceNames.some((source) => source === 'ccxt' || source === 'chainlink') ||
        valuation.chainlink?.status === 'agreed'
      );
    if (
      !policy ||
      !observedAt ||
      !Number.isFinite(observedAt.getTime()) ||
      ageMs < 0 ||
      ageMs > policy.maxQuoteAgeMs ||
      !Number.isFinite(valuation.priceUsd) ||
      valuation.priceUsd <= 0 ||
      !validSources
    ) {
      result[symbol] = invalidFinancialPrice(
        symbol,
        !observedAt || !Number.isFinite(observedAt.getTime())
          ? 'Strict valuation has no valid upstream observation time'
          : 'Strict valuation is stale, invalid, or lacks approved source provenance',
      );
      return;
    }

    const sourceEvidence = valuation.sourcesUsed.map((quote) => ({
      source: quote.source,
      dependencyIds: getSourceDependencyIds(quote.source, symbol, quote.raw),
      ...(valuation.authorityId === CUSD_COMPOSITE_AUTHORITY_ID
        ? { evidence: quote.raw }
        : {}),
    }));
    const sourceDependencies = [...new Set(sourceEvidence.flatMap((source) => source.dependencyIds))];
    const sourceFamilies = [...new Set(valuation.sourcesUsed.map((quote) => quote.source))].sort();
    const compositeAuthority = isApprovedComposite ? CUSD_COMPOSITE_AUTHORITY_ID : null;
    const authorityComponents = [
      ...sourceFamilies,
      ...(valuation.chainlink?.status === 'agreed' ? ['chainlink-anchor'] : []),
    ];
    const sourceIdentity = compositeAuthority
      ? `strict-authority:${compositeAuthority}`
      : `strict-quorum:${authorityComponents.join('+')}`;

    const financialPrice: FinancialPriceData = {
      symbol,
      priceUsd: valuation.priceUsd,
      priceUsdExact: valuation.priceUsdExact ?? null,
      availability: 'available',
      observedAt,
      sourceIdentity,
      authorityId: compositeAuthority,
      sourceDependencies,
      policyVersion: policy.version,
      maxAgeMs: policy.maxQuoteAgeMs,
      sourcesUsed: sourceFamilies,
      rejectedSources: valuation.sourcesRejected.map(({ source, reason }) => ({ source, reason })),
    };
    result[symbol] = financialPrice;
    await persistStrictValuation(valuation, policy.version);
  }));

  return result;
}

export async function getFinancialAssetPrice(symbol: string): Promise<FinancialPriceData> {
  const prices = await getFinancialAssetPrices([symbol]);
  return prices[symbol] ?? invalidFinancialPrice(symbol, 'Strict financial valuation was not returned');
}

export async function getFinancialPriceDataForTreasury(
  assets: Array<{ symbol: string; chain: string; tokenAddress?: string }>
): Promise<Record<string, FinancialPriceData>> {
  const prices = await getFinancialAssetPrices([...new Set(assets.map((asset) => asset.symbol))]);
  const result: Record<string, FinancialPriceData> = {};
  for (const asset of assets) {
    const key = `${asset.symbol}-${asset.chain}`;
    const price = prices[asset.symbol];
    const compositeTokenMatches = price?.authorityId !== CUSD_COMPOSITE_AUTHORITY_ID ||
      asset.tokenAddress?.toLowerCase() === CUSD_COMPOSITE_IDENTITY.assetAddress.toLowerCase();
    result[key] = price && compositeTokenMatches ? price : invalidFinancialPrice(
      asset.symbol,
      price
        ? 'Composite authority is unavailable without the exact approved USDm token address'
        : 'Strict financial valuation was not returned',
    );
  }
  return result;
}

/**
 * Check if a timestamp is recent
 */
function isRecent(timestamp: Date, secondsThreshold: number = 3600): boolean {
  const now = new Date();
  const diff = (now.getTime() - timestamp.getTime()) / 1000;
  return diff >= 0 && diff < secondsThreshold;
}

function isCusdSymbol(symbol: string): boolean {
  return ['CUSD', 'USDM'].includes(symbol.trim().toUpperCase());
}

/**
 * Get price data object for API responses
 * Format: { 'SYMBOL-CHAIN': price | null }; null means no usable USD valuation
 */
export async function getPriceDataObjectForTreasury(
  assets: Array<{ symbol: string; chain: string; tokenAddress?: string }>
): Promise<Record<string, number | null>> {
  const prices = await getFinancialPriceDataForTreasury(assets);

  const result: Record<string, number | null> = {};
  for (const asset of assets) {
    const key = `${asset.symbol}-${asset.chain}`;
    result[key] = prices[key]?.priceUsd ?? null;
  }

  return result;
}
