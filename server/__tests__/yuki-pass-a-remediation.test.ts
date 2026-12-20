import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockDetectToxicity,
  mockGetBalancesForCredential,
  mockGetBalances,
  mockGetPrice,
  mockComparePrices,
  mockRedisGetDel,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockDetectToxicity: vi.fn(),
  mockGetBalancesForCredential: vi.fn(),
  mockGetBalances: vi.fn(),
  mockGetPrice: vi.fn(),
  mockComparePrices: vi.fn(),
  mockRedisGetDel: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  pool: { query: mockPoolQuery },
}));

vi.mock('../storage', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  storage: { createAuditLog: vi.fn() },
}));

vi.mock('../services/tokenBlacklist', () => ({
  isTokenBlacklisted: vi.fn().mockResolvedValue(false),
  areUserTokensRevoked: vi.fn().mockResolvedValue(false),
}));

vi.mock('../services/advancedMicrostructureIndicators', () => ({
  advancedMicrostructureIndicators: {
    detectOrderBookToxicity: mockDetectToxicity,
    analyzePriceImpact: vi.fn(),
  },
}));

vi.mock('../services/ccxtService', () => {
  const service = {
    getBalancesForCredential: mockGetBalancesForCredential,
    getBalances: mockGetBalances,
    getAvailableExchanges: vi.fn().mockReturnValue(['binance']),
    clearCaches: vi.fn(),
    getCacheStats: vi.fn().mockReturnValue({}),
  };
  return {
    default: service,
    ccxtService: service,
  };
});

vi.mock('../services/priceOracle', () => ({
  priceOracle: {
    getPrice: mockGetPrice,
    getValuationPrices: vi.fn().mockResolvedValue(
      new Map([['USDC', { priceUsd: 1, haircutPriceUsd: 1 }]])
    ),
  },
}));

vi.mock('../services/redis', () => ({
  redis: {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    setex: vi.fn(),
    getClient: () => ({ getDel: mockRedisGetDel }),
  },
  redisService: {
    getStatus: vi.fn().mockReturnValue({ connected: true, usingFallback: false }),
    get: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock('../services/orderRouter', () => ({
  orderRouter: {
    comparePrices: mockComparePrices,
    simulateExecution: vi.fn(),
  },
}));

vi.mock('../middleware/advancedModeGuard', () => ({
  default: (_req: any, _res: any, next: any) => next(),
  advancedModeGuard: (_req: any, _res: any, next: any) => next(),
}));

import { generateTokens } from '../auth';
import { assessSwapRisk } from '../services/swapRiskGate';
import { pendingActionService } from '../services/pendingActionService';
import { getAccountBalancesForUserExchange } from '../services/accountBalanceService';
import routingRouter from '../routes/v1/yuki/routing';
import ordersRouter from '../routes/v1/yuki/orders';
import marketRouter from '../routes/v1/yuki/market';
import analyticsRouter from '../routes/v1/yuki/analytics';
import executeRouter from '../routes/v1/yuki/execute';

describe('YUKI Audit Pass A Remediations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('fails closed in assessSwapRisk when microstructure telemetry errors', async () => {
    mockDetectToxicity.mockRejectedValueOnce(new Error('Binance timeout'));
    const assessment = await assessSwapRisk('USDC', 'CELO', 'binance');
    expect(assessment.safe).toBe(false);
    expect(assessment.reason).toContain('fail-closed');
  });

  it('atomically consumes pending actions via Redis getDel', async () => {
    mockRedisGetDel.mockResolvedValueOnce(
      JSON.stringify({ token: 't1', userId: 'u1', actionType: 'create_proposal', payload: {}, createdAt: new Date().toISOString() })
    );
    const first = await pendingActionService.consumePendingAction('t1');
    expect(first?.token).toBe('t1');
    expect(mockRedisGetDel).toHaveBeenCalledWith('pending:action:t1');

    mockRedisGetDel.mockResolvedValueOnce(null);
    const second = await pendingActionService.consumePendingAction('t1');
    expect(second).toBeNull();
  });

  it('uses per-credential getBalancesForCredential in accountBalanceService', async () => {
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'cred-1', user_id: 'u1', exchange: 'binance' }] });
    mockGetBalancesForCredential.mockResolvedValueOnce({ USDC: { free: 100, used: 0, total: 100 } });

    const res = await getAccountBalancesForUserExchange('u1', 'cred-1');
    expect(mockGetBalancesForCredential).toHaveBeenCalledWith('cred-1', 'u1');
    expect(mockGetBalances).not.toHaveBeenCalled();
    expect(res).toMatchObject({ exchange: 'binance', totalValue: 100 });
  });

  it('coerces amount query param in /routing/compare and blocks unowned /orders/feedback', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockComparePrices.mockResolvedValueOnce({
      recommendations: [{ venue: 'cex', exchange: 'binance', price: 1, totalCost: 100, totalWithCosts: 100.1, confidence: 'high' }],
      bestRoute: { venue: 'cex', exchange: 'binance' },
      savings: 0,
      savingsPercent: 0,
      analysis: {},
    });

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/routing', routingRouter);
    app.use('/orders', ordersRouter);

    const cmpRes = await request(app)
      .get('/routing/compare?symbol=CELO/USDC&amount=100&side=buy')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(cmpRes.status).toBe(200);
    expect(mockComparePrices).toHaveBeenCalledWith(
      'CELO/USDC',
      100,
      'buy',
      ['binance', 'coinbase', 'kraken'],
      expect.objectContaining({ goal: 'cheap' })
    );

    mockPoolQuery.mockResolvedValueOnce({ rows: [] });
    const fbRes = await request(app)
      .post('/orders/feedback')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        orderId: 'other-users-order',
        exchange: 'binance',
        symbol: 'CELO/USDC',
        actualPrice: 1.0,
        expectedPrice: 1.0,
        filled: 10,
        fillTime: 100,
        success: true,
      });
    expect(fbRes.status).toBe(404);
  });

  it('reads priceUsd in /market/prices, gates /analytics/cache/clear to admins, and requires PIN on /execute/bridge', async () => {
    const { accessToken: userToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const { accessToken: adminToken } = generateTokens({ sub: 'admin-1', role: 'admin', roles: ['admin'] });
    mockGetPrice.mockResolvedValueOnce({ priceUsd: 2.5, priceChange24h: 4, volume24h: 12345, source: 'coingecko', confidence: 0.99 });

    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/market', marketRouter);
    app.use('/analytics', analyticsRouter);
    app.use('/execute', executeRouter);

    const priceRes = await request(app).get('/market/prices?symbols=CELO&include_charts=true');
    expect(priceRes.status).toBe(200);
    expect(priceRes.body.data.prices.CELO.price).toBe(2.5);
    expect(priceRes.body.data.prices.CELO.chart.volume24h).toBe(12345);

    const userClear = await request(app)
      .post('/analytics/cache/clear')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1');
    expect(userClear.status).toBe(403);

    const adminClear = await request(app)
      .post('/analytics/cache/clear')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1');
    expect(adminClear.status).toBe(200);

    const bridgeNoPin = await request(app)
      .post('/execute/bridge')
      .set('Authorization', `Bearer ${userToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        walletId: '11111111-1111-4111-8111-111111111111',
        fromChain: 'celo',
        toChain: 'polygon',
        token: 'USDC',
        amount: '100',
        recipient: '0x1111111111111111111111111111111111111111',
      });
    expect(bridgeNoPin.status).toBe(401);
  });
});
