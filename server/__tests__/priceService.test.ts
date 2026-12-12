import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMocks = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
}));

vi.mock('../db', () => ({
  db: dbMocks,
}));

import { getAssetPrice, getPriceDataObjectForTreasury } from '../services/price.service';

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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['CKES', 'cKES'])('uses CoinGecko for %s when available', async (symbol) => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ 'celo-kenyan-shilling': { usd: 0.0078 } }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await getAssetPrice(symbol);

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('ids=celo-kenyan-shilling')
    );
    expect(result).toMatchObject({
      symbol,
      priceUsd: 0.0078,
      source: 'coingecko',
    });
  });

  it.each(['CKES', 'cKES'])('uses the KES peg fallback for %s when unavailable', async (symbol) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const result = await getAssetPrice(symbol);

    expect(result).toMatchObject({
      symbol,
      priceUsd: 0.00775,
      source: 'fallback',
    });
  });

  it('returns the KES peg fallback in treasury price maps', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const result = await getPriceDataObjectForTreasury([
      { symbol: 'CKES', chain: 'celo' },
    ]);

    expect(result).toEqual({ 'CKES-celo': 0.00775 });
  });
});
