import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db', () => ({
  db: {
    select: () => ({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) }),
    insert: () => ({ values: () => ({ returning: vi.fn().mockResolvedValue([{ id: 'test' }]) }) }),
  },
}));

vi.mock('../utils/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/logger')>();
  return {
    ...actual,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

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
    getBestPrice: vi.fn().mockResolvedValue(null),
  },
}));

vi.mock('../services/dexscreenerClient', () => ({
  dexscreenerClient: { getTokenPairsOnChain: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../services/tokenRegistry', async () => {
  const actual = await vi.importActual<typeof import('../services/tokenRegistry')>('../services/tokenRegistry');
  return { ...actual, tokenRegistry: { getAllTokens: () => [] } };
});

import { PriceOracleService } from '../services/priceOracle';
import { ccxtService } from '../services/ccxtService';

const config = {
  assetClass: 'major' as const,
  maxDeviationPct: 8,
  haircutPct: 0,
};

const quote = (source: string, priceUsd: number, asOf = Date.now()) => ({
  source,
  priceUsd,
  asOf,
});

async function createOracle(quotes: ReturnType<typeof quote>[]) {
  const oracle = new PriceOracleService();
  await (oracle as any).allowlistReady;
  await (oracle as any).chainlinkReady;
  (oracle as any).valuationAllowlist.set('BTC', { ...config });
  (oracle as any).collectValuationQuotes = vi.fn().mockResolvedValue(quotes);
  return oracle;
}

describe('PriceOracleService valuation safeguards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.CHAINLINK_VALUATION_FEEDS;
  });

  it('rejects two quotes whose pairwise spread exceeds the configured deviation', async () => {
    const oracle = await createOracle([
      quote('ccxt', 100),
      quote('coingecko', 109),
    ]);

    await expect(oracle.getValuationPrice('BTC')).resolves.toBeNull();
  });

  it('does not form settlement quorum from CoinGecko and a DEX alone', async () => {
    const oracle = await createOracle([
      quote('coingecko', 100),
      quote('dexscreener', 100),
    ]);

    await expect(oracle.getValuationPrice('BTC')).resolves.toBeNull();
  });

  it('does not count the same underlying pool twice through Uniswap and DexScreener', async () => {
    const sharedPool = '0x000000000000000000000000000000000000cafe';
    const oracle = await createOracle([
      quote('ccxt', 100),
      { ...quote('uniswap-v3', 100), raw: { pools: [{ poolAddress: sharedPool }] } },
      { ...quote('dexscreener', 100), raw: [{ pairAddress: sharedPool }] },
    ]);

    const valuation = await oracle.getValuationPrice('BTC');

    expect(valuation?.sourcesUsed.map((source) => source.source)).toEqual(['uniswap-v3', 'ccxt']);
    expect(valuation?.sourcesRejected).toContainEqual(expect.objectContaining({
      source: 'dexscreener',
      reason: expect.stringContaining('underlying pool dependency'),
    }));
    const diagnostic = await oracle.diagnoseValuation('BTC');
    expect(diagnostic.sources.find((source) => source.source === 'dexscreener')).toMatchObject({
      countsTowardQuorum: false,
      reason: expect.stringContaining('underlying pool dependency'),
    });
  });

  it('rejects a Chainlink quorum feed that is outside the configured market deviation', async () => {
    const oracle = await createOracle([
      quote('coingecko', 110),
      quote('dexscreener', 110),
    ]);
    (oracle as any).chainlinkFeeds.set('BTC', { symbol: 'BTC', mode: 'quorum', kind: 'usd' });
    vi.spyOn(oracle as any, 'quoteChainlink').mockResolvedValue(
      {
        ...quote('chainlink', 100),
        raw: { updatedAtMs: Date.now() },
      }
    );

    await expect(oracle.getValuationPrice('BTC')).resolves.toBeNull();
  });

  it('uses the EMA anchor to catch gradual drift after the step-check window', async () => {
    const oracle = await createOracle([]);
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    let priceUsd = 100;
    (oracle as any).collectValuationQuotes = vi.fn().mockImplementation(() => [
      quote('ccxt', priceUsd),
      quote('coingecko', priceUsd),
    ]);

    try {
      await expect(oracle.getValuationPrice('BTC')).resolves.not.toBeNull();
      clock += 61_000;
      priceUsd = 107.8;
      await expect(oracle.getValuationPrice('BTC')).resolves.not.toBeNull();
      clock += 61_000;
      priceUsd = 115;

      await expect(oracle.getValuationPrice('BTC')).resolves.toBeNull();
      expect(oracle.getValuationCircuitStatus('BTC').frozen).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('reuses strict cache only while fresh and rejects it immediately when the circuit opens', async () => {
    const oracle = await createOracle([]);
    let clock = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    const collect = vi.fn().mockImplementation(() => [
      quote('ccxt', 100, clock),
      quote('coingecko', 100, clock),
    ]);
    (oracle as any).collectValuationQuotes = collect;

    try {
      await expect(oracle.getValuationPrice('BTC')).resolves.not.toBeNull();
      await expect(oracle.getValuationPrice('BTC')).resolves.not.toBeNull();
      expect(collect).toHaveBeenCalledTimes(1);

      clock += Number(process.env.VALUATION_MAX_AGE_MS ?? 15000) + 1;
      await expect(oracle.getValuationPrice('BTC')).resolves.not.toBeNull();
      expect(collect).toHaveBeenCalledTimes(2);

      (oracle as any).frozenUntil.set('BTC', clock + 10_000);
      await expect(oracle.getValuationPrice('BTC')).resolves.toBeNull();
      expect(collect).toHaveBeenCalledTimes(2);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('does not cache a valuation completed against a superseded allowlist version', async () => {
    const oracle = await createOracle([]);
    let resolveQuotes!: (quotes: ReturnType<typeof quote>[]) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    (oracle as any).collectValuationQuotes = vi.fn().mockImplementation(
      () =>
        new Promise<ReturnType<typeof quote>[]>((resolve) => {
          resolveQuotes = resolve;
          markStarted();
        })
    );

    const pending = oracle.getValuationPrice('BTC');
    await started;
    (oracle as any).allowlistVersion += 1;
    resolveQuotes([quote('ccxt', 100), quote('coingecko', 100)]);

    await expect(pending).resolves.not.toBeNull();
    expect((oracle as any).valuationCache.size).toBe(0);
  });

  it('waits for the initial allowlist load before serving allowlist accessors', async () => {
    const oracle = new PriceOracleService();
    await (oracle as any).allowlistReady;
    let finishLoad!: (count: number) => void;
    const pendingLoad = new Promise<number>((resolve) => {
      finishLoad = resolve;
    });
    (oracle as any).allowlistReady = pendingLoad;
    (oracle as any).valuationAllowlist.set('BTC', { ...config });

    let resolved = false;
    const checks = Promise.all([
      oracle.isValuationAllowlisted('BTC'),
      oracle.getValuationAllowlist(),
    ]).then((result) => {
      resolved = true;
      return result;
    });
    await Promise.resolve();
    expect(resolved).toBe(false);

    finishLoad(1);
    await expect(checks).resolves.toEqual([true, ['BTC']]);
  });

  it('timestamps the CEX aggregate using its oldest exchange quote', async () => {
    const now = Date.now();
    vi.mocked(ccxtService.getTickerFromExchange).mockImplementation(async (exchange) => ({
      bid: 99,
      ask: 101,
      timestamp: exchange === 'binance' ? now - 4_000 : exchange === 'coinbase' ? now - 1_000 : 0,
    }) as any);
    const oracle = await createOracle([]);

    const result = await (oracle as any).quoteCex('BTC');

    expect(result.asOf).toBe(now - 4_000);
  });
});
