import { beforeEach, describe, expect, it, vi } from 'vitest';

const priceServiceMocks = vi.hoisted(() => ({
  getFinancialAssetPrice: vi.fn(),
}));

vi.mock('../storage', () => ({ db: {} }));
vi.mock('./price.service', () => ({
  getFinancialAssetPrice: priceServiceMocks.getFinancialAssetPrice,
}));
vi.mock('./exchangeRateService', () => ({ exchangeRateService: {} }));
vi.mock('./kycService', () => ({ kycService: {} }));
vi.mock('./platformLedgerService', () => ({ postPlatformTransfer: vi.fn() }));
vi.mock('./transactionLimitService', () => ({ transactionLimitService: {} }));

import { P2PTransferError, resolveP2PUsdEquivalent } from './p2pTransferService';

describe('P2P USD-equivalent valuation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('converts token units using a current strict valuation', async () => {
    priceServiceMocks.getFinancialAssetPrice.mockResolvedValue({
      symbol: 'CUSD',
      priceUsd: 0.98,
      availability: 'available',
      observedAt: new Date(),
      maxAgeMs: 60000,
      sourceIdentity: 'strict-quorum:chainlink+coingecko',
      sourceDependencies: ['chainlink:feed', 'source-family:coingecko:CUSD'],
      policyVersion: 'strict-v1:1:2:15000:2',
      sourcesUsed: ['chainlink', 'coingecko'],
      rejectedSources: [],
    });

    await expect(resolveP2PUsdEquivalent(10, 'CUSD')).resolves.toMatchObject({
      amountUSD: 9.8,
      valuation: { sourceIdentity: 'strict-quorum:chainlink+coingecko' },
    });
    expect(priceServiceMocks.getFinancialAssetPrice).toHaveBeenCalledWith('CUSD');
  });

  it('accepts the explicitly identified cUSD composite as one strict valuation authority', async () => {
    priceServiceMocks.getFinancialAssetPrice.mockResolvedValue({
      symbol: 'CUSD',
      priceUsd: 0.999800019,
      priceUsdExact: '0.999800019000000000',
      availability: 'available',
      observedAt: new Date(),
      maxAgeMs: 60000,
      sourceIdentity: 'strict-authority:celo-usdm-usdt-twap-chainlink',
      authorityId: 'celo-usdm-usdt-twap-chainlink',
      sourceDependencies: [
        'authority:celo-usdm-usdt-twap-chainlink',
        'pool:0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f',
        'chainlink-feed:0x5e37af40a7a344ec9b03ccd34a250f3da9a20b02',
      ],
      policyVersion: 'strict-v1:1:1:15000:0.75:composite-v1:approved',
      sourcesUsed: ['cusd-composite'],
      rejectedSources: [],
    });

    await expect(resolveP2PUsdEquivalent(10, 'CUSD')).resolves.toMatchObject({
      amountUSD: 9.99800019,
      amountUSDExact: '9.99800019',
      valuation: {
        authorityId: 'celo-usdm-usdt-twap-chainlink',
        sourcesUsed: ['cusd-composite'],
      },
    });
  });

  it('rejects a composite compatibility number that disagrees with its exact price', async () => {
    priceServiceMocks.getFinancialAssetPrice.mockResolvedValue({
      symbol: 'CUSD',
      priceUsd: 1,
      priceUsdExact: '0.999800019000000000',
      availability: 'available',
      observedAt: new Date(),
      maxAgeMs: 60000,
      sourceIdentity: 'strict-authority:celo-usdm-usdt-twap-chainlink',
      authorityId: 'celo-usdm-usdt-twap-chainlink',
      sourceDependencies: [
        'authority:celo-usdm-usdt-twap-chainlink',
        'pool:0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f',
        'chainlink-feed:0x5e37af40a7a344ec9b03ccd34a250f3da9a20b02',
      ],
      policyVersion: 'strict-v1:1:1:15000:0.75:composite-v1:approved',
      sourcesUsed: ['cusd-composite'],
      rejectedSources: [],
    });

    await expect(resolveP2PUsdEquivalent(10, 'CUSD')).rejects.toMatchObject({
      statusCode: 503,
      code: 'USD_VALUATION_UNAVAILABLE',
    });
  });

  it('fails closed when the strict token valuation is unavailable', async () => {
    priceServiceMocks.getFinancialAssetPrice.mockResolvedValue({
      symbol: 'CUSD',
      priceUsd: null,
      availability: 'unavailable',
      observedAt: null,
      maxAgeMs: null,
      sourceIdentity: null,
      sourceDependencies: [],
      policyVersion: null,
      sourcesUsed: [],
      rejectedSources: [],
      reason: 'No strict cUSD quorum',
    });

    await expect(resolveP2PUsdEquivalent(10, 'CUSD')).rejects.toMatchObject({
      statusCode: 503,
      code: 'USD_VALUATION_UNAVAILABLE',
    });
  });

  it('treats USD-denominated account units as USD without applying a stablecoin peg', async () => {
    const result = await resolveP2PUsdEquivalent(10, 'USD');

    expect(result.amountUSD).toBe(10);
    expect(result.valuation.sourceIdentity).toBe('fiat-usd-unit');
    expect(priceServiceMocks.getFinancialAssetPrice).not.toHaveBeenCalled();
  });

  it('rejects non-positive token amounts', async () => {
    await expect(resolveP2PUsdEquivalent(0, 'USD')).rejects.toBeInstanceOf(P2PTransferError);
  });
});
