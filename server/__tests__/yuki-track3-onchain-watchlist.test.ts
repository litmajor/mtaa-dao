import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockDbSelect,
  mockDbInsert,
  mockAssessSwapRisk,
  mockGetValuationPrices,
  mockCreateNotification,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockDbSelect: vi.fn(),
  mockDbInsert: vi.fn(),
  mockAssessSwapRisk: vi.fn(),
  mockGetValuationPrices: vi.fn(),
  mockCreateNotification: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: mockDbSelect, insert: mockDbInsert, transaction: vi.fn() },
  pool: { query: mockPoolQuery },
}));

vi.mock('../storage', () => ({
  db: { select: mockDbSelect, insert: mockDbInsert, transaction: vi.fn() },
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

vi.mock('../middleware/advancedModeGuard', () => ({
  default: (_req: any, _res: any, next: any) => next(),
  advancedModeGuard: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../services/swapRiskGate', () => ({
  assessSwapRisk: mockAssessSwapRisk,
}));

vi.mock('../services/priceOracle', () => ({
  priceOracle: {
    getValuationPrices: mockGetValuationPrices,
    getPrice: vi.fn().mockResolvedValue({ priceUsd: 1 }),
  },
}));

vi.mock('../notificationService', () => ({
  notificationService: { createNotification: mockCreateNotification, send: mockCreateNotification },
}));

vi.mock('../services/dexRoutingExecution', () => ({
  dexRoutingExecution: {
    executeRebalance: vi.fn(),
    estimateRebalanceCost: vi.fn(),
    getActiveExecutions: vi.fn().mockReturnValue([]),
    getExecutionStatus: vi.fn(),
    cancelRebalance: vi.fn(),
  },
}));

import { generateTokens } from '../auth';
import rebalancingRouter from '../routes/v1/yuki/rebalancing';
import executeRouter from '../routes/v1/yuki/execute';
import { watchlistAlertEvaluator } from '../services/watchlistAlertEvaluator';

describe('YUKI Track 3 Rebalancing, Non-Custodial Move & Watchlist APY/TVL', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('evaluates vault APY watchlist alert and fires notification when threshold is crossed', async () => {
    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'wl-item-1',
            watchlist_id: 'wl-1',
            item_type: 'vault',
            vault_id: 'vault-1',
            pool_id: null,
            investment_pool_id: null,
            alert_metric: 'apy',
            alert_direction: 'above',
            alert_threshold: '10',
            user_id: 'user-1',
            watchlist_name: 'Yield Watch',
          },
        ],
      }) // active vault/pool alerts
      .mockResolvedValueOnce({
        rows: [{ name: 'Celo Yield Vault', apy: 14.5, tvl: 250000 }],
      }) // vault metrics
      .mockResolvedValueOnce({ rows: [] }); // deactivate alert update

    await (watchlistAlertEvaluator as any).evaluateApyTvlAlerts();

    expect(mockCreateNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        type: 'watchlist_alert',
      })
    );
  });

  it('prepares non-custodial rebalance intents after ownership, risk gate, and valuation checks', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/rebalancing', rebalancingRouter);

    // Strategy lookup (owned by user-1)
    mockDbSelect
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'strat-1', name: 'Core Rebalance', creatorId: 'user-1' }],
          }),
        }),
      })
      .mockReturnValueOnce({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: 'strat-1', creatorId: 'user-1' }],
          }),
        }),
      });

    mockAssessSwapRisk.mockResolvedValue({ safe: true, toxicity: 5 });
    mockGetValuationPrices.mockResolvedValue(new Map([['ETH', { priceUsd: 3000, haircutPriceUsd: 2990 }]]));

    const res = await request(app)
      .post('/rebalancing/prepare')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        strategyId: 'strat-1',
        chain: 'celo',
        orders: [{ asset: 'ETH', action: 'buy', amount: 1, amountUsd: 3000, maxSlippagePercent: 0.5 }],
      });

    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('non_custodial_prepare');
    expect(res.body.preparedIntents).toHaveLength(1);
    expect(res.body.preparedIntents[0].referencePriceUsd).toBe(2990);
  });

  it('prepares unsigned native transfer in /execute/move/prepare while keeping /execute/move at 501', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/execute', executeRouter);

    const prepRes = await request(app)
      .post('/execute/move/prepare')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        walletId: '11111111-1111-4111-8111-111111111111',
        token: 'CELO',
        amount: '1.5',
        recipient: '0x1111111111111111111111111111111111111111',
        chainId: 42220,
      });

    expect(prepRes.status).toBe(200);
    expect(prepRes.body.mode).toBe('non_custodial_prepare');
    expect(prepRes.body.data.unsignedTx).toMatchObject({
      to: '0x1111111111111111111111111111111111111111',
      value: '1500000000000000000',
      data: '0x',
      chainId: 42220,
    });

    const simRes = await request(app)
      .post('/execute/move')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        token: 'CELO',
        amount: '1.5',
        recipient: '0x1111111111111111111111111111111111111111',
        chainId: 42220,
      });
    expect(simRes.status).toBe(501);
  });
});
