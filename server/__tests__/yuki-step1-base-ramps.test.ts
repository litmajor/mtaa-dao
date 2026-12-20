import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockGetUSDtoKESRate } = vi.hoisted(() => ({
  mockGetUSDtoKESRate: vi.fn(),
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

vi.mock('../services/exchangeRateService', () => ({
  ExchangeRateService: {
    getUSDtoKESRate: mockGetUSDtoKESRate,
  },
}));

vi.mock('../services/kotaniSelfCustodyRampService', () => ({
  RampServiceError: class RampServiceError extends Error {
    statusCode = 400;
  },
  KotaniSelfCustodyRampService: {
    isAvailable: vi.fn().mockReturnValue(false),
  },
}));

import { generateTokens } from '../auth';
vi.unmock('../../shared/chainRegistry');
import { CHAIN_CONFIGS, SupportedChain } from '../../shared/chainRegistry';
import { dexService } from '../services/dexRoutingService';
import rampsRouter from '../routes/v1/yuki/ramps';

describe('YUKI Step 1: Base, Robinhood Chain, Aerodrome & KES Ramps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetUSDtoKESRate.mockResolvedValue(130);
  });

  it('registers Base (8453) and Robinhood Chain in chainRegistry and Aerodrome/Uniswap V3 in dexRoutingService', () => {
    expect(CHAIN_CONFIGS[SupportedChain.BASE].chainId).toBe(8453);
    expect(CHAIN_CONFIGS[SupportedChain.BASE_SEPOLIA].chainId).toBe(84532);
    expect(CHAIN_CONFIGS[SupportedChain.ROBINHOOD].architecture).toBe('evm');

    const baseDexes = dexService.getDEXesByChain('base').map((d) => d.id);
    expect(baseDexes).toContain('aerodrome');
    expect(baseDexes).toContain('uniswap-base');

    const rhDexes = dexService.getDEXesByChain('robinhood').map((d) => d.id);
    expect(rhDexes).toContain('uniswap-robinhood');
  });

  it('serves KES <-> USDC/USDT/cUSD options, fund quote, and cashout quote', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/ramps', rampsRouter);

    const optRes = await request(app)
      .get('/ramps/options')
      .set('Authorization', `Bearer ${accessToken}`);
    expect(optRes.status).toBe(200);
    expect(optRes.body.data.kesPerUsd).toBe(130);
    expect(optRes.body.data.supportedChains).toContain('base');

    const fundRes = await request(app)
      .post('/ramps/fund/quote')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        phoneNumber: '+254712345678',
        walletAddress: '0x1111111111111111111111111111111111111111',
        fiatAmount: '1300',
        targetToken: 'USDC',
        targetChain: 'base',
      });
    expect(fundRes.status).toBe(200);
    expect(fundRes.body.data.mode).toBe('multi_step_route');
    expect(fundRes.body.data.targetChain).toBe('base');
    expect(fundRes.body.data.estimatedOutput).toBeGreaterThan(9.8);

    const cashRes = await request(app)
      .post('/ramps/cashout/quote')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        phoneNumber: '+254712345678',
        walletAddress: '0x1111111111111111111111111111111111111111',
        cryptoAmount: '10',
        sourceToken: 'USDT',
        sourceChain: 'celo',
      });
    expect(cashRes.status).toBe(200);
    expect(cashRes.body.data.estimatedKes).toBe(1280.5);
  });
});
