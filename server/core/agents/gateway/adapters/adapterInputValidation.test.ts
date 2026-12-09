import { describe, expect, it } from 'vitest';
import { CoinGeckoAdapter } from './coingecko-adapter';
import {
  MoolaAdapter,
  moolaOracleRatioToUsd,
  normalizeMoolaSymbols,
} from './moola-adapter';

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

  it('normalizes Moola cache symbols regardless of case or order', () => {
    expect(normalizeMoolaSymbols(['cUSD', ' CELO ', 'CUSD'])).toEqual(['CELO', 'CUSD']);
  });

  it('uses BigInt-scaled Moola oracle ratios without returning a precision-lost ratio', () => {
    const celoUnits = 1_000_000_000_000_000_000n;
    const cusdUnits = 20_570_701_191_434_442_306n;
    expect(moolaOracleRatioToUsd(cusdUnits, celoUnits, 0.04841411)).toBeCloseTo(0.9955, 3);
  });

  it('distinguishes unsupported symbol batches from RPC failures', async () => {
    const moola = new MoolaAdapter({ name: 'moola' });
    const result = await moola.fetch('price', { symbols: ['BNB', 'SOL', 'LTC'] });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No matching Celo oracle assets');
  });

  it('validates APY assets before using them to build the cache key', async () => {
    const moola = new MoolaAdapter({ name: 'moola' });
    const result = await moola.fetch('apy', {});

    expect(result.success).toBe(false);
    expect(result.error).toContain('assets array');
  });
});
