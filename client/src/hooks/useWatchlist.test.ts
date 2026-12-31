import { describe, expect, it } from 'vitest';
import { parseMarketPrices } from './useWatchlist';

describe('parseMarketPrices', () => {
  it('reads the API prices map and normalizes tickers', () => {
    const prices = parseMarketPrices({
      prices: {
        btc: { price: 67250.5 },
        ETH: { price: 3200 },
      },
    });

    expect([...prices.entries()]).toEqual([
      ['BTC', 67250.5],
      ['ETH', 3200],
    ]);
  });

  it('omits unavailable and invalid prices', () => {
    const prices = parseMarketPrices({
      prices: {
        BTC: { price: null },
        ETH: { price: Number.NaN },
        SOL: { price: 0 },
      },
    });

    expect(prices.size).toBe(0);
  });
});
