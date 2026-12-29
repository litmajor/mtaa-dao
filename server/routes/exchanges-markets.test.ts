import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
// @ts-ignore
import request from 'supertest';

const ccxtMocks = vi.hoisted(() => ({
  getMarkets: vi.fn(),
  getTickerFromExchange: vi.fn(),
}));

vi.mock('../middleware/auth', () => ({
  authenticateToken: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../services/ccxtService', () => ({
  default: {
    getAvailableExchanges: () => ['binance'],
    getMarkets: ccxtMocks.getMarkets,
    getTickerFromExchange: ccxtMocks.getTickerFromExchange,
  },
}));

import exchangeRoutes from './exchanges';

const app = express();
app.use('/api/exchanges', exchangeRoutes);

describe('GET /api/exchanges/markets pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ccxtMocks.getMarkets.mockResolvedValue([
      { id: 'btcusdt', symbol: 'BTC/USDT', base: 'BTC', quote: 'USDT' },
      { id: 'ethusdt', symbol: 'ETH/USDT', base: 'ETH', quote: 'USDT' },
      { id: 'dogebtc', symbol: 'DOGE/BTC', base: 'DOGE', quote: 'BTC' },
    ]);
    ccxtMocks.getTickerFromExchange.mockResolvedValue({
      last: 100,
      bid: 99,
      ask: 101,
      volume: 12,
      quoteVolume: 1200,
      percentage: 1.5,
      timestamp: 123,
    });
  });

  it('returns only the requested page while preserving the filtered total', async () => {
    const response = await request(app)
      .get('/api/exchanges/markets?exchange=binance&page=2&pageSize=1');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      count: 1,
      total: 3,
      page: 2,
      pageSize: 1,
    });
    expect(response.body.markets[0].symbol).toBe('ETH/USDT');
    expect(ccxtMocks.getTickerFromExchange).toHaveBeenCalledTimes(1);
    expect(ccxtMocks.getTickerFromExchange).toHaveBeenCalledWith('binance', 'ETH/USDT');
  });

  it('searches symbol, base, and quote before paginating', async () => {
    const response = await request(app)
      .get('/api/exchanges/markets?exchange=binance&search=usdt&pageSize=10');

    expect(response.status).toBe(200);
    expect(response.body.total).toBe(2);
    expect(response.body.markets.map((market: { symbol: string }) => market.symbol)).toEqual([
      'BTC/USDT',
      'ETH/USDT',
    ]);
  });
});
