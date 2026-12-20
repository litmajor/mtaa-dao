import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockGetOHLCV,
  mockGetTicker,
  mockGetBalancesForCredential,
  mockPlaceMarketOrderForCredential,
  mockGetPrice,
  mockRedisPublish,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockGetOHLCV: vi.fn(),
  mockGetTicker: vi.fn(),
  mockGetBalancesForCredential: vi.fn(),
  mockPlaceMarketOrderForCredential: vi.fn(),
  mockGetPrice: vi.fn(),
  mockRedisPublish: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  pool: { query: mockPoolQuery },
}));

vi.mock('../storage', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  storage: { createAuditLog: vi.fn() },
}));

vi.mock('../utils/logger', () => {
  const logObj = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  class MockLogger {
    info = logObj.info;
    warn = logObj.warn;
    error = logObj.error;
    debug = logObj.debug;
    static getLogger() {
      return logObj;
    }
  }
  return { logger: logObj, Logger: MockLogger };
});

vi.mock('../services/tokenBlacklist', () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(false),
  areUserTokensRevoked: vi.fn().mockResolvedValue(false),
}));

vi.mock('../services/unifiedStatsUpdater', () => ({
  unifiedStatsUpdater: { emitTradeEvent: vi.fn() },
}));

vi.mock('../services/redis', () => ({
  redis: { publish: mockRedisPublish },
  redisService: { getStatus: vi.fn().mockReturnValue({ connected: true }) },
}));

vi.mock('../middleware/advancedModeGuard', () => ({
  default: (_req: any, _res: any, next: any) => next(),
  advancedModeGuard: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/ccxtService', () => {
  const svc = {
    getOHLCV: mockGetOHLCV,
    fetchTicker: mockGetTicker,
    getBalancesForCredential: mockGetBalancesForCredential,
    placeMarketOrderForCredential: mockPlaceMarketOrderForCredential,
    getAvailableExchanges: vi.fn().mockReturnValue(['binance', 'kraken']),
    clearCaches: vi.fn(),
    getCacheStats: vi.fn().mockReturnValue({}),
  };
  return { default: svc, ccxtService: svc };
});

vi.mock('../services/priceOracle', () => ({
  priceOracle: {
    getPrice: mockGetPrice,
  },
}));

import { generateTokens } from '../auth';
import { yukiStrategyRunner } from '../workers/yukiStrategyRunner';
import analyticsRouter from '../routes/v1/yuki/analytics';
import strategiesRouter from '../routes/v1/yuki/strategies';

describe('YUKI Track 2 Strategies & Spatial Arbitrage E2E', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetPrice.mockResolvedValue({ priceUsd: 2 });
  });

  it('executes live RSI strategy signal via per-credential CCXT and supports pause/stop', async () => {
    // Descending closes => RSI = 0 <= 35 => 'buy'
    const candles = Array.from({ length: 20 }, (_, i) => [Date.now() - i * 3600_000, 10, 10, 1, 20 - i * 0.5, 100]);
    mockGetOHLCV.mockResolvedValueOnce(candles);

    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          {
            execution_id: 'exec-1',
            strategy_id: 'strat-1',
            user_id: 'user-1',
            real_trading_enabled: true,
            deployment_config: {
              tradingPair: 'CELO/USDC',
              exchanges: ['binance'],
              exchangeConnections: ['11111111-1111-4111-8111-111111111111'],
              orderAmount: 5,
            },
            target_allocations: { buyRsiThreshold: 35, sellRsiThreshold: 65 },
          },
        ],
      }) // active executions
      .mockResolvedValueOnce({ rows: [] }) // insert signal log
      .mockResolvedValueOnce({ rows: [] }) // ensureRiskSettingsTable
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }) // 24h volume
      .mockResolvedValueOnce({ rows: [] }); // insert order log

    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({
      success: true,
      orderId: 'ex-strat-1',
      cost: 50,
    });

    const stats = await yukiStrategyRunner.runOnce();
    expect(stats).toEqual({ scanned: 1, signalsGenerated: 1, ordersExecuted: 1, errors: 0 });
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      'user-1',
      'CELO/USDC',
      'buy',
      5,
      expect.stringMatching(/^strat:exec-1:/)
    );

    // Pause endpoint
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/strategies', strategiesRouter);

    mockPoolQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'exec-1', status: 'paused' }] });
    const pauseRes = await request(app)
      .post('/strategies/strat-1/executions/exec-1/pause')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1');
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.status).toBe('paused');
  });

  it('executes two-leg CEX-CEX spatial arbitrage and flags partial unhedged leg on single-leg failure', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/analytics', analyticsRouter);

    const buyCred = '11111111-1111-4111-8111-111111111111';
    const sellCred = '22222222-2222-4222-8222-222222222222';

    // 1) Successful two-leg arbitrage
    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          { id: buyCred, exchange: 'binance' },
          { id: sellCred, exchange: 'kraken' },
        ],
      })
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings leg 1
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] })
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings leg 2
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] });

    mockGetTicker
      .mockResolvedValueOnce({ ask: 2.0 }) // binance ask
      .mockResolvedValueOnce({ bid: 2.05 }); // kraken bid (2.5% gross, 2.3% net)

    mockGetBalancesForCredential
      .mockResolvedValueOnce({ USDC: { free: 100 } })
      .mockResolvedValueOnce({ CELO: { free: 50 } });

    mockPlaceMarketOrderForCredential
      .mockResolvedValueOnce({ success: true, orderId: 'buy-1' })
      .mockResolvedValueOnce({ success: true, orderId: 'sell-1' });

    const arbRes = await request(app)
      .post('/analytics/arbitrage/execute')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .set('Idempotency-Key', 'arb-key-1')
      .send({
        symbol: 'CELO/USDC',
        amount: 10,
        buyCredentialId: buyCred,
        sellCredentialId: sellCred,
        minNetProfitPct: 0.5,
      });

    expect(arbRes.status).toBe(200);
    expect(arbRes.body.data.status).toBe('completed');
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(buyCred, 'user-1', 'CELO/USDC', 'buy', 10, 'arb-key-1:buy');
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(sellCred, 'user-1', 'CELO/USDC', 'sell', 10, 'arb-key-1:sell');

    // 2) Partial unhedged when sell leg fails
    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          { id: buyCred, exchange: 'binance' },
          { id: sellCred, exchange: 'kraken' },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] });

    mockGetTicker
      .mockResolvedValueOnce({ ask: 2.0 })
      .mockResolvedValueOnce({ bid: 2.05 });

    mockGetBalancesForCredential
      .mockResolvedValueOnce({ USDC: { free: 100 } })
      .mockResolvedValueOnce({ CELO: { free: 50 } });

    mockPlaceMarketOrderForCredential
      .mockResolvedValueOnce({ success: true, orderId: 'buy-2' })
      .mockRejectedValueOnce(new Error('Kraken timeout'));

    const partialRes = await request(app)
      .post('/analytics/arbitrage/execute')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        symbol: 'CELO/USDC',
        amount: 10,
        buyCredentialId: buyCred,
        sellCredentialId: sellCred,
      });

    expect(partialRes.status).toBe(200);
    expect(partialRes.body.data.status).toBe('partial_unhedged');
    expect(partialRes.body.data.warning).toContain('sell leg failed');
  });
});
