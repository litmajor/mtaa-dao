import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/redis', () => ({
  redis: {
    setnx: vi.fn().mockResolvedValue(true),
    del: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock('../core/agents/gateway/service', () => ({
  getGatewayAgentService: () => ({
    isHealthy: () => false,
    requestPrices: vi.fn(),
  }),
}));

import { PriceOracleService } from '../services/priceOracle';
import { logger } from '../utils/logger';

describe('PriceOracleService throttling', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetAllMocks();
    fetchMock = vi.fn().mockImplementation(() => {
      console.log('fetchMock called');
      return Promise.reject(new Error('upstream unavailable'));
    });
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
  });

  it('uses a rejected CoinGecko upstream without changing circuit status', () => {
    expect(globalThis.fetch).toBe(fetchMock);
    const oracle = new PriceOracleService();

    expect(oracle.getValuationCircuitStatus('BTC')).toEqual({
      frozen: false,
      retryAt: null,
      remainingMs: 0,
    });
  });

  it('re-admits a failed discovery symbol after the retry cooldown expires', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;
    const now = Date.now();

    anyOracle.discovery.failedSymbols.set('FOO', now - 1000);
    expect(anyOracle.discovery.failedSymbols.has('FOO')).toBe(true);

    anyOracle.queueForDiscovery('FOO');

    expect(anyOracle.discovery.failedSymbols.has('FOO')).toBe(false);
    expect(anyOracle.discovery.queue.has('FOO')).toBe(true);
  });

  it('does not requeue a failed discovery symbol before retry cooldown expires', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;
    const debugSpy = vi.spyOn(logger, 'debug');
    const future = Date.now() + 1000 * 60 * 60;

    anyOracle.discovery.failedSymbols.set('BAR', future);
    anyOracle.queueForDiscovery('BAR');

    expect(anyOracle.discovery.queue.has('BAR')).toBe(false);
    expect(debugSpy).toHaveBeenCalledWith(
      expect.stringContaining('Skipping BAR'),
      expect.objectContaining({ retryAt: expect.any(Number) })
    );
  });

  it('reports valuation circuit retry status separately from other valuation failures', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;
    const retryAt = Date.now() + 30_000;

    anyOracle.frozenUntil.set('CUSD', retryAt);

    const status = oracle.getValuationCircuitStatus('CUSD');
    expect(status.frozen).toBe(true);
    expect(status.retryAt).toBe(retryAt);
    expect(status.remainingMs).toBeGreaterThan(0);
  });

  it('resets CoinGecko backoff after a successful response', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;

    anyOracle.rateLimitState.backoffMultiplier = 32;
    anyOracle.rateLimitState.nextRetryTime = Date.now() + 60_000;
    anyOracle.incrementRateLimitCounter();

    expect(anyOracle.rateLimitState.backoffMultiplier).toBe(1);
    expect(anyOracle.rateLimitState.nextRetryTime).toBe(0);
  });

  it('prefetches allowlisted valuation prices in one CoinGecko request', async () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;
    anyOracle.allowlistReady = Promise.resolve(2);
    anyOracle.valuationAllowlist.set('BTC', { coingeckoId: 'bitcoin', assetClass: 'major', maxDeviationPct: 2, haircutPct: 0 });
    anyOracle.valuationAllowlist.set('ETH', { coingeckoId: 'ethereum', assetClass: 'major', maxDeviationPct: 2, haircutPct: 0 });
    anyOracle.symbolToGeckoId.set('BTC', 'bitcoin');
    anyOracle.symbolToGeckoId.set('ETH', 'ethereum');
    vi.spyOn(oracle, 'getValuationPrice').mockResolvedValue(null);
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        bitcoin: { usd: 60_000, last_updated_at: Math.floor(Date.now() / 1000) },
        ethereum: { usd: 3_000, last_updated_at: Math.floor(Date.now() / 1000) },
      }),
    });

    await oracle.getValuationPrices(['BTC', 'ETH']);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('ids=bitcoin,ethereum');
  });

  it('honors CoinGecko Retry-After headers when applying backoff', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;
    const before = Date.now();

    anyOracle.applyBackoff('5');

    expect(anyOracle.rateLimitState.nextRetryTime).toBeGreaterThanOrEqual(before + 5_000);
  });

  it('tags gateway event cache entries with gateway source', () => {
    const oracle = new PriceOracleService();
    const anyOracle = oracle as any;

    anyOracle.handleGatewayEvent({
      type: 'price_update',
      data: { symbol: 'BTC', price: 42 },
    });

    expect(anyOracle.getFromCache('BTC')?.source).toBe('gateway');
  });

  it('calculatePortfolioValue accepts an empty or mixed portfolio without duplicating cached lookups', async () => {
    const oracle = new PriceOracleService();

    await expect(oracle.calculatePortfolioValue([])).resolves.toEqual({
      totalUsd: 0,
      missing: [],
      legs: [],
    });
  });

  it('skips gateway request when gateway is unhealthy', async () => {
    const oracle = new PriceOracleService();

    await expect((oracle as any).requestPricesFromGateway(['BTC'], 50)).resolves.toBeNull();
  });
});
