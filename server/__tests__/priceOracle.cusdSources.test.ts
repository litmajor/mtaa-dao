import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/redis', () => ({
  redis: {
    setnx: vi.fn().mockResolvedValue(true),
    del: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('../core/agents/gateway/service', () => ({
  getGatewayAgentService: () => ({
    isHealthy: () => true,
    requestPrices: vi.fn().mockResolvedValue({ payload: { data: [] } }),
  }),
}));

vi.mock('../services/ccxtService', () => ({
  ccxtService: {
    getTickerFromExchange: vi.fn().mockResolvedValue(null),
    getBestPrice: vi.fn().mockResolvedValue({
      best: { last: 42, volume: 99, timestamp: Date.now() },
    }),
  },
}));

vi.mock('../services/dexscreenerClient', () => ({
  dexscreenerClient: {
    getTokenPairsOnChain: vi.fn().mockResolvedValue([
      { priceUsd: '7.5', liquidity: { usd: 1000 }, volume: { h24: 600 }, priceChange: { h24: 1.2 } },
    ]),
  },
}));

vi.mock('../services/celoCusdUniswapOracle', async () => {
  const actual = await vi.importActual<typeof import('../services/celoCusdUniswapOracle')>(
    '../services/celoCusdUniswapOracle'
  );
  return {
    ...actual,
    readCeloCusdUniswapPools: vi.fn(),
  };
});

vi.mock('../services/tokenRegistry', async () => {
  const actual = await vi.importActual<typeof import('../services/tokenRegistry')>('../services/tokenRegistry');
  return {
    ...actual,
    tokenRegistry: {
      getAllTokens: () => [
        { symbol: 'BTC', address: '0x1', chain: 'celo', name: 'Bitcoin', decimals: 18, category: 'native' },
      ],
    },
  };
});

import { PriceOracleService } from '../services/priceOracle';
import { dexscreenerClient } from '../services/dexscreenerClient';
import { DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY } from '../services/cusdCompositeValuationAuthority';
import {
  readCeloCusdUniswapPools,
  type CeloCusdPoolObservation,
  type CeloCusdPoolReadResult,
} from '../services/celoCusdUniswapOracle';
import type { ChainlinkFeedConfig } from '../services/chainlinkFeedReader';

const dex = dexscreenerClient as unknown as { getTokenPairsOnChain: ReturnType<typeof vi.fn> };
const poolReader = vi.mocked(readCeloCusdUniswapPools);
const CUSD = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const CELO_USDC = '0xceba9300f2b948710d2653dd7b07f33a8b32118c';
const CELO_TOKEN = '0x471EcE3750Da237f93B8E339c536989b8978a438';

const pair = (base: string, quote: string, priceUsd: string, priceNative: string, liq = 100_000) => ({
  chainId: 'celo', pairAddress: '0xpair' + base.slice(2, 8), dexId: 'uniswap',
  baseToken: { address: base, symbol: 'B' }, quoteToken: { address: quote, symbol: 'Q' },
  priceUsd, priceNative, liquidity: { usd: liq },
});
const geckoOk = (usd = 1.0, ageSec = 5) =>
  vi.fn().mockResolvedValue({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ 'celo-dollar': { usd, last_updated_at: Math.floor(Date.now() / 1000) - ageSec } }),
  });

function oracle() {
  const o = new PriceOracleService();
  (o as any).allowlistReady = Promise.resolve(0);
  (o as any).chainlinkReady = Promise.resolve();
  (o as any).valuationAllowlist.set('CUSD', { coingeckoId: 'celo-dollar', assetClass: 'stable', maxDeviationPct: 0.75, haircutPct: 0, chain: 'celo', contractAddress: CUSD });
  return o;
}
const row = (d: any, source: string) => d.sources.find((s: any) => s.source === source);

function uniswapPool(overrides: Partial<CeloCusdPoolObservation> = {}): CeloCusdPoolObservation {
  return {
    poolAddress: '0x0000000000000000000000000000000000000001',
    fee: 100,
    quote: 'USDC',
    priceUsd: 1,
    liquidityUsd: 20_000,
    asOf: Date.now(),
    twapTick: 0,
    spotPriceUsd: 1,
    spotTwapDivergencePct: 0,
    observationCardinality: 1000,
    activeLiquidity: '1000',
    tokenBalances: { cusd: 10_000, quote: 10_000 },
    ...overrides,
  };
}

function oracleWithReferencePrices(
  referencePrices: Partial<Record<'CELO' | 'USDC', number>>
): PriceOracleService {
  const o = oracle();
  for (const symbol of Object.keys(referencePrices) as Array<'CELO' | 'USDC'>) {
    const config: ChainlinkFeedConfig = {
      symbol,
      chainId: 42220,
      address: '0x0000000000000000000000000000000000000001',
      heartbeatSeconds: 60,
      expectedDescription: `${symbol} / USD`,
      mode: 'quorum',
      kind: 'direct',
      onMissing: 'degrade',
    };
    (o as any).chainlinkFeeds.set(symbol, config);
  }
  vi.spyOn(o as any, 'quoteChainlink').mockImplementation(async (config: ChainlinkFeedConfig) => {
    const priceUsd = referencePrices[config.symbol as 'CELO' | 'USDC'];
    if (priceUsd === undefined) return null;
    return { source: 'chainlink', priceUsd, asOf: Date.now() };
  });
  return o;
}

async function quoteUniswap(o: PriceOracleService) {
  return (o as any).quoteCusdUniswapValuation() as Promise<{
    source: string;
    priceUsd: number;
    liquidityUsd: number;
    raw: { pools: CeloCusdPoolObservation[]; rejectedPools: CeloCusdPoolReadResult['rejectedPools'] };
  } | null>;
}

describe('why a cUSD valuation quorum does not form', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    poolReader.mockReset();
    poolReader.mockResolvedValue({ pools: [], rejectedPools: [] });
    delete process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE;
    delete process.env.CHAINLINK_VALUATION_FEEDS;
    delete process.env.CUSD_POOL_MIN_LIQUIDITY_USD;
    vi.stubGlobal('fetch', geckoOk());
  });

  it('passes both available Chainlink references to the pool reader', async () => {
    poolReader.mockResolvedValue({
      pools: [
        uniswapPool({ quote: 'USDC', priceUsd: 0.999 }),
        uniswapPool({ quote: 'CELO', priceUsd: 1 }),
        uniswapPool({ quote: 'CELO', priceUsd: 1.001 }),
      ],
      rejectedPools: [],
    });

    const quote = await quoteUniswap(oracleWithReferencePrices({ CELO: 0.05, USDC: 0.999 }));

    expect(poolReader).toHaveBeenCalledWith(expect.anything(), { CELO: 0.05, USDC: 0.999 });
    expect(quote).toMatchObject({ source: 'uniswap-v3', priceUsd: 1, liquidityUsd: 20_000 });
    expect(quote?.raw.pools).toHaveLength(3);
  });

  it('keeps the composite disabled by default and fails closed without generic-source fallback when enabled but blocked', async () => {
    const o = oracle();
    const collect = vi.spyOn(o as any, 'collectValuationQuotes');

    expect((o as any).cusdCompositeActivationPolicy.enabled).toBe(false);
    (o as any).cusdCompositeActivationPolicy = {
      ...DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY,
      enabled: true,
      requiredDepthNotionalsUsd: [],
    };

    await expect(o.getValuationPrice('CUSD')).resolves.toBeNull();
    expect(collect).not.toHaveBeenCalled();
    expect((o as any).noteFor('CUSD', 'cusd-composite')).toContain('single-authority risk approval is missing');
  });

  it('evaluates the USDm/USDC pool when only USDC/USD is available', async () => {
    const usdcPool = uniswapPool({ quote: 'USDC', priceUsd: 0.998 });
    poolReader.mockResolvedValue({
      pools: [usdcPool],
      rejectedPools: [
        { poolAddress: '0x0000000000000000000000000000000000000002', fee: 100, reason: 'Missing CELO/USD reference price' },
      ],
    });

    const quote = await quoteUniswap(oracleWithReferencePrices({ USDC: 0.999 }));

    expect(poolReader).toHaveBeenCalledWith(expect.anything(), { CELO: undefined, USDC: 0.999 });
    expect(quote).toMatchObject({ source: 'uniswap-v3', priceUsd: 0.998 });
    expect(quote?.raw.pools).toEqual([usdcPool]);
  });

  it('evaluates CELO-quoted pools when only CELO/USD is available', async () => {
    const celoPool = uniswapPool({ quote: 'CELO', priceUsd: 1.002 });
    poolReader.mockResolvedValue({ pools: [celoPool], rejectedPools: [] });

    const quote = await quoteUniswap(oracleWithReferencePrices({ CELO: 0.05 }));

    expect(poolReader).toHaveBeenCalledWith(expect.anything(), { CELO: 0.05, USDC: undefined });
    expect(quote).toMatchObject({ source: 'uniswap-v3', priceUsd: 1.002 });
  });

  it('returns no Uniswap quote when neither USD reference is available', async () => {
    poolReader.mockResolvedValue({
      pools: [],
      rejectedPools: [
        { poolAddress: '0x0000000000000000000000000000000000000001', fee: 100, reason: 'Missing USDC/USD reference price' },
        { poolAddress: '0x0000000000000000000000000000000000000002', fee: 100, reason: 'Missing CELO/USD reference price' },
      ],
    });

    const quote = await quoteUniswap(oracleWithReferencePrices({}));

    expect(poolReader).toHaveBeenCalledWith(expect.anything(), {});
    expect(quote).toBeNull();
  });

  it('keeps an eligible pool when another pool fails, as one Uniswap source family', async () => {
    const eligiblePool = uniswapPool({ quote: 'USDC', priceUsd: 1.001 });
    const rejectedPool = {
      poolAddress: '0x0000000000000000000000000000000000000002',
      fee: 100,
      reason: 'insufficient observation cardinality',
    };
    poolReader.mockResolvedValue({ pools: [eligiblePool], rejectedPools: [rejectedPool] });

    const quote = await quoteUniswap(oracleWithReferencePrices({ CELO: 0.05, USDC: 0.999 }));

    expect(quote).toMatchObject({ source: 'uniswap-v3', priceUsd: 1.001 });
    expect(quote?.raw.pools).toEqual([eligiblePool]);
    expect(quote?.raw.rejectedPools).toEqual([rejectedPool]);
  });

  it('names the reason each missing source is missing, and fails with a single source', async () => {
    // cUSD is only the QUOTE token in the pools DexScreener returns
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CELO_USDC, CUSD, '1.0', '1.0'), pair(CELO_TOKEN, CUSD, '0.3', '0.3')]);
    const d: any = await oracle().diagnoseValuation('cUSD');
    expect(d.requiredSources).toBe(2);
    expect(row(d, 'coingecko').countsTowardQuorum).toBe(true);
    expect(row(d, 'dexscreener').countsTowardQuorum).toBe(false);
    expect(row(d, 'dexscreener').reason).toMatch(/2 where the asset is only the quote token/);
    expect(row(d, 'uniswap-v3').reason).toMatch(/Chainlink USD reference unavailable for CELO, USDC/);
    expect(row(d, 'chainlink').reason).toMatch(/no CHAINLINK_VALUATION_FEEDS entry/);
    expect(d.cexExcludedByDesign).toBe(true);
    expect(d.sourcesInAgreement).toBe(1);
    expect(d.wouldPass).toBe(false);
  });

  it('a stale CoinGecko quote is explained with its age, not dropped silently', async () => {
    vi.stubGlobal('fetch', geckoOk(1.0, 300));
    dex.getTokenPairsOnChain.mockResolvedValue([]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(row(d, 'coingecko').reason).toMatch(/30\ds old|300s old/);
  });

  it('a rate-limited CoinGecko and a failing DexScreener are each reported', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, headers: { get: () => null } }));
    dex.getTokenPairsOnChain.mockRejectedValue(new Error('dexscreener blocked'));
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(row(d, 'coingecko').reason).toMatch(/429/);
    expect(row(d, 'dexscreener').reason).toMatch(/dexscreener blocked/);
  });

  it('with quote-side reading switched on, off-chain agreement still lacks a trusted source', async () => {
    process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE = 'true';
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CELO_USDC, CUSD, '1.0', '1.001')]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(row(d, 'dexscreener').countsTowardQuorum).toBe(true);
    expect(row(d, 'dexscreener').priceUsd).toBeCloseTo(1.0 / 1.001, 6);
    expect(d.sourcesInAgreement).toBe(2);
    expect(d.hasTrustedSource).toBe(false);
    expect(d.wouldPass).toBe(false);
  });

  it('a CELO/cUSD pool is never read backwards, even with the switch on (its USD price already assumes cUSD)', async () => {
    process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE = 'true';
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CELO_TOKEN, CUSD, '0.30', '0.30')]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(row(d, 'dexscreener').countsTowardQuorum).toBe(false);
    expect(d.wouldPass).toBe(false);
  });

  it('a source that disagrees beyond the band is counted as an outlier, so two sources are not enough', async () => {
    process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE = 'true';
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CELO_USDC, CUSD, '1.0', '0.9')]); // implies 1.11
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(d.sourcesInAgreement).toBeLessThan(2);
    expect(d.wouldPass).toBe(false);
  });

  it('a symbol that is not on the allowlist is reported as such', async () => {
    const d: any = await oracle().diagnoseValuation('NOPE');
    expect(d.allowlisted).toBe(false);
  });
});
