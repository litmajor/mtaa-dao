import { ethers } from 'ethers';
import type { ChainlinkProvider } from './chainlinkFeedReader';

const CUSD = '0x765DE816845861e75A25fCA122bb6898B8B1282a'.toLowerCase();
const CELO = '0x471EcE3750Da237f93B8E339c536989b8978a438'.toLowerCase();
const USDC = '0xceba9300f2b948710d2653dd7b07f33a8b32118c'.toLowerCase();
const TWAP_WINDOW_SECONDS = 300;
const MAX_RPC_BLOCK_AGE_MS = 120_000;
const Q192 = 1n << 192n;
const RATIO_SCALE = 10n ** 30n;

const CUSD_UNISWAP_POOLS = [
  { address: '0x34757893070B0FC5de37AaF2844255fF90F7F1E0', fee: 100, quote: 'USDC' as const },
  { address: '0x2d70cBAbf4d8e61d5317b62cBe912935FD94e0FE', fee: 100, quote: 'CELO' as const },
  { address: '0x079e7A44F42E9cd2442C3B9536244be634e8f888', fee: 3000, quote: 'CELO' as const },
];

const POOL_ABI = [
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function observe(uint32[]) view returns (int56[],uint160[])',
];
const ERC20_ABI = [
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
];

export interface CeloCusdPoolObservation {
  poolAddress: string;
  fee: number;
  quote: 'CELO' | 'USDC';
  priceUsd: number;
  liquidityUsd: number;
  asOf: number;
  twapTick: number;
  spotPriceUsd: number;
  spotTwapDivergencePct: number;
  observationCardinality: number;
  activeLiquidity: string;
  tokenBalances: { cusd: number; quote: number };
}

export interface CeloCusdPoolReadResult {
  pools: CeloCusdPoolObservation[];
  rejectedPools: Array<{ poolAddress: string; fee: number; reason: string }>;
}

export function parseCusdPoolMinimumLiquidityUsd(raw?: string): number | null {
  const configured = raw ?? process.env.CUSD_POOL_MIN_LIQUIDITY_USD;
  if (configured === undefined || configured.trim() === '') return 10_000;
  const value = Number(configured);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function meanTickFromCumulatives(
  tickCumulatives: readonly bigint[],
  windowSeconds = TWAP_WINDOW_SECONDS
): number {
  if (tickCumulatives.length !== 2 || !Number.isSafeInteger(windowSeconds) || windowSeconds <= 0) {
    throw new Error('Invalid Uniswap observation window');
  }
  const delta = tickCumulatives[1] - tickCumulatives[0];
  const window = BigInt(windowSeconds);
  let meanTick = delta / window;
  if (delta < 0n && delta % window !== 0n) meanTick -= 1n;
  const tick = Number(meanTick);
  if (!Number.isSafeInteger(tick) || tick < -887272 || tick > 887272) {
    throw new Error('Uniswap TWAP tick is outside the supported range');
  }
  return tick;
}

export function humanRatioFromTick(
  tick: number,
  token0Decimals: number,
  token1Decimals: number
): number {
  return Math.pow(1.0001, tick) * Math.pow(10, token0Decimals - token1Decimals);
}

export function humanRatioFromSqrtPriceX96(
  sqrtPriceX96: bigint,
  token0Decimals: number,
  token1Decimals: number
): number {
  if (sqrtPriceX96 <= 0n) throw new Error('Invalid Uniswap sqrtPriceX96');
  const ratioScaled = (sqrtPriceX96 * sqrtPriceX96 * RATIO_SCALE) / Q192;
  const rawRatio = Number(ratioScaled) / Number(RATIO_SCALE);
  return rawRatio * Math.pow(10, token0Decimals - token1Decimals);
}

export function cusdUsdFromPoolRatio(
  token0: string,
  token1: string,
  humanToken1PerToken0: number,
  quoteUsd: number
): number {
  const token0Address = token0.toLowerCase();
  const token1Address = token1.toLowerCase();
  if (!Number.isFinite(humanToken1PerToken0) || humanToken1PerToken0 <= 0 || !Number.isFinite(quoteUsd) || quoteUsd <= 0) {
    throw new Error('Invalid Uniswap price inputs');
  }

  if (token0Address === CUSD && (token1Address === CELO || token1Address === USDC)) {
    return humanToken1PerToken0 * quoteUsd;
  }
  if (token1Address === CUSD && (token0Address === CELO || token0Address === USDC)) {
    return quoteUsd / humanToken1PerToken0;
  }
  throw new Error('Unexpected tokens in CUSD Uniswap pool');
}

function toTokenAmount(value: bigint, decimals: number): number {
  const amount = Number(ethers.formatUnits(value, decimals));
  if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid Uniswap pool token balance');
  return amount;
}

async function readPool(
  rpc: ethers.JsonRpcProvider,
  config: (typeof CUSD_UNISWAP_POOLS)[number],
  quoteUsd: number
): Promise<CeloCusdPoolObservation> {
  const code = await rpc.getCode(config.address);
  if (code === '0x') throw new Error('Pool contract has no code');

  const pool = new ethers.Contract(config.address, POOL_ABI, rpc);
  const [token0, token1, slot0, observation, activeLiquidity, block] = await Promise.all([
    pool.token0() as Promise<string>,
    pool.token1() as Promise<string>,
    pool.slot0() as Promise<any>,
    pool.observe([TWAP_WINDOW_SECONDS, 0]) as Promise<any>,
    pool.liquidity() as Promise<bigint>,
    rpc.getBlock('latest'),
  ]);
  const expectedQuote = config.quote === 'CELO' ? CELO : USDC;
  if (
    !((token0.toLowerCase() === CUSD && token1.toLowerCase() === expectedQuote) ||
      (token1.toLowerCase() === CUSD && token0.toLowerCase() === expectedQuote))
  ) {
    throw new Error('Pool token addresses do not match the configured pair');
  }
  if (!block) throw new Error('Latest Celo block unavailable');
  const asOf = block.timestamp * 1000;
  if (Date.now() - asOf > MAX_RPC_BLOCK_AGE_MS || asOf > Date.now() + 1_000) {
    throw new Error('Latest Celo block is stale or future-dated');
  }

  const observationCardinality = Number(slot0[3]);
  if (observationCardinality < 2) throw new Error('Pool has insufficient observation cardinality');
  const twapTick = meanTickFromCumulatives(observation[0].map((value: bigint) => BigInt(value)));
  const [token0Decimals, token1Decimals, token0Balance, token1Balance] = await Promise.all([
    new ethers.Contract(token0, ERC20_ABI, rpc).decimals() as Promise<number>,
    new ethers.Contract(token1, ERC20_ABI, rpc).decimals() as Promise<number>,
    new ethers.Contract(token0, ERC20_ABI, rpc).balanceOf(config.address) as Promise<bigint>,
    new ethers.Contract(token1, ERC20_ABI, rpc).balanceOf(config.address) as Promise<bigint>,
  ]);
  const decimals0 = Number(token0Decimals);
  const decimals1 = Number(token1Decimals);
  const twapRatio = humanRatioFromTick(twapTick, decimals0, decimals1);
  const spotRatio = humanRatioFromSqrtPriceX96(BigInt(slot0[0]), decimals0, decimals1);
  const priceUsd = cusdUsdFromPoolRatio(token0, token1, twapRatio, quoteUsd);
  const spotPriceUsd = cusdUsdFromPoolRatio(token0, token1, spotRatio, quoteUsd);
  const amount0 = toTokenAmount(BigInt(token0Balance), decimals0);
  const amount1 = toTokenAmount(BigInt(token1Balance), decimals1);
  const cusdBalance = token0.toLowerCase() === CUSD ? amount0 : amount1;
  const quoteBalance = token0.toLowerCase() === CUSD ? amount1 : amount0;
  const liquidityUsd = cusdBalance * priceUsd + quoteBalance * quoteUsd;
  const spotTwapDivergencePct = Math.abs(spotPriceUsd - priceUsd) / priceUsd * 100;

  if (![priceUsd, spotPriceUsd, liquidityUsd, spotTwapDivergencePct].every(Number.isFinite) || priceUsd <= 0) {
    throw new Error('Invalid calculated CUSD pool observation');
  }

  return {
    poolAddress: config.address,
    fee: config.fee,
    quote: config.quote,
    priceUsd,
    liquidityUsd,
    asOf,
    twapTick,
    spotPriceUsd,
    spotTwapDivergencePct,
    observationCardinality,
    activeLiquidity: BigInt(activeLiquidity).toString(),
    tokenBalances: { cusd: cusdBalance, quote: quoteBalance },
  };
}

export async function readCeloCusdUniswapPools(
  provider: ChainlinkProvider,
  referencePrices: { CELO?: number; USDC?: number }
): Promise<CeloCusdPoolReadResult> {
  return provider.call(async (rpc) => {
    const results = await Promise.all(CUSD_UNISWAP_POOLS.map(async (config) => {
      const quoteUsd = referencePrices[config.quote];
      if (!Number.isFinite(quoteUsd) || (quoteUsd ?? 0) <= 0) {
        return { config, error: `Missing ${config.quote}/USD reference price` };
      }
      try {
        return { config, pool: await readPool(rpc, config, quoteUsd!) };
      } catch (error) {
        return {
          config,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }));

    const pools: CeloCusdPoolObservation[] = [];
    const rejectedPools: CeloCusdPoolReadResult['rejectedPools'] = [];
    for (const result of results) {
      if ('pool' in result && result.pool) pools.push(result.pool);
      else rejectedPools.push({
        poolAddress: result.config.address,
        fee: result.config.fee,
        reason: result.error,
      });
    }
    return { pools, rejectedPools };
  });
}

export function summarizeCusdUniswapPools(
  pools: CeloCusdPoolObservation[],
  minLiquidityUsd: number
): { priceUsd: number; liquidityUsd: number; asOf: number; pools: CeloCusdPoolObservation[] } | null {
  if (!Number.isFinite(minLiquidityUsd) || minLiquidityUsd <= 0) return null;
  const eligible = pools.filter((pool) => pool.liquidityUsd >= minLiquidityUsd);
  if (eligible.length === 0) return null;

  const prices = eligible.map((pool) => pool.priceUsd).sort((a, b) => a - b);
  const middle = Math.floor(prices.length / 2);
  const priceUsd = prices.length % 2 === 0
    ? (prices[middle - 1] + prices[middle]) / 2
    : prices[middle];
  return {
    priceUsd,
    // Pools are one Uniswap source family; do not sum overlapping venue liquidity.
    liquidityUsd: Math.max(...eligible.map((pool) => pool.liquidityUsd)),
    asOf: Math.min(...eligible.map((pool) => pool.asOf)),
    pools: eligible,
  };
}