import { describe, expect, it } from 'vitest';
import {
  cusdUsdFromPoolRatio,
  humanRatioFromSqrtPriceX96,
  meanTickFromCumulatives,
  parseCusdPoolMinimumLiquidityUsd,
  summarizeCusdUniswapPools,
  type CeloCusdPoolObservation,
} from './celoCusdUniswapOracle';

const CUSD = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const CELO = '0x471EcE3750Da237f93B8E339c536989b8978a438';
const USDC = '0xceba9300f2b948710d2653dd7b07f33a8b32118c';

function poolObservation(overrides: Partial<CeloCusdPoolObservation>): CeloCusdPoolObservation {
  return {
    poolAddress: '0x0000000000000000000000000000000000000001',
    fee: 100,
    quote: 'CELO',
    priceUsd: 1,
    liquidityUsd: 0,
    asOf: 1_700_000_000_000,
    twapTick: -30_000,
    spotPriceUsd: 1,
    spotTwapDivergencePct: 0,
    observationCardinality: 1000,
    activeLiquidity: '1000',
    tokenBalances: { cusd: 1000, quote: 1000 },
    ...overrides,
  };
}

describe('Celo cUSD Uniswap valuation helpers', () => {
  it('defaults the pool liquidity floor to $10,000', () => {
    expect(parseCusdPoolMinimumLiquidityUsd('')).toBe(10_000);
    expect(parseCusdPoolMinimumLiquidityUsd('4500')).toBe(4_500);
    expect(parseCusdPoolMinimumLiquidityUsd('invalid')).toBeNull();
  });

  it('rounds negative mean ticks toward negative infinity', () => {
    expect(meanTickFromCumulatives([0n, -1_501n], 300)).toBe(-6);
  });

  it('uses integer sqrtPriceX96 squaring and adjusts for token decimals', () => {
    expect(humanRatioFromSqrtPriceX96(1n << 96n, 18, 6)).toBe(1_000_000_000_000);
  });

  it('converts both token orderings into cUSD/USD correctly', () => {
    expect(cusdUsdFromPoolRatio(CELO, CUSD, 0.05, 0.05)).toBeCloseTo(1);
    expect(cusdUsdFromPoolRatio(CUSD, CELO, 20, 0.05)).toBeCloseTo(1);
  });

  it('converts a USDm/USDC TWAP into USDm/USD using the USDC/USD reference', () => {
    const usdcUsd = 0.9998;
    const usdcPerUsdm = 1.0001;
    const expected = usdcPerUsdm * usdcUsd;

    expect(cusdUsdFromPoolRatio(CUSD, USDC, usdcPerUsdm, usdcUsd)).toBeCloseTo(expected);
    expect(cusdUsdFromPoolRatio(USDC, CUSD, 1 / usdcPerUsdm, usdcUsd)).toBeCloseTo(expected);
  });

  it('rejects the supplied shallow pools at the default floor and groups qualifying tiers as one source', () => {
    const pools = [
      poolObservation({ fee: 100, liquidityUsd: 4_797, priceUsd: 0.999 }),
      poolObservation({ fee: 3000, liquidityUsd: 5_229, priceUsd: 1.001 }),
    ];

    expect(summarizeCusdUniswapPools(pools, 10_000)).toBeNull();
    const lowered = summarizeCusdUniswapPools(pools, 4_000);
    expect(lowered?.pools).toHaveLength(2);
    expect(lowered?.priceUsd).toBe(1);
    expect(lowered?.liquidityUsd).toBe(5_229);
  });
});