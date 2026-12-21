import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockPoolQuery,
  mockAuthorizeAndPrepare,
  mockTransitionOperation,
  mockPlaceMarketOrderForCredential,
  mockGetSwapQuote,
  mockBridgeGetSwapQuote,
  mockBridgeExecuteSwap,
  mockLockRelease,
} = vi.hoisted(() => ({
  mockPoolQuery: vi.fn(),
  mockAuthorizeAndPrepare: vi.fn(),
  mockTransitionOperation: vi.fn(),
  mockPlaceMarketOrderForCredential: vi.fn(),
  mockGetSwapQuote: vi.fn(),
  mockBridgeGetSwapQuote: vi.fn(),
  mockBridgeExecuteSwap: vi.fn(),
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
    placeMarketOrderForCredential: mockPlaceMarketOrderForCredential,
    getAvailableExchanges: vi.fn().mockReturnValue(['binance']),
  },
}));

vi.mock('../services/orderRouter', () => ({
  orderRouter: {
    simulateExecution: vi.fn(),
  },
}));

vi.mock('../services/dexRoutingService', () => ({
  dexService: {
    getSwapQuote: mockGetSwapQuote,
  },
}));

vi.mock('../services/crossChainSwapService', () => ({
  crossChainSwapService: {
    getSwapQuote: mockBridgeGetSwapQuote,
    executeSwap: mockBridgeExecuteSwap,
  },
}));

vi.mock('ethers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ethers')>();
  return {
    ...actual,
    JsonRpcProvider: class {
      async getTransactionReceipt(_txHash: string) {
        return { status: 1, blockNumber: 123 };
      }
      async getTransaction(_txHash: string) {
        return {
          chainId: 42220n,
          from: OWNER_ADDR,
        };
      }
    },
  };
});

vi.mock('../middleware/advancedModeGuard', () => ({
  default: (_req: any, _res: any, next: any) => next(),
  advancedModeGuard: (_req: any, _res: any, next: any) => next(),
}));

vi.mock('../middleware/rateLimiting', () => ({
  createRateLimiter: () => (_req: any, _res: any, next: any) => next(),
}));

import { generateTokens } from '../auth';
import routingRouter from '../routes/v1/yuki/routing';
import dexRouter from '../routes/v1/yuki/dex';
import executeRouter from '../routes/v1/yuki/execute';
import bridgeRouter from '../routes/v1/yuki/bridge';

const OWNER_ADDR = '0x1111111111111111111111111111111111111111';

function buildApp() {
  const app = express();
  app.use(cookieParser());
  app.use(express.json());
  app.use('/routing', routingRouter);
  app.use('/dex', dexRouter);
  app.use('/execute', executeRouter);
  app.use('/bridge', bridgeRouter);
  return app;
}

describe('Phase 2 Execution Surface Migration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTransitionOperation.mockResolvedValue({ id: 'op-123', status: 'settlement_pending' });
    mockAuthorizeAndPrepare.mockResolvedValue({
      financialOperationId: 'op-123',
      intentDigest: 'a'.repeat(64),
      notionalUSD: 100,
      lockHandle: { key: 'lock:1', token: 'tok', release: mockLockRelease },
      policySnapshot: {},
    });
  });

  it('routes /routing/execute CEX orders through ExecutionPolicyService and per-credential CCXT without blind retries', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery
      .mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] })
      .mockResolvedValueOnce({ rows: [] });
    mockPlaceMarketOrderForCredential.mockResolvedValueOnce({
      orderId: 'exch-ord-1',
      status: 'closed',
      filled: 10,
      average: 1.0,
      fee: 0.01,
    });

    const app = buildApp();
    const res = await request(app)
      .post('/routing/execute')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        symbol: 'CELO/USDC',
        amount: 10,
        venue: 'cex',
        side: 'buy',
        exchangeId: 'cred-1',
        predictBefore: false,
      });

    expect(res.status).toBe(200);
    expect(res.body.data.financialOperationId).toBe('op-123');
    expect(mockAuthorizeAndPrepare).toHaveBeenCalledTimes(1);
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledTimes(1);
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledWith(
      'cred-1',
      'user-1',
      'CELO/USDC',
      'buy',
      10,
      'op-123'
    );
    expect(mockTransitionOperation).toHaveBeenCalledWith(
      'op-123',
      'settled',
      expect.objectContaining({ externalReference: 'exch-ord-1' })
    );
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
  });

  it('marks /routing/execute as reconciliation_required and releases lock on exchange error', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockPoolQuery.mockResolvedValueOnce({ rows: [{ id: 'cred-1', exchange: 'binance' }] });
    mockPlaceMarketOrderForCredential.mockRejectedValueOnce(new Error('ETIMEDOUT'));

    const app = buildApp();
    const res = await request(app)
      .post('/routing/execute')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        symbol: 'CELO/USDC',
        amount: 10,
        venue: 'cex',
        side: 'buy',
        exchangeId: 'cred-1',
        predictBefore: false,
      });

    expect(res.status).toBe(502);
    expect(mockPlaceMarketOrderForCredential).toHaveBeenCalledTimes(1);
    expect(mockTransitionOperation).toHaveBeenCalledWith(
      'op-123',
      'reconciliation_required',
      expect.any(Object)
    );
    expect(mockLockRelease).toHaveBeenCalledTimes(1);
  });

  it('prepares and confirms non-custodial DEX swaps and blocks /execute/swap with 501', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    mockGetSwapQuote.mockResolvedValueOnce({ estimatedAmountOut: 99.5, exchangeRate: 0.995 });

    const app = buildApp();
    const prepRes = await request(app)
      .post('/dex/swap/prepare')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .set('x-wallet-session', 'ws-1')
      .send({
        walletId: 'wallet-1',
        walletAddress: OWNER_ADDR,
        chainId: 42220,
        fromAsset: 'cUSD',
        toAsset: 'CELO',
        amountIn: '100',
        recipientAddress: OWNER_ADDR,
        slippageBps: 50,
      });

    expect(prepRes.status).toBe(200);
    expect(prepRes.body.data.signingMode).toBe('client_wallet');
    expect(prepRes.body.data.financialOperationId).toBe('op-123');
    expect(mockLockRelease).toHaveBeenCalledTimes(1);

    mockPoolQuery
      .mockResolvedValueOnce({
        rows: [{
          id: '11111111-1111-4111-8111-111111111111',
          destination_domain: 'dex_swap',
          status: 'authorized',
          external_reference: null,
        }],
      })
      .mockResolvedValueOnce({
        rows: [{
          actor: 'user-1',
          details: {
            intentScope: {
              type: 'personal_wallet',
              address: OWNER_ADDR,
              chainId: 42220,
            },
            intentParams: {
              chainId: 42220,
              tokenIn: 'cUSD',
              tokenOut: 'CELO',
              amountIn: '100',
              recipientAddress: OWNER_ADDR,
            },
          },
        }],
      })
      .mockResolvedValueOnce({ rows: [] });

    const confRes = await request(app)
      .post('/dex/swap/confirm')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        financialOperationId: '11111111-1111-4111-8111-111111111111',
        txHash: '0x' + 'a'.repeat(64),
      });
    expect([409, 400]).toContain(confRes.status);

    const legacySwapRes = await request(app)
      .post('/execute/swap')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ walletId: 'w1', fromToken: 'cUSD', toToken: 'CELO', amount: '10' });
    expect(legacySwapRes.status).toBe(501);
    expect(legacySwapRes.body.code).toBe('NON_CUSTODIAL_FLOW_REQUIRED');
  });

  it('blocks /bridge/swap platform-wallet execution even with a valid server-side quote', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const serverQuote = {
      fromChain: 'celo',
      toChain: 'polygon',
      fromToken: 'USDC',
      toToken: 'USDC',
      fromAmount: '100',
      estimatedToAmount: '98.5',
      exchangeRate: 0.985,
      priceImpact: 0.2,
      estimatedGas: '0.01',
      route: ['celo', 'polygon'],
      bridgeFee: '1.5',
      slippageTolerance: 1.0,
    };
    mockBridgeGetSwapQuote.mockResolvedValueOnce(serverQuote);
    mockBridgeExecuteSwap.mockResolvedValueOnce({ swapId: 'swap-1', status: 'initiated' });

    const app = buildApp();
    const res = await request(app)
      .post('/bridge/swap')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        userAddress: OWNER_ADDR,
        quote: {
          ...serverQuote,
          estimatedToAmount: '999999', // Tampered client quote
          exchangeRate: 9999,
          bridgeFee: '0',
        },
      });

    expect(res.status).toBe(403);
    expect(mockBridgeGetSwapQuote).not.toHaveBeenCalled();
    expect(mockBridgeExecuteSwap).not.toHaveBeenCalled();
  });
});
