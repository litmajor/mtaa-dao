import { describe, expect, it } from 'vitest';
import { CoinGeckoAdapter } from './coingecko-adapter';
import { MoolaAdapter } from './moola-adapter';

describe('Gateway adapter input validation', () => {
  it('returns clear errors instead of failing while joining missing price symbols', async () => {
    const coingecko = new CoinGeckoAdapter({ name: 'coingecko' });
    const moola = new MoolaAdapter({ name: 'moola' });

    const coingeckoResult = await coingecko.fetch('price', { symbol: 'BTC' });
    const moolaResult = await moola.fetch('price', { symbol: 'BTC' });

    expect(coingeckoResult.success).toBe(false);
    expect(coingeckoResult.error).toContain('symbols array');
    expect(moolaResult.success).toBe(false);
    expect(moolaResult.error).toContain('symbols array');
  });

  it('validates APY assets before using them to build the cache key', async () => {
    const moola = new MoolaAdapter({ name: 'moola' });
    const result = await moola.fetch('apy', {});

    expect(result.success).toBe(false);
    expect(result.error).toContain('assets array');
  });
});
