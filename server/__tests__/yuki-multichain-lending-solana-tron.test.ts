import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../shared/chainRegistry');

const {
  mockGetMarkets,
  mockValidateAddress,
  mockGetTransactionStatus,
  mockFetch,
} = vi.hoisted(() => ({
  mockGetMarkets: vi.fn(),
  mockValidateAddress: vi.fn(),
  mockGetTransactionStatus: vi.fn(),
  mockFetch: vi.fn(),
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
  getMarkets: mockGetMarkets,
}));

vi.mock('../services/solanaIntegrationService', () => ({
  solanaIntegrationService: {
    validateAddress: mockValidateAddress,
    getTransactionStatus: mockGetTransactionStatus,
  },
  solanaDevnetIntegrationService: {
    validateAddress: mockValidateAddress,
    getTransactionStatus: mockGetTransactionStatus,
  },
}));

vi.stubGlobal('fetch', mockFetch);

import { generateTokens } from '../auth';
import { CHAIN_CONFIGS, PRIMARY_DEX_BY_CHAIN, SupportedChain } from '../../shared/chainRegistry';
import { tronRoutes } from '../routes/modules/tron-routes';
import dexRouter from '../routes/v1/yuki/dex';
import lendingRouter from '../routes/v1/yuki/lending';

describe('YUKI Multi-Chain (Base, Robinhood, Solana, TRON) & Lending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetMarkets.mockResolvedValue({
      markets: [
        {
          asset: 'USDC',
          tokenAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
          decimals: 6,
          supplyRateApr: 5.1,
          borrowRateApr: 7.4,
          utilizationRate: 71.2,
          availableLiquidity: '1000000',
          isActive: true,
          isFrozen: false,
        },
      ],
    });
  });

  it('registers Base, Robinhood, Solana (svm), and TRON (tvm) with primary DEX mappings', () => {
    expect(CHAIN_CONFIGS[SupportedChain.BASE].chainId).toBe(8453);
    expect(CHAIN_CONFIGS[SupportedChain.ROBINHOOD].architecture).toBe('evm');
    expect(CHAIN_CONFIGS[SupportedChain.SOLANA].architecture).toBe('svm');
    expect(CHAIN_CONFIGS[SupportedChain.TRON].architecture).toBe('tvm');

    expect(PRIMARY_DEX_BY_CHAIN.base.dex).toBe('aerodrome');
    expect(PRIMARY_DEX_BY_CHAIN.solana.dex).toBe('jupiter_v6');
    expect(PRIMARY_DEX_BY_CHAIN.tron.dex).toBe('sunswap_v3');
  });

  it('blocks server-side raw privateKey signing on /tron/transfer/sign with 410', async () => {
    const app = express();
    app.use(express.json());
    app.use('/cross-chain', tronRoutes);

    const res = await request(app)
      .post('/cross-chain/tron/transfer/sign')
      .send({ transaction: {}, privateKey: '0x' + 'a'.repeat(64) });

    expect(res.status).toBe(410);
    expect(res.body.code).toBe('SERVER_KEY_SIGNING_DISABLED');
  });

  it('prepares non-custodial Jupiter V6 Solana swaps and verifies finality on confirm', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/dex', dexRouter);

    mockValidateAddress.mockReturnValue(true);
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ outAmount: '150000000', priceImpactPct: '0.01' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ swapTransaction: 'BASE64_TX_PAYLOAD', lastValidBlockHeight: 123456 }),
      });

    const prepRes = await request(app)
      .post('/dex/solana/swap/prepare')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        userPublicKey: '11111111111111111111111111111111',
        inputMint: 'SOL',
        outputMint: 'USDC',
        amount: '1000000000',
        slippageBps: 50,
      });

    expect(prepRes.status).toBe(200);
    expect(prepRes.body.data.mode).toBe('non_custodial_prepare');
    expect(prepRes.body.data.dex).toBe('jupiter_v6');
    expect(prepRes.body.data.swapTransactionBase64).toBe('BASE64_TX_PAYLOAD');

    mockGetTransactionStatus.mockResolvedValueOnce({
      signature: '5' + 'a'.repeat(63),
      status: 'finalized',
      fee: 5000,
    });

    const confRes = await request(app)
      .post('/dex/solana/swap/confirm')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({ signature: '5' + 'a'.repeat(63) });

    expect(confRes.status).toBe(200);
    expect(confRes.body.data.status).toBe('finalized');
  });

  it('lists Aave V3 + Morpho Blue + Euler V2 + Moola markets and prepares non-custodial supply transactions', async () => {
    const { accessToken } = generateTokens({ sub: 'user-1', role: 'user' });
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/lending', lendingRouter);

    const mktRes = await request(app).get('/lending/markets?chain=base');
    expect(mktRes.status).toBe(200);
    const protocols = new Set(mktRes.body.data.markets.map((m: any) => m.protocol));
    expect(protocols.has('aave_v3')).toBe(true);
    expect(protocols.has('morpho_blue')).toBe(true);
    expect(protocols.has('euler_v2')).toBe(true);

    const tronMkts = await request(app).get('/lending/markets?chain=tron');
    expect(tronMkts.status).toBe(200);
    expect(tronMkts.body.data.markets[0].protocol).toBe('justlend');
    expect(tronMkts.body.data.markets[0].asset).toBe('USDT');

    const prepRes = await request(app)
      .post('/lending/prepare')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Cookie', 'csrf_token=csrf-1')
      .set('x-csrf-token', 'csrf-1')
      .send({
        protocol: 'morpho_blue',
        chain: 'base',
        action: 'supply',
        assetAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        poolOrVaultAddress: '0xbeeF010f9cb27031ad51e3333f9aF9C6B1228183',
        amount: '100',
        decimals: 6,
        userAddress: '0x1111111111111111111111111111111111111111',
      });

    expect(prepRes.status).toBe(200);
    expect(prepRes.body.data.mode).toBe('non_custodial_prepare');
    expect(prepRes.body.data.transactions).toHaveLength(2);
    expect(prepRes.body.data.transactions[0].step).toBe('approve');
    expect(prepRes.body.data.transactions[1].step).toBe('supply');
  });
});
