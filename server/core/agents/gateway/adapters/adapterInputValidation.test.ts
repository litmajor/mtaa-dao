import { describe, expect, it } from 'vitest';
import { CoinGeckoAdapter } from './coingecko-adapter';
import {
  MoolaAdapter,
  moolaOracleRatioToUsd,
  normalizeMoolaSymbols,
} from './moola-adapter';
import { UniswapAdapter } from './uniswap-adapter';
import { MentoAdapter } from './mento-adapter';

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
    expect(moola.supportsDataType('price', { symbols: ['BNB', 'SOL', 'LTC'] })).toBe(false);
    expect(moola.supportsDataType('price', { symbols: ['cUSD'] })).toBe(true);
  });

  it('does not route non-Celo symbols to the default Celo Uniswap subgraph', () => {
    const uniswap = new UniswapAdapter({ name: 'uniswap' });

    expect(uniswap.supportsDataType('price', { symbol: 'BNB' })).toBe(false);
    expect(uniswap.supportsDataType('price', { symbol: 'cUSD' })).toBe(true);
    expect(uniswap.supportsDataType('price', { symbol: 'BNB', chains: ['ethereum'] })).toBe(true);
  });

  it('validates APY assets before using them to build the cache key', async () => {
    const moola = new MoolaAdapter({ name: 'moola' });
    const result = await moola.fetch('apy', {});

    expect(result.success).toBe(false);
    expect(result.error).toContain('assets array');
  });

  it('rejects the same-token CUSD/cUSD Mento pair before querying the protocol', async () => {
    const mento = new MentoAdapter({ name: 'mento' });

    expect(mento.supportsDataType('price', { symbol: 'CUSD', quoteSymbol: 'cUSD' })).toBe(false);
    expect(mento.supportsDataType('liquidity', { symbol: 'CUSD', quoteSymbol: 'cUSD' })).toBe(false);
    expect(mento.supportsDataType('price', { symbol: 'CELO', quoteSymbol: 'cUSD' })).toBe(true);

    const price = await mento.fetch('price', { symbol: 'CUSD', quoteSymbol: 'cUSD' });
    const liquidity = await mento.fetch('liquidity', { symbol: 'CUSD', quoteSymbol: 'cUSD' });

    expect(price.success).toBe(false);
    expect(price.error).toContain('same token');
    expect(liquidity.success).toBe(false);
    expect(liquidity.error).toContain('same token');
  });
});
