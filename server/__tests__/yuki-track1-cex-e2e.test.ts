import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockPlaceMarketOrderForCredential,
  mockPlaceLimitOrderForCredential,
  mockPlaceStopOrderForCredential,
  mockPlaceStopOrderGlobal,
  mockCancelOrderForCredential,
  mockFetchOpenOrdersForCredential,
  mockGetBalancesForCredential,
  mockFetchOpenPositionsForCredential,
  mockGetPrice,
  mockGetValuationPrices,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockPlaceMarketOrderForCredential: vi.fn(),
  mockPlaceLimitOrderForCredential: vi.fn(),
  mockPlaceStopOrderForCredential: vi.fn(),
  mockPlaceStopOrderGlobal: vi.fn(),
  mockCancelOrderForCredential: vi.fn(),
  mockFetchOpenOrdersForCredential: vi.fn(),
  mockGetBalancesForCredential: vi.fn(),
  mockFetchOpenPositionsForCredential: vi.fn(),
  mockGetPrice: vi.fn(),
  mockGetValuationPrices: vi.fn(),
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

vi.mock('../services/ccxtService', () => {
  const svc = {
    placeMarketOrderForCredential: mockPlaceMarketOrderForCredential,
    placeLimitOrderForCredential: mockPlaceLimitOrderForCredential,
    placeStopOrderForCredential: mockPlaceStopOrderForCredential,
    placeStopOrder: mockPlaceStopOrderGlobal,
    cancelOrderForCredential: mockCancelOrderForCredential,
    fetchOpenOrdersForCredential: mockFetchOpenOrdersForCredential,
    getBalancesForCredential: mockGetBalancesForCredential,
    fetchOpenPositionsForCredential: mockFetchOpenPositionsForCredential,
    getAvailableExchanges: vi.fn().mockReturnValue(['binance']),
  };
  return { default: svc, ccxtService: svc };
});

vi.mock('../services/priceOracle', () => ({
  priceOracle: {
    getPrice: mockGetPrice,
    getValuationPrices: mockGetValuationPrices,
  },
}));

import { generateTokens } from '../auth';
import exchangesRouter from '../routes/v1/yuki/exchanges';
import ordersRouter from '../routes/v1/yuki/orders';
import portfolioRouter from '../routes/v1/yuki/portfolio';
import riskRouter from '../routes/v1/yuki/risk';
import { advancedOrderMonitor } from '../services/advancedOrderMonitor';
import { yukiAlgoWorker } from '../workers/yukiAlgoWorker';

describe('YUKI Track 1 CEX E2E (Picks 1-3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPoolQuery.mockReset();
    mockGetPrice.mockResolvedValue({ priceUsd: 2 });
    mockGetValuationPrices.mockResolvedValue(new Map([['CELO', { priceUsd: 2 }], ['USDC', { priceUsd: 1 }]]));
  });

  it('Pick 1: places, lists, and cancels per-credential spot orders and uses per-credential stop-loss', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/exchanges/accounts', exchangesRouter);
    app.use('/orders', ordersRouter);

    // 1) POST /exchanges/accounts/:id/orders (spot market order)
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] }) // credential check
      .mockResolvedValueOnce({ rows: [] }) // ensureRiskSettingsTable DDL
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings -> default
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }); // 24h volume

    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({
      success: true,
      orderId: 'ex-ord-1',
      symbol: 'CELO/USDC',
      side: 'buy',
      amount: 10,
      status: 'closed',
    });

    const placeRes = await request(app)
      .post('/exchanges/accounts/cred-1/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .set('Idempotency-Key', 'idem-spot-1')
      .send({ symbol: 'CELO/USDC', side: 'buy', type: 'market', amount: 10 });

    expect(placeRes.status).toBe(200);
    expect(placeRes.body.data.orderId).toBe('ex-ord-1');
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      'cred-1',
      'user-1',
      'CELO/USDC',
      'buy',
      10,
      'idem-spot-1'
    );

    // 2) GET /exchanges/accounts/:id/orders
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] });
    mockFetchOpenOrdersForCredential.mockResolvedValueOnce([{ id: 'ex-ord-2', symbol: 'CELO/USDC', status: 'open' }]);
    const listRes = await request(app)
      .get('/exchanges/accounts/cred-1/orders?symbol=CELO/USDC')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    // 3) DELETE /exchanges/accounts/:id/orders/:orderId
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] });
    mockCancelOrderForCredential.mockResolvedValueOnce({ success: true, orderId: 'ex-ord-2', status: 'canceled' });
    const delRes = await request(app)
      .delete('/exchanges/accounts/cred-1/orders/ex-ord-2?symbol=CELO/USDC')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1');
    expect(delRes.status).toBe(200);
    expect(mockCancelOrderForCredential).toHaveBeenCalledWith('cred-1', 'user-1', 'ex-ord-2', 'CELO/USDC');

    // 4) POST /orders/stop-loss uses placeStopOrderForCredential (never global placeStopOrder)
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }) // 24h volume
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1' }] }) // cred lookup
      .mockResolvedValueOnce({ rows: [] }) // ensureAdvancedOrdersTable
      .mockResolvedValueOnce({ rows: [] }) // index 1
      .mockResolvedValueOnce({ rows: [] }) // index 2
      .mockResolvedValueOnce({ rows: [{ id: 'adv-1', user_id: 'user-1', order_type: 'stop-loss', status: 'placed' }] });

    mockPlaceStopOrderForCredential.mockResolvedValueOnce({ success: true, orderId: 'ex-stop-1', status: 'open' });

    const stopRes = await request(app)
      .post('/orders/stop-loss')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ exchange: 'binance', symbol: 'CELO/USDC', side: 'sell', amount: 5, stopPrice: 1.5, type: 'stop-loss' });

    expect(stopRes.status).toBe(200);
    expect(mockPlaceStopOrderForCredential).toHaveBeenCalled();
    expect(mockPlaceStopOrderGlobal).not.toHaveBeenCalled();
  });

  it('Pick 2: executes triggered advanced orders and due TWAP algo jobs via per-credential CCXT', async () => {
    // AdvancedOrderMonitor.executeOrder
    mockPoolQuery
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'adv-99' }] }) // claim
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }) // 24h vol
      .mockResolvedValueOnce({ rows: [] }); // update filled

    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({ success: true, orderId: 'ex-adv-99', cost: 20 });

    await (advancedOrderMonitor as any).executeOrder(
      {
        id: 'adv-99',
        user_id: 'user-1',
        symbol: 'CELO/USDC',
        side: 'sell',
        amount: '10',
        exchange: 'binance',
        metadata: { credentialId: 'cred-1' },
      },
      2
    );

    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      'cred-1',
      'user-1',
      'CELO/USDC',
      'sell',
      10,
      'adv:adv-99'
    );

    // YukiAlgoWorker.runOnce
    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'algo-1',
            user_id: 'user-1',
            symbol: 'CELO/USDC',
            side: 'buy',
            amount: '4',
            metadata: { credentialId: 'cred-1' },
          },
        ],
      }) // due jobs
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1' }] }) // credential ownership
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'algo-1' }] }) // claim
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({ rows: [{ daily_vol: 0 }] }) // 24h vol
      .mockResolvedValueOnce({ rows: [] }); // update completed

    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({ success: true, orderId: 'ex-algo-1', cost: 8 });

    const stats = await yukiAlgoWorker.runOnce();
    expect(stats).toEqual({ scanned: 1, executed: 1, failed: 0 });
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      'cred-1',
      'user-1',
      'CELO/USDC',
      'buy',
      4,
      'algo:algo-1'
    );
  });

  it('Pick 3: aggregates real CEX portfolio and enforces DB-persisted kill switch', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/portfolio', portfolioRouter);
    app.use('/risk', riskRouter);
    app.use('/exchanges/accounts', exchangesRouter);

    // GET /portfolio
    mockPoolQuery.mockResolvedValueOnce({
      rows: [{ id: 'cred-1', exchange: 'binance', label: 'Main', is_sandbox: false }],
    });
    mockGetBalancesForCredential.mockResolvedValueOnce({
      CELO: { free: 10, used: 0, total: 10 },
      USDC: { free: 30, used: 0, total: 30 },
    });
    mockFetchOpenPositionsForCredential.mockResolvedValueOnce([
      { symbol: 'CELO/USDT:USDT', unrealizedPnl: 12.5 },
    ]);

    const portRes = await request(app)
      .get('/portfolio')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(portRes.status).toBe(200);
    expect(portRes.body.data.totalValueUsd).toBe(50);
    expect(portRes.body.data.performance.unrealizedPnlUsd).toBe(12.5);
    expect(portRes.body.data.openPositions).toHaveLength(1);

    // POST /risk/kill-switch -> blocks subsequent order with 403 KILL_SWITCH_ACTIVE
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [] }) // getRiskSettings
      .mockResolvedValueOnce({
        rows: [
          {
            user_id: 'user-1',
            max_drawdown_pct: 15,
            max_leverage: 3,
            max_single_order_usd: 25000,
            max_daily_volume_usd: 100000,
            allowed_assets: [],
            auto_stop_loss_enabled: true,
            auto_stop_loss_pct: 5,
            kill_switch_active: true,
            updated_at: new Date(),
          },
        ],
      });

    const ksRes = await request(app)
      .post('/risk/kill-switch')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ active: true });
    expect(ksRes.status).toBe(200);
    expect(ksRes.body.data.killSwitchActive).toBe(true);

    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] }) // cred lookup
      .mockResolvedValueOnce({
        rows: [
          {
            user_id: 'user-1',
            max_drawdown_pct: 15,
            max_leverage: 3,
            max_single_order_usd: 25000,
            max_daily_volume_usd: 100000,
            allowed_assets: [],
            auto_stop_loss_enabled: true,
            auto_stop_loss_pct: 5,
            kill_switch_active: true,
            updated_at: new Date(),
          },
        ],
      });

    const blockedOrder = await request(app)
      .post('/exchanges/accounts/cred-1/orders')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ symbol: 'CELO/USDC', side: 'buy', type: 'market', amount: 1 });
    expect(blockedOrder.status).toBe(403);
    expect(blockedOrder.body.code).toBe('KILL_SWITCH_ACTIVE');
  });
});
