import { beforeEach, describe, expect, it, vi } from 'vitest';


vi.mock('../ohlcvService', () => ({
  ohlcvService: {
    seedDataSourceRegistry: vi.fn(async () => true),
  },
}));

vi.mock('../ccxtService', () => ({
  ccxtService: {
    getMarkets: vi.fn(async () => [{ base: 'BTC', quote: 'USDT' }]),
  },
}));

vi.mock('../dexscreenerClient', () => ({
  dexscreenerClient: {
    enrichWithCeloDEXData: vi.fn(async () => new Map()),
  },
}));

describe('marketUniverseBuilder', () => {
  it('seeds ohlcvService with discovered markets', async () => {
    const mod = await import('../marketUniverseBuilder');
    const mub = mod.marketUniverseBuilder;

    const res = await mub.buildUniverse(['binance']);
    expect(res).toBeDefined();
    const ohlcv = (await import('../ohlcvService')).ohlcvService;
    expect(ohlcv.seedDataSourceRegistry).toHaveBeenCalled();
  }, 20000);
});
