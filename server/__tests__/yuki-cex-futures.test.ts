import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockAuthorizeAndPrepare,
  mockTransitionOperation,
  mockSetLeverageForCredential,
  mockPlaceMarketOrderForCredential,
  mockClosePosition,
  mockUpsertPosition,
  mockGetTrackedPositionRisk,
  mockCalculatePositionSize,
  mockLockRelease,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockAuthorizeAndPrepare: vi.fn(),
  mockTransitionOperation: vi.fn(),
  mockSetLeverageForCredential: vi.fn(),
  mockPlaceMarketOrderForCredential: vi.fn(),
  mockClosePosition: vi.fn(),
  mockUpsertPosition: vi.fn(),
  mockGetTrackedPositionRisk: vi.fn(),
  mockCalculatePositionSize: vi.fn(),
  mockLockRelease: vi.fn().mockResolvedValue(undefined),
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

vi.mock('../services/execution/executionPolicyService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/execution/executionPolicyService')>();
  return {
    ...actual,
    executionPolicyService: {
      authorizeAndPrepare: mockAuthorizeAndPrepare,
    },
  };
});

vi.mock('../services/financialOperationService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/financialOperationService')>();
  return {
    ...actual,
    FinancialOperationService: class {
      transitionOperation = mockTransitionOperation;
    },
  };
});

vi.mock('../services/ccxtService', () => ({
  ccxtService: {
    setLeverageForCredential: mockSetLeverageForCredential,
    placeMarketOrderForCredential: mockPlaceMarketOrderForCredential,
    healthCheck: vi.fn().mockResolvedValue({ status: 'ok' }),
  },
}));

vi.mock('../repositories/futuresPositionRepository', () => ({
  futuresPositionRepository: {
    upsertPosition: mockUpsertPosition,
    closePosition: mockClosePosition,
    recordMarkPrice: vi.fn(),
  },
}));

vi.mock('../services/futuresMarketSupport', () => ({
  futuresMarketSupport: {
    getTrackedPositionRisk: mockGetTrackedPositionRisk,
    calculatePositionSize: mockCalculatePositionSize,
  },
}));

vi.mock('../services/cexRiskService', () => ({
  CexRiskError: class CexRiskError extends Error {
    statusCode = 403;
    code = 'RISK_LIMIT_EXCEEDED';
  },
  cexRiskService: {
    enforceOrderRisk: vi.fn().mockResolvedValue({ allowed: true, notionalUsd: 100 }),
  },
}));

import { generateTokens } from '../auth';
import exchangeAccountsRouter from '../routes/v1/yuki/exchanges';

const CRED_ID = '11111111-1111-4111-8111-111111111111';
const POS_ID = '22222222-2222-4222-8222-222222222222';

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/exchanges/accounts', exchangeAccountsRouter);
  return app;
}

describe('CEX Futures & Position Management Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransitionOperation.mockResolvedValue({ id: 'op-fut-1', status: 'settled' });
    mockAuthorizeAndPrepare.mockResolvedValue({
      financialOperationId: 'op-fut-1',
      intentDigest: 'b'.repeat(64),
      notionalUSD: 1000,
      lockHandle: { key: 'lock:cex', token: 'tok', release: mockLockRelease },
      policySnapshot: {},
    });
  });

  it('opens a futures position with per-credential leverage, ExecutionPolicyService, and position upsert', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ is_advanced_mode: true }] })
      .mockResolvedValueOnce({ rows: [{ exchange: 'binance' }] });
    mockSetLeverageForCredential.mockResolvedValueOnce({ success: true });
    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({
      orderId: 'fut-ord-1',
      status: 'closed',
      average: 50000,
      filled: 0.1,
      fee: 2,
    });
    mockUpsertPosition.mockResolvedValueOnce({});

    const app = buildApp();
    const res = await request(app)
      .post(`/exchanges/accounts/${CRED_ID}/futures`)
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        symbol: 'BTC/USDT',
        side: 'long',
        amount: 0.1,
        leverage: 5,
      });

    expect(res.status).toBe(200);
    expect(mockSetLeverageForCredential).toHaveBeenCalledWith(CRED_ID, 'user-1', 5, 'BTC/USDT');
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      CRED_ID,
      'user-1',
      'BTC/USDT',
      'buy',
      0.1,
      'op-fut-1'
    );
    expect(mockUpsertPosition).toHaveBeenCalledTimes(1);
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
  });

  it('closes a futures position and computes realizedPnl from entry, exit, size, and fee', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery.mockResolvedValueOnce({
      rows: [
        {
          exchange: 'binance',
          symbol: 'BTC/USDT',
          side: 'long',
          amount: 2,
          entry_price: 100,
        },
      ],
    });
    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({
      orderId: 'close-ord-1',
      status: 'closed',
      average: 115,
      fee: 3,
    });
    mockClosePosition.mockResolvedValueOnce({});

    const app = buildApp();
    const res = await request(app)
      .post(`/exchanges/accounts/${CRED_ID}/futures/close`)
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        positionId: POS_ID,
        closePercent: 100,
      });

    expect(res.status).toBe(200);
    // (115 - 100) * 2 * (+1) - 3 = 27
    expect(mockClosePosition).toHaveBeenCalledWith(POS_ID, 'user-1', 27);
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
  });

  it('adjusts leverage via setLeverageForCredential and updates futures_positions', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: POS_ID, exchange: 'binance', symbol: 'BTC/USDT' }] })
      .mockResolvedValueOnce({ rows: [] });
    mockSetLeverageForCredential.mockResolvedValueOnce({ success: true });

    const app = buildApp();
    const res = await request(app)
      .post(`/exchanges/accounts/${CRED_ID}/futures/leverage`)
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ positionId: POS_ID, leverage: 10 });

    expect(res.status).toBe(200);
    expect(mockSetLeverageForCredential).toHaveBeenCalledWith(CRED_ID, 'user-1', 10, 'BTC/USDT');
    expect(res.body.data.leverage).toBe(10);
  });

  it('serves position risk snapshots and ATR position sizing via futuresMarketSupport', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ exchange: 'binance' }] });
    mockGetTrackedPositionRisk.mockResolvedValueOnce([{ position: { symbol: 'BTC/USDT' } }]);
    mockCalculatePositionSize.mockReturnValueOnce({ accepted: true, quantity: 0.5 });

    const app = buildApp();
    const riskRes = await request(app)
      .get(`/exchanges/accounts/${CRED_ID}/positions/risk`)
      .set('Authorization', `Bearer ${accessToken}`);
    expect(riskRes.status).toBe(200);
    expect(mockGetTrackedPositionRisk).toHaveBeenCalledWith(CRED_ID, 'user-1', 'binance');

    const sizeRes = await request(app)
      .post(`/exchanges/accounts/${CRED_ID}/positions/size`)
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        equity: 10000,
        riskPercent: 1,
        atr: 200,
        atrMultiplier: 2,
        side: 'long',
        entryPrice: 50000,
        liquidationPrice: 48000,
      });
    expect(sizeRes.status).toBe(200);
    expect(sizeRes.body.data.accepted).toBe(true);
  });
});
