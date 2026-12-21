import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
}));
const priceOracleMocks = vi.hoisted(() => ({
  getPrices: vi.fn(),
  registerSymbolMappings: vi.fn(),
}));

vi.mock('../db', () => ({
  db: dbMocks,
}));

vi.mock('../services/priceOracle', () => ({
  priceOracle: priceOracleMocks,
}));

import { getAssetPrice, getAssetPrices, getPriceDataObjectForTreasury } from '../services/price.service';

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

  it('returns the KES peg fallback in treasury price maps', async () => {
    const result = await getPriceDataObjectForTreasury([
      { symbol: 'CKES', chain: 'celo' },
    ]);

    expect(result).toEqual({ 'CKES-celo': 0.00775 });
  });
});
