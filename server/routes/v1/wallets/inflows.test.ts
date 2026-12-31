import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
// @ts-ignore
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  getUSDtoKESRate: vi.fn(),
  getCacheInfo: vi.fn(),
  getValuationPrice: vi.fn(),
  getValuationPrices: vi.fn(),
  getValuationCircuitStatus: vi.fn(),
}));

vi.mock('../../../auth', () => ({
  isAuthenticated: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../services/exchangeRateService', () => ({
  exchangeRateService: {
    getUSDtoKESRate: mocks.getUSDtoKESRate,
    getCacheInfo: mocks.getCacheInfo,
  },
}));
vi.mock('../../../services/priceOracle', () => ({
  priceOracle: {
    getValuationPrice: mocks.getValuationPrice,
    getValuationPrices: mocks.getValuationPrices,
    getValuationCircuitStatus: mocks.getValuationCircuitStatus,
  },
}));

import inflowsRouter from './inflows';

const app = express();
app.use('/api/v1/wallets/inflows', inflowsRouter);

describe('GET /api/v1/wallets/inflows/rates', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUSDtoKESRate.mockResolvedValue(130);
    mocks.getCacheInfo.mockReturnValue({ source: 'test', ageSeconds: null });
    mocks.getValuationPrice.mockResolvedValue(null);
    mocks.getValuationPrices.mockResolvedValue(new Map());
    mocks.getValuationCircuitStatus.mockReturnValue({ frozen: false });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns cUSD as unavailable instead of assuming a $1 peg', async () => {
    const response = await request(app)
      .get('/api/v1/wallets/inflows/rates')
      .timeout({ response: 5000, deadline: 10000 });

    expect(response.status).toBe(200);
    expect(response.body.data.rates.cUSD).toBeNull();
    expect(response.body.data.rates.CUSD).toBeNull();
    expect(response.body.data.sources.cUSD).toMatchObject({
      rate: null,
      source: 'unavailable',
      confidence: 'none',
      availability: 'unavailable',
    });
    expect(response.body.data.errors.cUSD).toContain('unavailable');
    expect(response.body.data.rates.USDC).toBeNull();
    expect(response.body.data.rates.USDT).toBeNull();
    expect(response.body.data.sources.USDC).toMatchObject({
      rate: null,
      source: 'unavailable',
      availability: 'unavailable',
    });
  });

  it('uses strict stablecoin observations instead of assumed USD pegs', async () => {
    const observedAt = new Date();
    mocks.getValuationPrices.mockResolvedValue(new Map([[
      'USDC',
      {
        priceUsd: 0.998,
        sourcesUsed: [{ source: 'chainlink' }, { source: 'ccxt' }],
        confidence: 'high',
        asOf: observedAt,
      },
    ]]));

    const response = await request(app)
      .get('/api/v1/wallets/inflows/rates')
      .timeout({ response: 5000, deadline: 10000 });

    expect(response.status).toBe(200);
    expect(response.body.data.rates.USDC).toBe(0.998);
    expect(response.body.data.rates.USDT).toBeNull();
    expect(response.body.data.sources.USDC).toMatchObject({
      rate: 0.998,
      kind: 'usd_per_token',
      availability: 'available',
    });
  });
});
