import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
// @ts-ignore
import request from 'supertest';

const mocks = vi.hoisted(() => ({
  getUniverse: vi.fn(),
  getStats: vi.fn(),
  buildUniverse: vi.fn(),
  getAvailableExchanges: vi.fn(),
}));

vi.mock('../../../auth', () => ({
  isAuthenticated: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../utils/logger', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock('../../../db', () => ({ pool: {} }));
vi.mock('../../../services/ccxtService', () => ({
  ccxtService: { getAvailableExchanges: mocks.getAvailableExchanges },
}));
vi.mock('../../../services/marketUniverseBuilder', () => ({
  marketUniverseBuilder: {
    getUniverse: mocks.getUniverse,
    getStats: mocks.getStats,
    buildUniverse: mocks.buildUniverse,
  },
}));
vi.mock('../../../services/priceOracle', () => ({ priceOracle: {} }));
vi.mock('../../../services/dexRoutingService', () => ({ dexService: {} }));
vi.mock('../../../services/orderRouter', () => ({ orderRouter: {} }));
vi.mock('../../../services/unifiedStatsUpdater', () => ({ unifiedStatsUpdater: {} }));
vi.mock('../../../services/unifiedStatsCache', () => ({ VenueStatsCache: class {} }));
vi.mock('../../../services/redis', () => ({ redis: {} }));
vi.mock('../../../services/strategyDashboardService', () => ({ strategyDashboardService: {} }));

import marketRouter from './market';

const app = express();
app.use('/api/v1/yuki/market', marketRouter);

const assets = [
  {
    symbol: 'BTC',
    availableOn: ['binance', 'kraken'],
    quoteCurrencies: ['USDT', 'USD'],
    arbitrageEligible: true,
    coingeckoId: 'bitcoin',
    dexAddressMapped: true,
    dexMarkets: [{
      chain: 'ethereum',
      tokenAddress: '0xbtc',
      pairCount: 2,
      dexes: ['uniswap-v3'],
      liquidityUsd: 500000,
      volume24h: 125000,
    }],
  },
  {
    symbol: 'ETH',
    availableOn: ['binance'],
    quoteCurrencies: ['USDT'],
    arbitrageEligible: false,
    chain: 'ethereum',
  },
  {
    symbol: 'SOL',
    availableOn: ['binance', 'okx'],
    quoteCurrencies: ['USDT'],
    arbitrageEligible: true,
  },
];

describe('GET /api/v1/yuki/market/universe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUniverse.mockReturnValue(assets);
    mocks.getStats.mockReturnValue({
      total: 3,
      arbitrageEligible: 2,
      singleExchange: 1,
      withMetadata: 1,
      withDexMarkets: 1,
    });
    mocks.getAvailableExchanges.mockReturnValue(['binance', 'kraken', 'okx']);
  });

  it('paginates the cached universe without fetching tickers', async () => {
    const response = await request(app).get('/api/v1/yuki/market/universe?page=2&pageSize=1');

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({
      total: 3,
      page: 2,
      pageSize: 1,
      stats: { total: 3, arbitrageEligible: 2, singleExchange: 1 },
    });
    expect(response.body.data.assets.map((asset: { symbol: string }) => asset.symbol)).toEqual(['ETH']);
    expect(mocks.buildUniverse).not.toHaveBeenCalled();
  });

  it('filters by symbol, exchange, and coverage', async () => {
    const response = await request(app)
      .get('/api/v1/yuki/market/universe?search=sol&exchange=okx&coverage=arbitrage');

    expect(response.status).toBe(200);
    expect(response.body.data.total).toBe(1);
    expect(response.body.data.assets[0].symbol).toBe('SOL');
  });

  it('filters assets with address-matched DEX pools', async () => {
    const response = await request(app).get('/api/v1/yuki/market/universe?coverage=dex');

    expect(response.status).toBe(200);
    expect(response.body.data.assets.map((asset: { symbol: string }) => asset.symbol)).toEqual(['BTC']);
    expect(response.body.data.assets[0].dexMarkets[0]).toMatchObject({
      chain: 'ethereum',
      pairCount: 2,
      liquidityUsd: 500000,
    });
  });

  it('builds the universe on first read and rejects invalid filters', async () => {
    mocks.getUniverse.mockReturnValueOnce([]).mockReturnValueOnce(assets);
    mocks.buildUniverse.mockResolvedValue(assets);

    const response = await request(app).get('/api/v1/yuki/market/universe?coverage=unknown');
    expect(response.status).toBe(400);

    const validResponse = await request(app).get('/api/v1/yuki/market/universe');
    expect(validResponse.status).toBe(200);
    expect(mocks.buildUniverse).toHaveBeenCalledWith(['binance', 'kraken', 'okx']);
  });
});
