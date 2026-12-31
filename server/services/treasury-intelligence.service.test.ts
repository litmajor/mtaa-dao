import { beforeEach, describe, expect, it, vi } from 'vitest';

const priceServiceMocks = vi.hoisted(() => ({
  getFinancialAssetPrice: vi.fn(),
}));

vi.mock('./price.service', () => ({
  getFinancialAssetPrice: priceServiceMocks.getFinancialAssetPrice,
}));

import type { DAOTreasury } from '@/types/treasury';
import {
  analyzeTreasuryBehavior,
  classifyAsset,
  generateTreasuryIntelligence,
  normalizeCrossChainState,
} from './treasury-intelligence.service';

function availablePrice(symbol: string, priceUsd: number) {
  return {
    symbol,
    priceUsd,
    availability: 'available',
    observedAt: new Date(),
    maxAgeMs: 60000,
    sourceIdentity: 'strict-quorum:chainlink+coingecko',
    sourceDependencies: ['chainlink:feed', 'source-family:coingecko:USDC'],
    policyVersion: 'strict-v1:1:2:15000:2',
    sourcesUsed: ['chainlink', 'coingecko'],
    rejectedSources: [],
  };
}

describe('treasury intelligence valuation completeness', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    priceServiceMocks.getFinancialAssetPrice.mockImplementation(async (symbol: string) =>
      symbol.toUpperCase() === 'USDC'
        ? availablePrice(symbol, 1)
        : {
            symbol,
            priceUsd: null,
            availability: 'unavailable',
            observedAt: null,
            maxAgeMs: null,
            sourceIdentity: null,
            sourceDependencies: [],
            policyVersion: null,
            sourcesUsed: [],
            rejectedSources: [],
            reason: 'No reliable cUSD/USD market price is currently available',
          }
    );
  });

  it('retains the raw cUSD amount and token details when USD pricing is unavailable', async () => {
    const classification = await classifyAsset({
      symbol: 'cUSD',
      chain: 'CELO',
      amount: '125.75',
      decimals: 18,
      tokenAddress: '0x1234',
    } as any);

    expect(classification).toMatchObject({
      symbol: 'cUSD',
      assetClass: 'stable',
      rawAmount: '125.75',
      decimals: 18,
      tokenAddress: '0x1234',
      usdValue: null,
      currentPrice: null,
      valuationStatus: 'unavailable',
      valuationReason: 'No reliable cUSD/USD market price is currently available',
    });
  });

  it('reports priced subtotals and separates unpriced balances from allocation calculations', async () => {
    const classifications = await Promise.all([
      classifyAsset({
        symbol: 'USDC',
        chain: 'CELO',
        amount: '10',
        decimals: 6,
        tokenAddress: '0xabcd',
      } as any),
      classifyAsset({
        symbol: 'cUSD',
        chain: 'CELO',
        amount: '125.75',
        decimals: 18,
        tokenAddress: '0x1234',
      } as any),
    ]);

    const state = await normalizeCrossChainState({ assets: [] } as any, classifications);

    expect(state).toMatchObject({
      totalValueUSD: null,
      pricedSubtotalUSD: 10,
      valuationComplete: false,
      valuationStatus: 'partial',
      allocationBasis: 'priced-assets-only',
      pricedAssetCount: 1,
      unpricedAssetCount: 1,
      unpricedAssets: [{
        symbol: 'cUSD',
        chain: 'CELO',
        tokenAddress: '0x1234',
        rawAmount: '125.75',
        decimals: 18,
        reason: 'No reliable cUSD/USD market price is currently available',
      }],
    });
    expect(state.exposureByAssetClass.stable).toMatchObject({
      usdValue: 10,
      assetCount: 2,
      pricedAssetCount: 1,
      unpricedAssetCount: 1,
    });
  });

  it('marks treasury intelligence as incomplete instead of deriving full-allocation recommendations', async () => {
    const intelligence = await generateTreasuryIntelligence({
      daoType: 'collective',
      assets: [{
        symbol: 'cUSD',
        chain: 'CELO',
        amount: '125.75',
        decimals: 18,
        tokenAddress: '0x1234',
      }],
    } as any as DAOTreasury);

    expect(intelligence.crossChainState.valuationComplete).toBe(false);
    expect(intelligence.crossChainState.totalValueUSD).toBeNull();
    expect(intelligence.crossChainState.pricedSubtotalUSD).toBeNull();
    expect(intelligence.crossChainState.valuationStatus).toBe('unavailable');
    expect(intelligence.behavior.aggressiveness).toBe('unknown');
    expect(intelligence.semanticSummary.healthStatus).toBe('caution');
    expect(intelligence.risks).toContain(
      '1 treasury asset(s) have no valid USD price; totals and allocations include priced assets only'
    );
    expect(intelligence.semanticSummary.keyInsights).toContain('Treasury USD valuation unavailable');
  });

  it('ignores caller-provided display prices when generating financial treasury output', async () => {
    const intelligence = await generateTreasuryIntelligence({
      daoType: 'collective',
      assets: [{
        symbol: 'cUSD',
        chain: 'CELO',
        amount: '125.75',
        decimals: 18,
      }],
    } as any as DAOTreasury, {
      'cUSD-CELO': 1,
    });

    expect(intelligence.assetClassifications[0]).toMatchObject({
      currentPrice: null,
      usdValue: null,
      valuationStatus: 'unavailable',
    });
    expect(intelligence.crossChainState.totalValueUSD).toBeNull();
  });

  it('rejects a strict valuation object after its policy freshness window', async () => {
    const stalePrice = {
      ...availablePrice('CUSD', 0.9999),
      observedAt: new Date(Date.now() - 120000),
      maxAgeMs: 60000,
    };

    const classification = await classifyAsset({
      symbol: 'cUSD',
      chain: 'CELO',
      amount: '1',
      decimals: 18,
    } as any, stalePrice as any);

    expect(classification).toMatchObject({
      currentPrice: null,
      usdValue: null,
      valuationStatus: 'unavailable',
    });
    expect(priceServiceMocks.getFinancialAssetPrice).toHaveBeenCalledWith('cUSD');
  });

  it('accepts only the named cUSD composite authority as a single strict valuation', async () => {
    const compositePrice = {
      symbol: 'CUSD',
      priceUsd: 0.9998,
      priceUsdExact: '0.999800000000000000',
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
    };

    const classification = await classifyAsset({
      symbol: 'CUSD',
      chain: 'CELO',
      amount: '2',
      decimals: 18,
      tokenAddress: '0x765DE816845861e75A25fCA122bb6898B8B1282a',
    } as any, compositePrice as any);

    expect(classification).toMatchObject({
      currentPrice: 0.9998,
      priceUsdExact: '0.999800000000000000',
      priceSource: 'strict-authority:celo-usdm-usdt-twap-chainlink',
      usdValue: 1.9996,
      usdValueExact: '1.9996',
      valuationStatus: 'available',
    });
  });

  it('uses the exact composite price for treasury value and subtotal calculations', async () => {
    const exactPrice = {
      symbol: 'CUSD',
      priceUsd: 0.9998,
      priceUsdExact: '0.999800000000000001',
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
    };
    const classification = await classifyAsset({
      symbol: 'CUSD',
      chain: 'CELO',
      amount: '3',
      decimals: 18,
      tokenAddress: '0x765DE816845861e75A25fCA122bb6898B8B1282a',
    } as any, exactPrice as any);
    const state = await normalizeCrossChainState(
      { assets: [] } as any,
      [classification],
    );
    const behavior = await analyzeTreasuryBehavior(
      { assets: [] } as any,
      [classification],
    );

    expect(classification.usdValueExact).toBe('2.999400000000000003');
    expect(state.totalValueUSDExact).toBe('2.999400000000000003');
    expect(state.exposureByAssetClass.stable.usdValueExact).toBe('2.999400000000000003');
    expect(behavior.totalValueExact).toBe('2.999400000000000003');
  });

  it('does not apply the composite exception to another token address', async () => {
    const compositePrice = {
      symbol: 'CUSD',
      priceUsd: 0.9998,
      priceUsdExact: '0.999800000000000000',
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
    };

    const classification = await classifyAsset({
      symbol: 'CUSD',
      chain: 'CELO',
      amount: '2',
      decimals: 18,
      tokenAddress: '0x0000000000000000000000000000000000000001',
    } as any, compositePrice as any);

    expect(classification).toMatchObject({
      usdValue: null,
      usdValueExact: null,
      valuationStatus: 'unavailable',
    });
  });
});
