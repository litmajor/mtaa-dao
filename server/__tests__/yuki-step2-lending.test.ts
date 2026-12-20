import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetAaveMarkets } = vi.hoisted(() => ({
  mockGetAaveMarkets: vi.fn(),
}));

vi.mock('../db', () => ({
  db: { select: vi.fn(), insert: vi.fn(), transaction: vi.fn() },
  pool: { query: vi.fn() },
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

vi.mock('../api/aaveDataService', () => ({
  getMarkets: mockGetAaveMarkets,
}));

import { generateTokens } from '../auth';
import lendingRouter from '../routes/v1/yuki/lending';

describe('YUKI Step 2: Unified Lending (Aave V3, Moola, Morpho Blue, Euler V2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAaveMarkets.mockResolvedValue({
      markets: [
        {
          asset: 'USDC',
          tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          decimals: 6,
          supplyRateApr: 4.5,
          borrowRateApr: 6.2,
          availableLiquidity: '40000000000',
          utilizationRate: 60,
          isActive: true,
          isFrozen: false,
        },
      ],
    });
  });

  function createApp() {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/yuki/lending', lendingRouter);
    return app;
  }

  it('lists unified lending markets across aave_v3, moola, morpho_blue, and euler_v2 including base and celo', async () => {
    const app = createApp();

    const allRes = await request(app).get('/api/v1/yuki/lending/markets');
    expect(allRes.status).toBe(200);
    expect(allRes.body.success).toBe(true);

    const markets = allRes.body.data.markets as Array<{ protocol: string; chain: string; asset: string }>;
    const protocols = new Set(markets.map((m) => m.protocol));
    expect(protocols.has('aave_v3')).toBe(true);
    expect(protocols.has('moola')).toBe(true);
    expect(protocols.has('morpho_blue')).toBe(true);
    expect(protocols.has('euler_v2')).toBe(true);

    const baseMarkets = markets.filter((m) => m.chain === 'base');
    const celoMarkets = markets.filter((m) => m.chain === 'celo');
    expect(baseMarkets.length).toBeGreaterThan(0);
    expect(celoMarkets.some((m) => m.protocol === 'moola' && m.asset === 'cUSD')).toBe(true);
  });

  it('prepares non-custodial approve + action calldata for aave_v3, moola, morpho_blue, and euler_v2, and omits approve for withdraw', async () => {
    const app = createApp();
    const { accessToken } = generateTokens({ sub: 'user-lending-1', role: 'user' });
    const userAddress = '0x1111111111111111111111111111111111111111';
    const usdcBase = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
    const aaveBasePool = '0xA238Dd80C259a72e81d7e4664a9801593F98d1c5';
    const cusdCelo = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
    const moolaPool = '0x970b12522CA9b4054807a2c5B736149a5BE6f670';
    const morphoVault = '0xBEEFE94c8aD530842bfE7d8B397938fFc1cb83b2';
    const eulerVault = '0x0A1a3b5f2041F33522C4efc754a7D096f880eE16';

    for (const tc of [
      { protocol: 'aave_v3', chain: 'base', action: 'supply', assetAddress: usdcBase, poolOrVaultAddress: aaveBasePool, chainId: 8453, expectApprove: true },
      { protocol: 'moola', chain: 'celo', action: 'supply', assetAddress: cusdCelo, poolOrVaultAddress: moolaPool, chainId: 42220, expectApprove: true },
      { protocol: 'morpho_blue', chain: 'base', action: 'supply', assetAddress: usdcBase, poolOrVaultAddress: morphoVault, chainId: 8453, expectApprove: true },
      { protocol: 'euler_v2', chain: 'base', action: 'supply', assetAddress: usdcBase, poolOrVaultAddress: eulerVault, chainId: 8453, expectApprove: true },
      { protocol: 'aave_v3', chain: 'base', action: 'withdraw', assetAddress: usdcBase, poolOrVaultAddress: aaveBasePool, chainId: 8453, expectApprove: false },
    ]) {
      const res = await request(app)
        .post('/api/v1/yuki/lending/prepare')
        .set('Authorization', `Bearer ${accessToken}`)
        .set('Cookie', 'csrf_token=csrf-1')
        .set('x-csrf-token', 'csrf-1')
        .send({
          protocol: tc.protocol,
          chain: tc.chain,
          action: tc.action,
          assetAddress: tc.assetAddress,
          poolOrVaultAddress: tc.poolOrVaultAddress,
          amount: '25',
          decimals: 6,
          userAddress,
        });

      expect(res.status).toBe(200);
      expect(res.body.data.mode).toBe('non_custodial_prepare');
      expect(res.body.data.chainId).toBe(tc.chainId);
      const txs = res.body.data.transactions as Array<{ step: string; to: string; data: string }>;
      if (tc.expectApprove) {
        expect(txs.some((t) => t.step === 'approve' && t.to === tc.assetAddress && /^0x095ea7b3/.test(t.data))).toBe(true);
      } else {
        expect(txs.some((t) => t.step === 'approve')).toBe(false);
      }
      expect(txs.some((t) => t.step === tc.action && /^0x[a-fA-F0-9]+$/.test(t.data))).toBe(true);
    }
  });
});
