import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getValuationPrice: vi.fn(),
  getValuationPolicyVersion: vi.fn(),
  getAsset: vi.fn(),
  getDeploymentOnChain: vi.fn(),
  listStrategies: vi.fn(),
}));

vi.mock('../utils/logger', () => ({
  Logger: {
    getLogger: () => ({ warn: vi.fn(), info: vi.fn(), error: vi.fn() }),
  },
}));
vi.mock('../core/symbol_universe', () => ({
  symbolUniverse: {
    getAsset: mocks.getAsset,
    getDeploymentOnChain: mocks.getDeploymentOnChain,
    getDeployments: vi.fn(() => []),
  },
}));
vi.mock('./strategyDashboardService', () => ({
  strategyDashboardService: { listStrategies: mocks.listStrategies },
}));
vi.mock('./priceOracle', () => ({
  priceOracle: {
    getValuationPrice: mocks.getValuationPrice,
    getValuationPolicyVersion: mocks.getValuationPolicyVersion,
  },
}));

import { NavOracleService, valueUsdScaled } from './navOracleService';

const holding = {
  symbol: 'CUSD',
  balance: 10n ** 18n,
  tokenAddress: '0x765DE816845861e75A25fCA122bb6898B8B1282a',
  decimals: 18,
  chain: 'celo' as const,
};

function policy() {
  return { version: 'strict-v1:approved', maxQuoteAgeMs: 60000, minSources: 1 };
}

function compositeValuation(overrides: Record<string, unknown> = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const evidence = {
    authorityId: 'celo-usdm-usdt-twap-chainlink',
    policyVersion: 'cusd-composite-policy-v1',
    assetAddress: '0x765DE816845861e75A25fCA122bb6898B8B1282a',
    chainId: 42220,
    poolAddress: '0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f',
    factoryAddress: '0xAfE208a311B21f13EF87E33A90049fC17A7acDEc',
    token0: { address: '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e', decimals: 6 },
    token1: { address: '0x765DE816845861e75A25fCA122bb6898B8B1282a', decimals: 18 },
    fee: 100,
    tickSpacing: 1,
    twapWindowSeconds: 300,
    meanTick: 0,
    usdMPerUsdtFixed18: '1000000000000000000',
    usdtPerUsdMFixed18: '1000000000000000000',
    spotUsdMPerUsdtFixed18: '1000000000000000000',
    block: { number: 100, hash: `0x${'a'.repeat(64)}`, timestamp: nowSeconds },
    observation: {
      index: 1,
      timestamp: nowSeconds - 5,
      ageSeconds: 5,
      tickCumulative: '0',
      secondsPerLiquidityCumulativeX128: '1',
    },
    swap: {
      blockNumber: 99,
      blockHash: `0x${'b'.repeat(64)}`,
      timestamp: nowSeconds - 10,
      ageSeconds: 10,
    },
    chainlink: {
      address: '0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02',
      description: 'USDT / USD',
      roundId: '1',
      answer: '100000000',
      decimals: 8,
      updatedAt: nowSeconds - 5,
      ageSeconds: 5,
      answeredInRound: '1',
      heartbeatSeconds: 86400,
    },
    priceUsdFixed18: '123456789012345678',
    priceUsdExact: '0.123456789012345678',
    balanceMarkedLiquidityUsdFixed18: '10000000000000000000000',
    quoter: [
      {
        notionalUsd: '100',
        direction: 'USDT_TO_USDM',
        amountInRaw: '100000000',
        amountOutRaw: '100000000000000000000',
        expectedOutAfterFeeRaw: '99950000000000000000',
        executionCostBps: '50',
      },
      {
        notionalUsd: '100',
        direction: 'USDM_TO_USDT',
        amountInRaw: '100000000000000000000',
        amountOutRaw: '100000000',
        expectedOutAfterFeeRaw: '99950000',
        executionCostBps: '50',
      },
    ],
    validationResults: {
      network: true,
      tokenIdentityAndDecimals: true,
      poolFactoryAndOrdering: true,
      poolFeeAndTickSpacing: true,
      rpcBlockFreshness: true,
      twapCalculation: true,
      poolObservationFreshness: true,
      swapActivityFreshness: true,
      chainlinkRoundAndHeartbeat: true,
      balanceMarkedLiquidity: true,
      twoWayExecutableDepth: true,
      spotTwapDeviation: true,
      activationPolicy: true,
    },
    dependencyIds: [
      'authority:celo-usdm-usdt-twap-chainlink',
      'pool:0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f',
      'chainlink-feed:0x5e37af40a7a344ec9b03ccd34a250f3da9a20b02',
      'chainlink-round:1',
      `block:100:0x${'a'.repeat(64)}`,
    ],
  };
  return {
    symbol: 'CUSD',
    priceUsd: 0.12345678901234568,
    priceUsdExact: '0.123456789012345678',
    authorityId: 'celo-usdm-usdt-twap-chainlink',
    confidence: 'high',
    sourcesUsed: [{ source: 'cusd-composite', priceUsd: 0.12345678901234568, asOf: Date.now(), raw: evidence }],
    sourcesRejected: [],
    asOf: new Date(),
    haircutPriceUsd: 0.12345678901234568,
    haircutPriceUsdExact: '0.123456789012345678',
    ...overrides,
  };
}

function genericValuation(symbol = 'USDC') {
  const asOf = Date.now();
  return {
    symbol,
    priceUsd: 1,
    confidence: 'high',
    sourcesUsed: [{ source: 'chainlink', priceUsd: 1, asOf, raw: {} }],
    sourcesRejected: [],
    asOf: new Date(asOf),
    haircutPriceUsd: 1,
  };
}

describe('NAV exact strict valuation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAsset.mockReturnValue({ tier: 'tier_1' });
    mocks.getDeploymentOnChain.mockImplementation((symbol: string) => ({
      contractAddress: symbol === 'CUSD'
        ? holding.tokenAddress
        : '0x0000000000000000000000000000000000000001',
    }));
    mocks.listStrategies.mockResolvedValue([]);
    mocks.getValuationPolicyVersion.mockResolvedValue(policy());
  });

  it('scales the exact composite price directly to NAV units', () => {
    expect(valueUsdScaled(10n ** 18n, 18, '0.123456789012345678')).toBe(12345678n);
  });

  it('accepts a valid composite and values holdings from its exact price', async () => {
    mocks.getValuationPrice.mockResolvedValue(compositeValuation());
    const service = new NavOracleService({ minPricedValueRatio: 0 });

    const nav = await service.calculateVaultNAV('vault-1', 'celo', [holding], {
      requireFullPricing: true,
    });

    expect(nav.navScaled).toBe(12345678n);
    expect(nav.breakdown[0]).toMatchObject({
      priceUsd: 0.12345678901234568,
      priceUsdExact: '0.123456789012345678',
      valueUsdScaled: 12345678n,
      balanceRaw: '1000000000000000000',
    });
    expect(nav.partial).toBe(false);
  });

  it.each([
    ['disabled authority', null],
    ['stale strict cache', compositeValuation({
      asOf: new Date(Date.now() - 61000),
      sourcesUsed: [{
        source: 'cusd-composite',
        priceUsd: 0.12345678901234568,
        asOf: Date.now() - 61000,
        raw: compositeValuation().sourcesUsed[0].raw,
      }],
    })],
    ['invalid Chainlink round', compositeValuation({
      sourcesUsed: [{
        ...compositeValuation().sourcesUsed[0],
        raw: {
          ...compositeValuation().sourcesUsed[0].raw,
          chainlink: { ...compositeValuation().sourcesUsed[0].raw.chainlink, answeredInRound: '0' },
        },
      }],
    })],
  ])('retains the raw balance as unpriced when %s', async (_label, valuation) => {
    mocks.getValuationPrice.mockImplementation(async (symbol: string) =>
      symbol === 'CUSD' ? valuation : genericValuation(symbol)
    );
    const service = new NavOracleService({ minPricedValueRatio: 0 });
    const secondHolding = {
      ...holding,
      symbol: 'USDC',
      tokenAddress: '0x0000000000000000000000000000000000000001',
    };

    const nav = await service.calculateVaultNAV('vault-unpriced', 'celo', [holding, secondHolding]);

    expect(nav.partial).toBe(true);
    expect(nav.navScaled).toBe(100000000n);
    expect(nav.unpriced).toContainEqual({
      symbol: 'CUSD',
      balanceRaw: holding.balance.toString(),
      reason: expect.any(String),
    });
    await expect(
      service.calculateVaultNAV('vault-unpriced-full', 'celo', [holding], {
        requireFullPricing: true,
      }),
    ).rejects.toThrow('Full pricing required');
  });

  it('does not use a display price when the strict oracle returns no valuation', async () => {
    mocks.getValuationPrice.mockImplementation(async (symbol: string) =>
      symbol === 'CUSD' ? null : genericValuation(symbol)
    );
    const service = new NavOracleService({ minPricedValueRatio: 0 });
    const secondHolding = {
      ...holding,
      symbol: 'USDC',
      tokenAddress: '0x0000000000000000000000000000000000000001',
    };

    const nav = await service.calculateVaultNAV('vault-display-only', 'celo', [holding, secondHolding]);

    expect(nav.navScaled).toBe(100000000n);
    expect(nav.unpriced[0].balanceRaw).toBe(holding.balance.toString());
    expect(mocks.getValuationPrice).toHaveBeenCalledWith('CUSD');
  });

  it('rejects a composite when the activation policy is unavailable', async () => {
    mocks.getValuationPrice.mockImplementation(async (symbol: string) =>
      symbol === 'CUSD' ? compositeValuation() : genericValuation(symbol)
    );
    mocks.getValuationPolicyVersion.mockImplementation(async (symbol: string) =>
      symbol === 'CUSD' ? null : policy()
    );
    const service = new NavOracleService({ minPricedValueRatio: 0 });
    const secondHolding = {
      ...holding,
      symbol: 'USDC',
      tokenAddress: '0x0000000000000000000000000000000000000001',
    };

    const nav = await service.calculateVaultNAV('vault-no-activation-policy', 'celo', [holding, secondHolding]);

    expect(nav.partial).toBe(true);
    expect(nav.unpriced[0]).toMatchObject({
      symbol: 'CUSD',
      balanceRaw: holding.balance.toString(),
    });
  });

  it('never reports a complete NAV for a portfolio with an unpriced holding', async () => {
    mocks.getValuationPrice.mockImplementation(async (symbol: string) =>
      symbol === 'CUSD' ? compositeValuation() : null
    );
    const service = new NavOracleService({ minPricedValueRatio: 0 });
    const secondHolding = { ...holding, symbol: 'USDC', tokenAddress: '0x0000000000000000000000000000000000000001' };

    const nav = await service.calculateVaultNAV('vault-partial', 'celo', [holding, secondHolding]);

    expect(nav.partial).toBe(true);
    expect(nav.unpriced).toEqual([{
      symbol: 'USDC',
      balanceRaw: secondHolding.balance.toString(),
      reason: expect.any(String),
    }]);
    await expect(
      service.calculateVaultNAV('vault-require-full', 'celo', [holding, secondHolding], {
        requireFullPricing: true,
      }),
    ).rejects.toThrow('Full pricing required');
  });
});
