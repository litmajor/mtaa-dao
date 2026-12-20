import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockSendTelegramMessage,
  mockGetUserPositions,
  mockGetTransactionReceipt,
  mockGetBlockNumber,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockSendTelegramMessage: vi.fn(),
  mockGetUserPositions: vi.fn(),
  mockGetTransactionReceipt: vi.fn(),
  mockGetBlockNumber: vi.fn(),
}));

vi.mock('../db', () => ({
  db: {
    select: vi.fn(),
    insert: vi.fn(),
    transaction: vi.fn(),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })) })),
  },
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

vi.mock('../services/telegram', () => ({
  sendTelegramMessage: mockSendTelegramMessage,
}));

vi.mock('../services/lendingService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/lendingService')>();
  return {
    ...actual,
    lendingService: {
      ...actual.lendingService,
      getUserPositions: mockGetUserPositions,
    },
  };
});

vi.mock('../services/multiChainProvider', () => ({
  getMultiChainProvider: () => ({
    getProvider: vi.fn(() => ({})),
    getTransactionReceipt: mockGetTransactionReceipt,
    getBlockNumber: mockGetBlockNumber,
  }),
}));

import { generateTokens } from '../auth';
import lendingRouter from '../routes/v1/yuki/lending';
import { getBridgeIntegration } from '../services/bridgeIntegration';
import { LayerZeroRouterBridge, ROUTER_DEPLOYMENTS } from '../services/laterZeroRouterBridge';

describe('YUKI Step 3: Non-Custodial Bridge Finality & Lending Health Alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendTelegramMessage.mockResolvedValue(true);
  });

  it('sends instant Telegram alert when Aave/Moola Health Factor approaches liquidation', async () => {
    mockPoolQuery.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT telegram_chat_id FROM users')) {
        return { rows: [{ telegram_chat_id: '987654321' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    mockGetUserPositions.mockResolvedValueOnce({
      userAddress: '0x1111111111111111111111111111111111111111',
      aave: [
        {
          chain: 'base',
          totalCollateralUsd: 5000,
          totalDebtUsd: 4200,
          availableBorrowsUsd: 100,
          healthFactor: 1.09,
        },
      ],
      moola: null,
      lowestHealthFactor: 1.09,
    });

    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/yuki/lending', lendingRouter);

    const { accessToken } = generateTokens({ sub: 'user-hf-1', role: 'user' });
    const res = await request(app)
      .post('/api/v1/yuki/lending/health-alerts/check')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        walletAddress: '0x1111111111111111111111111111111111111111',
        chains: ['base', 'celo'],
      });

    expect(res.status).toBe(200);
    expect(res.body.data.alertsSent).toBe(1);
    expect(res.body.data.positions[0].severity).toBe('critical');
    expect(mockSendTelegramMessage).toHaveBeenCalledTimes(1);
    expect(String(mockSendTelegramMessage.mock.calls[0][1])).toContain('CRITICAL LENDING LIQUIDATION RISK');
  });

  it('prepares non-custodial LayerZero bridge calldata and separates source_confirmed from destination DELIVERED finality', async () => {
    ROUTER_DEPLOYMENTS.base = '0x2222222222222222222222222222222222222222';

    const bridge = new LayerZeroRouterBridge();
    const prepared = await bridge.prepareBridge({
      sourceChain: 'base',
      targetChain: 'celo',
      token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
      amount: '1000000',
      recipientAddress: '0x1111111111111111111111111111111111111111',
      walletAddress: '0x1111111111111111111111111111111111111111',
    });

    expect(prepared.mode).toBe('non_custodial_prepare');
    expect(prepared.destinationEid).toBe(30125);
    expect(prepared.approveTx.data).toMatch(/^0x095ea7b3/);
    expect(prepared.actionTx.to).toBe('0x2222222222222222222222222222222222222222');
    expect(prepared.actionTx.data).toMatch(/^0x[a-fA-F0-9]+$/);

    mockGetTransactionReceipt.mockResolvedValue({ blockNumber: 100 });
    mockGetBlockNumber.mockResolvedValue(120);

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ status: { name: 'INFLIGHT' } }] }),
    } as Response);

    const integration = getBridgeIntegration();
    const inFlightStatus = await integration.checkStatus('layerzero', '0x' + 'a'.repeat(64), 'base', 'celo');
    expect(inFlightStatus.status).toBe('source_confirmed');

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [{ status: { name: 'DELIVERED' }, destination: { tx: { txHash: '0x' + 'b'.repeat(64) } } }],
      }),
    } as Response);

    const deliveredStatus = await integration.checkStatus('layerzero', '0x' + 'a'.repeat(64), 'base', 'celo');
    expect(deliveredStatus.status).toBe('completed');
    expect(deliveredStatus.destinationTxHash).toBe('0x' + 'b'.repeat(64));

    fetchSpy.mockRestore();
  });
});
