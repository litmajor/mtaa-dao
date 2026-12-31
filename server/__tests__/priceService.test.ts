import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
}));
const priceOracleMocks = vi.hoisted(() => ({
  getPrices: vi.fn(),
  getValuationPrices: vi.fn(),
  isValuationAllowlisted: vi.fn(),
  getValuationCircuitStatus: vi.fn(),
  getValuationPolicyVersion: vi.fn(),
  diagnoseValuation: vi.fn(),
  registerSymbolMappings: vi.fn(),
}));

vi.mock('../db', () => ({
  db: dbMocks,
}));

vi.mock('../services/priceOracle', () => ({
  priceOracle: priceOracleMocks,
}));

import {
  getAssetPrice,
  getAssetPrices,
  getFinancialAssetPrice,
  getPriceDataObjectForTreasury,
} from '../services/price.service';

function createSelectQuery(result: unknown[] = []) {
  const query = {
    from: vi.fn(),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn().mockResolvedValue(result),
  };
  query.from.mockReturnValue(query);
  query.where.mockReturnValue(query);
  query.orderBy.mockReturnValue(query);
  return query;
}

describe('legacy treasury CKES pricing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbMocks.select.mockReturnValue(createSelectQuery());
    dbMocks.insert.mockReturnValue({
      values: vi.fn().mockResolvedValue(undefined),
    });
    priceOracleMocks.getPrices.mockResolvedValue(new Map());
    priceOracleMocks.getValuationPrices.mockResolvedValue(new Map());
    priceOracleMocks.isValuationAllowlisted.mockResolvedValue(false);
    priceOracleMocks.getValuationCircuitStatus.mockReturnValue({
      frozen: false,
      retryAt: null,
      remainingMs: 0,
    });
    priceOracleMocks.getValuationPolicyVersion.mockResolvedValue({
      version: 'strict-v1:1:2:15000:2',
      maxQuoteAgeMs: 60000,
      minSources: 2,
    });
    priceOracleMocks.diagnoseValuation.mockResolvedValue({
      symbol: 'CUSD',
      allowlisted: false,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['CKES', 'cKES'])('uses the price oracle for %s when available', async (symbol) => {
    priceOracleMocks.getPrices.mockResolvedValue(new Map([[
      symbol.toUpperCase(),
      {
        symbol: symbol.toUpperCase(),
        name: 'Kenyan Shilling',
        priceUsd: 0.0078,
        priceChange24h: 0,
        marketCap: 0,
        volume24h: 0,
        lastUpdated: new Date(),
        source: 'coingecko',
      },
    ]]));

    const result = await getAssetPrice(symbol);

    expect(priceOracleMocks.getPrices).toHaveBeenCalledWith([symbol]);
    expect(result).toMatchObject({
      symbol,
      priceUsd: 0.0078,
      source: 'coingecko',
    });
  });

  it.each(['CKES', 'cKES'])('uses the KES peg fallback for %s when unavailable', async (symbol) => {
    const result = await getAssetPrice(symbol);

    expect(result).toMatchObject({
      symbol,
      priceUsd: 0.00775,
      source: 'fallback',
    });
  });

  it('batches uncached assets into one price-oracle request', async () => {
    await getAssetPrices(['CKES', 'CELO']);

    expect(priceOracleMocks.getPrices).toHaveBeenCalledTimes(1);
    expect(priceOracleMocks.getPrices).toHaveBeenCalledWith(['CKES', 'CELO']);
  });

  it('does not use a display KES fallback in treasury financial price maps', async () => {
    const result = await getPriceDataObjectForTreasury([
      { symbol: 'CKES', chain: 'celo' },
    ]);

    expect(result).toEqual({ 'CKES-celo': null });
    expect(priceOracleMocks.getPrices).not.toHaveBeenCalled();
  });

  it('uses a valid live cUSD price', async () => {
    priceOracleMocks.getPrices.mockResolvedValue(new Map([[
      'CUSD',
      {
        symbol: 'CUSD',
        priceUsd: 0.998,
        lastUpdated: new Date(),
        source: 'coingecko',
      },
    ]]));

    await expect(getAssetPrice('cUSD')).resolves.toMatchObject({
      symbol: 'cUSD',
      priceUsd: 0.998,
      source: 'coingecko',
      availability: 'available',
    });
  });

  it.each(['cUSD', 'CUSD', 'USDm'])(
    'returns an unavailable valuation for %s when live pricing is missing',
    async (symbol) => {
      const result = await getAssetPrice(symbol);

      expect(result).toMatchObject({
        symbol,
        priceUsd: null,
        source: 'unavailable',
        availability: 'unavailable',
      });
      expect(result.reason).toBeTruthy();
    }
  );

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    'does not accept an invalid cUSD oracle price (%s)',
    async (priceUsd) => {
      priceOracleMocks.getPrices.mockResolvedValue(new Map([[
        'CUSD',
        {
          symbol: 'CUSD',
          priceUsd,
          lastUpdated: new Date(),
          source: 'coingecko',
        },
      ]]));

      await expect(getAssetPrice('cUSD')).resolves.toMatchObject({
        priceUsd: null,
        source: 'unavailable',
        availability: 'unavailable',
      });
      expect(dbMocks.insert).not.toHaveBeenCalled();
    }
  );

  it('preserves unavailable cUSD prices as null in treasury price maps', async () => {
    const result = await getPriceDataObjectForTreasury([
      { symbol: 'cUSD', chain: 'celo' },
    ]);

    expect(result).toEqual({ 'cUSD-celo': null });
  });

  it('does not let a display cache entry satisfy financial valuation', async () => {
    dbMocks.select.mockReturnValue(createSelectQuery([{
      priceUsd: '0.9999',
      recordedAt: new Date(),
    }]));

    await expect(getFinancialAssetPrice('CUSD')).resolves.toMatchObject({
      availability: 'unavailable',
      priceUsd: null,
    });

    expect(dbMocks.select).not.toHaveBeenCalled();
    expect(priceOracleMocks.getPrices).not.toHaveBeenCalled();
  });

  it('does not let legacy cache rows without provenance satisfy financial valuation', async () => {
    dbMocks.select.mockReturnValue(createSelectQuery([{
      priceUsd: '0.9999',
      recordedAt: new Date(),
      valuationKind: null,
      sourceIdentity: null,
      observedAt: null,
    }]));

    await expect(getPriceDataObjectForTreasury([
      { symbol: 'CUSD', chain: 'celo' },
    ])).resolves.toEqual({ 'CUSD-celo': null });

    expect(dbMocks.select).not.toHaveBeenCalled();
  });

  it('accepts and records a fresh strict valuation with source provenance and precision', async () => {
    const observedAt = new Date();
    const values = vi.fn().mockResolvedValue(undefined);
    dbMocks.insert.mockReturnValue({ values });
    priceOracleMocks.getValuationPrices.mockResolvedValue(new Map([[
      'CUSD',
      {
        symbol: 'CUSD',
        priceUsd: 0.99992456,
        confidence: 'high',
        sourcesUsed: [
          { source: 'coingecko', priceUsd: 0.9999, asOf: observedAt.getTime(), raw: { id: 'celo-dollar' } },
          {
            source: 'chainlink',
            priceUsd: 0.99995,
            asOf: observedAt.getTime(),
            raw: { address: '0x000000000000000000000000000000000000feed' },
          },
        ],
        sourcesRejected: [],
        asOf: observedAt,
      },
    ]]));
    priceOracleMocks.getValuationPolicyVersion.mockResolvedValue({
      version: 'strict-v1:1:2:15000:2',
      maxQuoteAgeMs: 60000,
      minSources: 2,
    });

    const verifyCompositeAuthorityPersistence = async () => {
      const observedAt = new Date();
      const values = vi.fn().mockResolvedValue(undefined);
      dbMocks.insert.mockReturnValue({ values });
      const observedAtSeconds = Math.floor(observedAt.getTime() / 1000);
      const blockHash = `0x${'a'.repeat(64)}`;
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
        block: { number: 100, hash: blockHash, timestamp: observedAtSeconds },
        observation: {
          index: 1,
          timestamp: observedAtSeconds - 5,
          ageSeconds: 5,
          tickCumulative: '0',
          secondsPerLiquidityCumulativeX128: '1',
        },
        swap: {
          blockNumber: 99,
          blockHash,
          timestamp: observedAtSeconds - 10,
          ageSeconds: 10,
        },
        chainlink: {
          address: '0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02',
          description: 'USDT / USD',
          roundId: '36893488147419164080',
          answer: '99990000',
          decimals: 8,
          updatedAt: observedAtSeconds - 5,
          ageSeconds: 5,
          answeredInRound: '36893488147419164080',
          heartbeatSeconds: 86400,
        },
        priceUsdExact: '0.999884385548310500',
        priceUsdFixed18: '999884385548310500',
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
        dependencyIds: [
          'authority:celo-usdm-usdt-twap-chainlink',
          'pool:0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f',
          'chainlink-feed:0x5e37af40a7a344ec9b03ccd34a250f3da9a20b02',
          'chainlink-round:36893488147419164080',
          `block:100:${blockHash}`,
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
      };
      priceOracleMocks.getValuationPrices.mockResolvedValue(new Map([[
        'CUSD',
        {
          symbol: 'CUSD',
          priceUsd: 0.9998843855483105,
          priceUsdExact: '0.999884385548310500',
          authorityId: 'celo-usdm-usdt-twap-chainlink',
          confidence: 'low',
          sourcesUsed: [{
            source: 'cusd-composite',
            priceUsd: 0.9998843855483105,
            asOf: observedAt.getTime(),
            raw: evidence,
          }],
          sourcesRejected: [],
          asOf: observedAt,
        },
      ]]));
      priceOracleMocks.getValuationPolicyVersion.mockResolvedValue({
        version: 'strict-v1:1:1:15000:0.75:composite-v1:approved',
        maxQuoteAgeMs: 60000,
        minSources: 1,
      });

      const result = await getFinancialAssetPrice('CUSD');

      expect(result).toMatchObject({
        availability: 'available',
        priceUsdExact: '0.999884385548310500',
        authorityId: 'celo-usdm-usdt-twap-chainlink',
        sourceIdentity: 'strict-authority:celo-usdm-usdt-twap-chainlink',
        sourcesUsed: ['cusd-composite'],
      });
      expect(values).toHaveBeenCalledWith(expect.objectContaining({
        priceUsd: '0.999884385548310500',
        sourceIdentity: 'strict-authority:celo-usdm-usdt-twap-chainlink',
        sourceDependencies: expect.arrayContaining(evidence.dependencyIds),
        sourceEvidence: [expect.objectContaining({ evidence })],
      }));
    };

    const result = await getFinancialAssetPrice('CUSD');

    expect(result).toMatchObject({
      availability: 'available',
      priceUsd: 0.99992456,
      sourceIdentity: 'strict-quorum:chainlink+coingecko',
      observedAt,
      policyVersion: 'strict-v1:1:2:15000:2',
    });
    expect(values).toHaveBeenCalledWith(expect.objectContaining({
      priceUsd: '0.99992456',
      valuationKind: 'strict',
      policyVersion: 'strict-v1:1:2:15000:2',
      sourceDependencies: expect.arrayContaining([
        'source-family:coingecko:CUSD',
        'chainlink:pool:0x000000000000000000000000000000000000feed',
      ]),
    }));
    await verifyCompositeAuthorityPersistence();
  });

  it('rejects a strict valuation whose upstream observation has expired', async () => {
    priceOracleMocks.getValuationPrices.mockResolvedValue(new Map([[
      'CUSD',
      {
        symbol: 'CUSD',
        priceUsd: 0.9999,
        sourcesUsed: [
          { source: 'coingecko', priceUsd: 0.9999, asOf: Date.now() - 120000 },
          { source: 'chainlink', priceUsd: 1, asOf: Date.now() - 120000 },
        ],
        sourcesRejected: [],
        asOf: new Date(Date.now() - 120000),
      },
    ]]));
    priceOracleMocks.getValuationPolicyVersion.mockResolvedValue({
      version: 'strict-v1:1:2:15000:2',
      maxQuoteAgeMs: 60000,
      minSources: 2,
    });

    await expect(getFinancialAssetPrice('CUSD')).resolves.toMatchObject({
      availability: 'unavailable',
      priceUsd: null,
      reason: expect.stringContaining('stale'),
    });
    expect(dbMocks.insert).not.toHaveBeenCalled();
  });

  it('rejects missing upstream observation time and unapproved source provenance', async () => {
    priceOracleMocks.getValuationPrices.mockResolvedValueOnce(new Map([[
      'CUSD',
      {
        symbol: 'CUSD',
        priceUsd: 0.9999,
        sourcesUsed: [
          { source: 'coingecko', priceUsd: 0.9999, asOf: Date.now() },
          { source: 'chainlink', priceUsd: 1, asOf: Date.now() },
        ],
        sourcesRejected: [],
        asOf: null,
      },
    ]])).mockResolvedValueOnce(new Map([[
      'CUSD',
      {
        symbol: 'CUSD',
        priceUsd: 0.9999,
        sourcesUsed: [
          { source: 'invented-source', priceUsd: 0.9999, asOf: Date.now() },
          { source: 'chainlink', priceUsd: 1, asOf: Date.now() },
        ],
        sourcesRejected: [],
        asOf: new Date(),
      },
    ]]));

    await expect(getFinancialAssetPrice('CUSD')).resolves.toMatchObject({
      availability: 'unavailable',
      reason: expect.stringContaining('observation time'),
    });
    await expect(getFinancialAssetPrice('CUSD')).resolves.toMatchObject({
      availability: 'unavailable',
      reason: expect.stringContaining('provenance'),
    });
  });
});
