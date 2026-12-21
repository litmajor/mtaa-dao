import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getOHLCVFromExchange: vi.fn(),
  getPairSupport: vi.fn(),
  getCandles: vi.fn(),
  cacheGet: vi.fn(),
}));

vi.mock('../ccxtService', () => ({
  ccxtService: {
    getOHLCVFromExchange: mocks.getOHLCVFromExchange,
    getPairSupport: mocks.getPairSupport,
  },
}));

vi.mock('../cacheService', () => ({
  cacheService: {
    get: mocks.cacheGet,
    set: vi.fn(),
    keys: vi.fn(() => []),
  },
}));

vi.mock('../marketDataClient', () => ({
  marketDataClient: { getCandles: mocks.getCandles },
}));

vi.mock('../signalsStreamer', () => ({
  publishSignal: vi.fn().mockResolvedValue(undefined),
}));

import { ohlcvService } from '../ohlcvService';

describe('OHLCV CELO exchange routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cacheGet.mockResolvedValue(null);
    mocks.getCandles.mockResolvedValue({
      status: 'error',
      symbol: 'CELO/USDT',
      timeframe: '15m',
      total_candles: 0,
      from: 0,
      to: 0,
      data: [],
      error: 'No DEX candle data',
    });
  });

  it('rejects explicit CEX requests for CELO pairs without querying exchanges', async () => {
    const response = await ohlcvService.getCandles('CELO/USDT', '15m', 30, 'binance');

    expect(response.status).toBe('error');
    expect(response.error).toContain('excluded from centralized exchange');
    expect(mocks.getOHLCVFromExchange).not.toHaveBeenCalled();
    expect(mocks.getCandles).not.toHaveBeenCalled();
  });

  it('rejects explicit CEX candle requests for CCOP/USD', async () => {
    const response = await ohlcvService.getCandles('CCOP/USD', '15m', 30, 'binance');

    expect(response.status).toBe('error');
    expect(response.error).toContain('excluded from centralized exchange');
    expect(mocks.getOHLCVFromExchange).not.toHaveBeenCalled();
  });

  it('routes automatic CELO pair candle requests through the DEX data plane', async () => {
    await ohlcvService.getCandles('CGLD/USD', '15m', 30, 'auto');

    expect(mocks.getCandles).toHaveBeenCalledWith('CGLD/USD', '15m', 30, 'dex');
    expect(mocks.getOHLCVFromExchange).not.toHaveBeenCalled();
  });

  it('tries only exchanges listing the pair and falls back when history is short', async () => {
    mocks.getPairSupport.mockResolvedValue({
      binance: 'BNT/USDT',
      kraken: 'BNT/USD',
      coinbase: null,
      bybit: null,
      kucoin: null,
      okx: null,
    });
    const candles = Array.from({ length: 30 }, (_, index) => [
      1_700_000_000_000 + index * 3_600_000,
      1,
      2,
      0.5,
      1.5,
      5,
    ]);
    mocks.getOHLCVFromExchange
      .mockResolvedValueOnce(candles.slice(0, 20))
      .mockResolvedValueOnce(candles);

    const response = await ohlcvService.getCandles('BNT/USDT', '1h', 100, 'auto');

    expect(mocks.getPairSupport).toHaveBeenCalledWith(
      'BNT/USDT',
      ['binance', 'kraken', 'coinbase', 'bybit', 'kucoin', 'okx']
    );
    expect(mocks.getOHLCVFromExchange).toHaveBeenNthCalledWith(
      1,
      'binance',
      'BNT/USDT',
      '1h',
      100
    );
    expect(mocks.getOHLCVFromExchange).toHaveBeenNthCalledWith(
      2,
      'kraken',
      'BNT/USDT',
      '1h',
      100
    );
    expect(response.status).toBe('success');
    expect(response.exchangeUsed).toBe('kraken');
    expect(response.data).toHaveLength(30);
  });

  it('skips candle requests when no configured exchange lists the pair', async () => {
    mocks.getPairSupport.mockResolvedValue({
      binance: null,
      kraken: null,
      coinbase: null,
      bybit: null,
      kucoin: null,
      okx: null,
    });

    const response = await ohlcvService.getCandles('XTZ/USDT', '15m', 100, 'auto');

    expect(response.status).toBe('error');
    expect(response.error).toContain('No configured CEX lists XTZ/USDT');
    expect(mocks.getOHLCVFromExchange).not.toHaveBeenCalled();
  });

  it('marks seeded listings as unverified until candle history is fetched successfully', async () => {
    const symbol = 'SEEDCHECK';
    ohlcvService.seedDataSourceRegistry(symbol, ['binance']);

    expect(ohlcvService.getDataSourceRegistry(symbol)?.pairs[0]).toMatchObject({
      exchange: 'binance',
      hasOHLCV: false,
      lastVerified: 0,
    });

    mocks.getPairSupport.mockResolvedValue({
      binance: symbol,
      kraken: null,
      coinbase: null,
      bybit: null,
      kucoin: null,
      okx: null,
    });
    const candles = Array.from({ length: 30 }, (_, index) => [
      1_700_000_000_000 + index * 3_600_000,
      1,
      2,
      0.5,
      1.5,
      5,
    ]);

    const emptyResponse = await ohlcvService.getCandles(symbol, '1h', 30, 'auto');
    expect(emptyResponse.status).toBe('error');
    expect(ohlcvService.getDataSourceRegistry(symbol)?.pairs[0]?.hasOHLCV).toBe(false);

    mocks.getOHLCVFromExchange.mockResolvedValueOnce(candles);
    const successResponse = await ohlcvService.getCandles(symbol, '1h', 30, 'auto');

    expect(successResponse.status).toBe('success');
    expect(ohlcvService.getDataSourceRegistry(symbol)?.pairs[0]).toMatchObject({
      hasOHLCV: true,
    });
    expect(ohlcvService.getDataSourceRegistry(symbol)?.pairs[0]?.lastVerified).toBeGreaterThan(0);
  });
});
