import { ethers } from 'ethers';
import type { ChainlinkFeedConfig, ChainlinkFeedReader, ChainlinkProvider } from './chainlinkFeedReader';
import {
  decimalStringToFiniteNumber,
  decimalToScaledInteger,
  normalizeDecimalString,
} from './exactDecimal';

export const CUSD_COMPOSITE_AUTHORITY_ID = 'celo-usdm-usdt-twap-chainlink';
export const CUSD_COMPOSITE_POLICY_VERSION = 'cusd-composite-policy-v1';

const CELO_CHAIN_ID = 42220;
const USDm = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const USDT = '0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e';
const POOL = '0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f';
const FACTORY = '0xAfE208a311B21f13EF87E33A90049fC17A7acDEc';
const QUOTER = '0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8';
const USDT_USD_FEED = '0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02';
const TOKEN0_DECIMALS = 6;
const TOKEN1_DECIMALS = 18;
const POOL_FEE = 100;
const TICK_SPACING = 1;
const TWAP_WINDOW_SECONDS = 300;
const STRICT_MAX_AGE_MS = 60_000;
const MIN_BALANCE_MARKED_LIQUIDITY_USD = 10_000n;
const PRICE_SCALE = 10n ** 18n;
const TICK_RATIO_SCALE = 10n ** 60n;
const Q192 = 1n << 192n;
const FEE_DENOMINATOR = 1_000_000n;
const OBSERVATION_MODULUS = 1n << 32n;
const SWAP_TOPIC = ethers.id('Swap(address,address,int256,int256,uint160,uint128,int24)');

const POOL_ABI = [
  'function factory() view returns(address)',
  'function token0() view returns(address)',
  'function token1() view returns(address)',
  'function fee() view returns(uint24)',
  'function tickSpacing() view returns(int24)',
  'function liquidity() view returns(uint128)',
  'function slot0() view returns(uint160,int24,uint16,uint16,uint16,uint8,bool)',
  'function observe(uint32[]) view returns(int56[],uint160[])',
  'function observations(uint256) view returns(uint32,int56,uint160,bool)',
];
const FACTORY_ABI = ['function getPool(address,address,uint24) view returns(address)'];
const ERC20_ABI = [
  'function decimals() view returns(uint8)',
  'function balanceOf(address) view returns(uint256)',
];
const QUOTER_ABI = [
  'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns(uint256,uint160,uint32,uint256)',
];

export interface CUsdCompositeActivationPolicy {
  enabled: boolean;
  architectureApprovalReference: string | null;
  singleAuthorityRiskApprovalReference: string | null;
  productionRpcIdentityApproved: boolean;
  productionFeedConfigurationApproved: boolean;
  poolConfigurationApproved: boolean;
  deployedOracleAndVaultReferencesVerified: boolean;
  stagingIntegrationVerified: boolean;
  migration084VerifiedInStaging: boolean;
  maxSupportedNotionalUsd: string | null;
  requiredDepthNotionalsUsd: string[];
  maxExecutionCostBps: number | null;
  maxSpotTwapDeviationBps: number | null;
  activityScanMaxBlocks: number | null;
}

export const DEFAULT_CUSD_COMPOSITE_ACTIVATION_POLICY: Readonly<CUsdCompositeActivationPolicy> =
  Object.freeze({
    enabled: false,
    architectureApprovalReference: 'phase-2.0-owner-approved-architecture',
    singleAuthorityRiskApprovalReference: null,
    productionRpcIdentityApproved: false,
    productionFeedConfigurationApproved: false,
    poolConfigurationApproved: false,
    deployedOracleAndVaultReferencesVerified: false,
    stagingIntegrationVerified: false,
    migration084VerifiedInStaging: false,
    maxSupportedNotionalUsd: null,
    requiredDepthNotionalsUsd: [],
    maxExecutionCostBps: null,
    maxSpotTwapDeviationBps: null,
    activityScanMaxBlocks: null,
  });

export interface CUsdCompositeQuoteEvidence {
  authorityId: typeof CUSD_COMPOSITE_AUTHORITY_ID;
  policyVersion: string;
  assetAddress: string;
  chainId: number;
  poolAddress: string;
  factoryAddress: string;
  token0: { address: string; decimals: number };
  token1: { address: string; decimals: number };
  fee: number;
  tickSpacing: number;
  twapWindowSeconds: number;
  meanTick: number;
  usdMPerUsdtFixed18: string;
  usdtPerUsdMFixed18: string;
  spotUsdMPerUsdtFixed18: string;
  block: { number: number; hash: string; timestamp: number };
  observation: {
    index: number;
    timestamp: number;
    ageSeconds: number;
    tickCumulative: string;
    secondsPerLiquidityCumulativeX128: string;
  };
  swap: { blockNumber: number; blockHash: string; timestamp: number; ageSeconds: number };
  chainlink: {
    address: string;
    description: string;
    roundId: string;
    answer: string;
    decimals: number;
    updatedAt: number;
    ageSeconds: number;
    answeredInRound: string;
    heartbeatSeconds: number;
  };
  priceUsdFixed18: string;
  priceUsdExact: string;
  balanceMarkedLiquidityUsdFixed18: string;
  quoter: Array<{
    notionalUsd: string;
    direction: 'USDT_TO_USDM' | 'USDM_TO_USDT';
    amountInRaw: string;
    amountOutRaw: string;
    expectedOutAfterFeeRaw: string;
    executionCostBps: string;
  }>;
  validationResults: Record<string, true>;
  dependencyIds: string[];
}

export interface CUsdCompositeValuation {
  priceUsd: number;
  priceUsdExact: string;
  asOf: number;
  evidence: CUsdCompositeQuoteEvidence;
}

export type CUsdCompositeResult =
  | { available: true; valuation: CUsdCompositeValuation }
  | { available: false; reasons: string[] };

export function isValidCUsdCompositeEvidence(
  value: unknown,
  priceUsd: number,
  priceUsdExact: string | null | undefined,
): value is CUsdCompositeQuoteEvidence {
  if (!value || typeof value !== 'object' || !priceUsdExact) return false;
  const evidence = value as Partial<CUsdCompositeQuoteEvidence>;
  const requiredChecks = [
    'network',
    'tokenIdentityAndDecimals',
    'poolFactoryAndOrdering',
    'poolFeeAndTickSpacing',
    'rpcBlockFreshness',
    'twapCalculation',
    'poolObservationFreshness',
    'swapActivityFreshness',
    'chainlinkRoundAndHeartbeat',
    'balanceMarkedLiquidity',
    'twoWayExecutableDepth',
    'spotTwapDeviation',
    'activationPolicy',
  ];
  const dependencies = evidence.dependencyIds;
  const chainlink = evidence.chainlink;
  const block = evidence.block;
  const observation = evidence.observation;
  const swap = evidence.swap;
  const quoteRows = Array.isArray(evidence.quoter) ? evidence.quoter : [];
  const quoteDirections = new Set(quoteRows.map((quote) => quote?.direction));
  const normalizedPrice = (() => {
    try {
      return normalizeDecimalString(priceUsdExact);
    } catch {
      return null;
    }
  })();
  const convertedPrice = decimalStringToFiniteNumber(priceUsdExact);
  if (
    evidence.authorityId !== CUSD_COMPOSITE_AUTHORITY_ID ||
    evidence.policyVersion !== CUSD_COMPOSITE_POLICY_VERSION ||
    typeof evidence.assetAddress !== 'string' ||
    evidence.assetAddress.toLowerCase() !== USDm.toLowerCase() ||
    evidence.chainId !== CELO_CHAIN_ID ||
    typeof evidence.poolAddress !== 'string' ||
    evidence.poolAddress.toLowerCase() !== POOL.toLowerCase() ||
    typeof evidence.factoryAddress !== 'string' ||
    evidence.factoryAddress.toLowerCase() !== FACTORY.toLowerCase() ||
    typeof evidence.token0?.address !== 'string' ||
    evidence.token0.address.toLowerCase() !== USDT.toLowerCase() ||
    evidence.token0?.decimals !== TOKEN0_DECIMALS ||
    typeof evidence.token1?.address !== 'string' ||
    evidence.token1.address.toLowerCase() !== USDm.toLowerCase() ||
    evidence.token1?.decimals !== TOKEN1_DECIMALS ||
    evidence.fee !== POOL_FEE ||
    evidence.tickSpacing !== TICK_SPACING ||
    evidence.twapWindowSeconds !== TWAP_WINDOW_SECONDS ||
    !block ||
    !Number.isSafeInteger(block.number) ||
    !/^0x[0-9a-f]{64}$/i.test(block.hash) ||
    !Number.isSafeInteger(block.timestamp) ||
    !observation ||
    !Number.isSafeInteger(observation.timestamp) ||
    !Number.isSafeInteger(observation.ageSeconds) ||
    observation.ageSeconds < 0 ||
    observation.ageSeconds !== block.timestamp - observation.timestamp ||
    observation.ageSeconds * 1000 > STRICT_MAX_AGE_MS ||
    !swap ||
    !Number.isSafeInteger(swap.blockNumber) ||
    !/^0x[0-9a-f]{64}$/i.test(swap.blockHash) ||
    !Number.isSafeInteger(swap.timestamp) ||
    !Number.isSafeInteger(swap.ageSeconds) ||
    swap.ageSeconds < 0 ||
    swap.ageSeconds !== block.timestamp - swap.timestamp ||
    swap.ageSeconds * 1000 > STRICT_MAX_AGE_MS ||
    !chainlink ||
    typeof chainlink.address !== 'string' ||
    chainlink.address.toLowerCase() !== USDT_USD_FEED.toLowerCase() ||
    chainlink.description !== 'USDT / USD' ||
    !/^\d+$/.test(chainlink.roundId) ||
    !/^\d+$/.test(chainlink.answer) ||
    BigInt(chainlink.answer) <= 0n ||
    !/^\d+$/.test(chainlink.answeredInRound) ||
    BigInt(chainlink.answeredInRound) < BigInt(chainlink.roundId) ||
    chainlink.decimals !== 8 ||
    !Number.isSafeInteger(chainlink.updatedAt) ||
    chainlink.updatedAt > block.timestamp ||
    !Number.isSafeInteger(chainlink.ageSeconds) ||
    chainlink.ageSeconds !== block.timestamp - chainlink.updatedAt ||
    !Number.isSafeInteger(chainlink.heartbeatSeconds) ||
    chainlink.heartbeatSeconds <= 0 ||
    chainlink.ageSeconds < 0 ||
    chainlink.ageSeconds * 1000 > STRICT_MAX_AGE_MS ||
    evidence.priceUsdExact !== priceUsdExact ||
    !/^\d+$/.test(evidence.priceUsdFixed18 ?? '') ||
    normalizedPrice === null ||
    decimalToScaledInteger(priceUsdExact, 18).toString() !== evidence.priceUsdFixed18 ||
    convertedPrice === null ||
    convertedPrice <= 0 ||
    convertedPrice !== priceUsd ||
    !Array.isArray(dependencies) ||
    !dependencies.every((dependency) => typeof dependency === 'string' && dependency.length > 0) ||
    !dependencies.includes(`authority:${CUSD_COMPOSITE_AUTHORITY_ID}`) ||
    !dependencies.includes(`pool:${POOL.toLowerCase()}`) ||
    !dependencies.includes(`chainlink-feed:${USDT_USD_FEED.toLowerCase()}`) ||
    !dependencies.includes(`chainlink-round:${chainlink.roundId}`) ||
    !dependencies.includes(`block:${block.number}:${block.hash.toLowerCase()}`) ||
    !evidence.validationResults ||
    requiredChecks.some((check) => evidence.validationResults?.[check] !== true) ||
    Object.values(evidence.validationResults).some((passed) => passed !== true) ||
    quoteRows.length === 0 ||
    quoteRows.some((quote) =>
      !quote ||
      typeof quote.notionalUsd !== 'string' ||
      !/^\d+(?:\.\d+)?$/.test(quote.notionalUsd) ||
      decimalStringToFiniteNumber(quote.notionalUsd) === null ||
      decimalStringToFiniteNumber(quote.notionalUsd)! <= 0 ||
      !/^\d+$/.test(quote.amountInRaw) ||
      BigInt(quote.amountInRaw) <= 0n ||
      !/^\d+$/.test(quote.amountOutRaw) ||
      BigInt(quote.amountOutRaw) <= 0n ||
      !/^\d+$/.test(quote.expectedOutAfterFeeRaw) ||
      BigInt(quote.expectedOutAfterFeeRaw) <= 0n ||
      !/^\d+$/.test(quote.executionCostBps) ||
      BigInt(quote.executionCostBps) < 0n
    ) ||
    !quoteDirections.has('USDT_TO_USDM') ||
    !quoteDirections.has('USDM_TO_USDT')
  ) {
    return false;
  }
  return true;
}

function isValidAddress(value: string): boolean {
  return /^0x[0-9a-f]{40}$/i.test(value);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n || numerator < 0n) throw new Error('Invalid fixed-point division');
  return (numerator + denominator - 1n) / denominator;
}

function pow10(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`Unsupported token decimals: ${decimals}`);
  }
  return 10n ** BigInt(decimals);
}

export function tickRatioFixed(tick: number): bigint {
  if (!Number.isInteger(tick) || tick < -887272 || tick > 887272) {
    throw new Error('Uniswap tick is outside the supported range');
  }

  let exponent = Math.abs(tick);
  let factor = TICK_RATIO_SCALE * 10_001n / 10_000n;
  let ratio = TICK_RATIO_SCALE;
  while (exponent > 0) {
    if (exponent % 2 === 1) ratio = ratio * factor / TICK_RATIO_SCALE;
    exponent = Math.floor(exponent / 2);
    if (exponent > 0) factor = factor * factor / TICK_RATIO_SCALE;
  }
  if (tick < 0) {
    if (ratio === 0n) throw new Error('Uniswap tick ratio underflow');
    ratio = TICK_RATIO_SCALE * TICK_RATIO_SCALE / ratio;
  }
  if (ratio <= 0n) throw new Error('Uniswap tick ratio is invalid');
  return ratio;
}

export function humanRatioFromTickFixed(tick: number, decimals0: number, decimals1: number): bigint {
  const rawRatio = tickRatioFixed(tick);
  const difference = decimals0 - decimals1;
  const ratio = difference >= 0
    ? rawRatio * pow10(difference)
    : rawRatio / pow10(-difference);
  if (ratio <= 0n) throw new Error('Uniswap human price underflow');
  return ratio;
}

export function calculateCUsdCompositePriceFixed18(
  meanTick: number,
  token0Decimals: number,
  token1Decimals: number,
  chainlinkAnswer: bigint,
  chainlinkDecimals: number,
): {
  usdMPerUsdtFixed18: bigint;
  usdtPerUsdMFixed18: bigint;
  priceUsdFixed18: bigint;
} {
  if (chainlinkAnswer <= 0n) throw new Error('Chainlink answer must be positive');
  const token1PerToken0 = humanRatioFromTickFixed(meanTick, token0Decimals, token1Decimals);
  const usdMPerUsdtFixed18 = token1PerToken0 * PRICE_SCALE / TICK_RATIO_SCALE;
  const usdtPerUsdMFixed18 = TICK_RATIO_SCALE * PRICE_SCALE / token1PerToken0;
  const usdtUsdFixed18 = chainlinkAnswer * PRICE_SCALE / pow10(chainlinkDecimals);
  const priceUsdFixed18 = usdtPerUsdMFixed18 * usdtUsdFixed18 / PRICE_SCALE;
  if (usdMPerUsdtFixed18 <= 0n || usdtPerUsdMFixed18 <= 0n || priceUsdFixed18 <= 0n) {
    throw new Error('Composite price calculation underflow');
  }
  return { usdMPerUsdtFixed18, usdtPerUsdMFixed18, priceUsdFixed18 };
}

function humanRatioFromSqrtPriceFixed(
  sqrtPriceX96: bigint,
  decimals0: number,
  decimals1: number,
): bigint {
  if (sqrtPriceX96 <= 0n) throw new Error('Invalid Uniswap sqrtPriceX96');
  const difference = decimals0 - decimals1;
  const numerator = sqrtPriceX96 * sqrtPriceX96 * TICK_RATIO_SCALE;
  const denominator = Q192;
  const rawFixed = numerator / denominator;
  const ratio = difference >= 0
    ? rawFixed * pow10(difference)
    : rawFixed / pow10(-difference);
  if (ratio <= 0n) throw new Error('Uniswap spot price underflow');
  return ratio;
}

export function meanTickFromCumulatives(
  start: bigint,
  end: bigint,
  windowSeconds = TWAP_WINDOW_SECONDS,
): number {
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds <= 0) {
    throw new Error('Invalid Uniswap observation window');
  }
  const delta = end - start;
  const window = BigInt(windowSeconds);
  let mean = delta / window;
  if (delta < 0n && delta % window !== 0n) mean -= 1n;
  const tick = Number(mean);
  if (!Number.isSafeInteger(tick) || tick < -887272 || tick > 887272) {
    throw new Error('Uniswap TWAP tick is outside the supported range');
  }
  return tick;
}

export function fixed18ToDecimal(value: bigint): string {
  if (value < 0n) throw new Error('Negative USD price is invalid');
  const whole = value / PRICE_SCALE;
  const fraction = (value % PRICE_SCALE).toString().padStart(18, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function parseUsdNotional(value: string): bigint {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(value)) {
    throw new Error(`Invalid USD notional: ${value}`);
  }
  const [whole, fraction = ''] = value.split('.');
  const fixed = BigInt(whole) * PRICE_SCALE +
    BigInt((fraction + '0'.repeat(18)).slice(0, 18));
  if (fixed <= 0n) throw new Error('USD notional must be positive');
  return fixed;
}

export function getCUsdCompositeActivationBlockers(
  policy: CUsdCompositeActivationPolicy,
  feed: ChainlinkFeedConfig | undefined,
): string[] {
  const blockers: string[] = [];
  if (!policy.enabled) blockers.push('composite authority is disabled');
  if (!policy.architectureApprovalReference?.trim()) blockers.push('architecture approval reference is missing');
  if (!policy.singleAuthorityRiskApprovalReference?.trim()) blockers.push('single-authority risk approval is missing');
  if (!policy.productionRpcIdentityApproved) blockers.push('production RPC identity is not approved');
  if (!policy.productionFeedConfigurationApproved) blockers.push('production Chainlink feed configuration is not approved');
  if (!policy.poolConfigurationApproved) blockers.push('pool and token configuration is not approved');
  if (!policy.deployedOracleAndVaultReferencesVerified) blockers.push('deployed oracle and vault references are not verified');
  if (!policy.stagingIntegrationVerified) blockers.push('staging integration is not verified');
  if (!policy.migration084VerifiedInStaging) blockers.push('migration 084 is not verified in staging');
  if (!policy.maxSupportedNotionalUsd) blockers.push('maximum supported exposure notional is not configured');
  if (!policy.requiredDepthNotionalsUsd.length) blockers.push('required executable-depth notionals are not configured');
  if (!Number.isSafeInteger(policy.maxExecutionCostBps) || (policy.maxExecutionCostBps ?? 0) < 0) {
    blockers.push('maximum execution-cost basis points are not configured');
  }
  if (!Number.isSafeInteger(policy.maxSpotTwapDeviationBps) || (policy.maxSpotTwapDeviationBps ?? 0) < 0) {
    blockers.push('maximum spot/TWAP deviation is not configured');
  }
  if (!Number.isSafeInteger(policy.activityScanMaxBlocks) || (policy.activityScanMaxBlocks ?? 0) <= 0) {
    blockers.push('approved activity-scan block bound is not configured');
  }
  if (
    !feed ||
    feed.symbol !== 'USDT' ||
    feed.chainId !== CELO_CHAIN_ID ||
    feed.address.toLowerCase() !== USDT_USD_FEED.toLowerCase() ||
    feed.expectedDescription !== 'USDT / USD' ||
    feed.kind !== 'direct' ||
    feed.mode !== 'quorum' ||
    !Number.isSafeInteger(feed.heartbeatSeconds) ||
    feed.heartbeatSeconds <= 0
  ) {
    blockers.push('the approved Celo USDT/USD Chainlink quorum feed is unavailable or mismatched');
  }

  if (policy.maxSupportedNotionalUsd) {
    try {
      const maximum = parseUsdNotional(policy.maxSupportedNotionalUsd);
      if (policy.requiredDepthNotionalsUsd.some((value) => parseUsdNotional(value) > maximum)) {
        blockers.push('a required depth notional exceeds the configured maximum');
      }
    } catch (error) {
      blockers.push(error instanceof Error ? error.message : String(error));
    }
  }
  for (const notional of policy.requiredDepthNotionalsUsd) {
    try {
      parseUsdNotional(notional);
    } catch (error) {
      blockers.push(error instanceof Error ? error.message : String(error));
    }
  }
  return [...new Set(blockers)];
}

interface CeloBlock {
  number: number;
  hash: string;
  timestamp: number;
}

interface SwapActivity {
  blockNumber: number;
  blockHash: string;
  timestamp: number;
}

async function findActivityStartBlock(
  rpc: ethers.JsonRpcProvider,
  head: CeloBlock,
  maxBlocks: number,
  maxAgeMs: number,
): Promise<number> {
  let span = Math.min(maxBlocks, 256);
  while (true) {
    const fromBlock = Math.max(0, head.number - span);
    const firstBlock = await rpc.getBlock(fromBlock);
    if (!firstBlock) throw new Error('Could not establish the on-chain activity scan window');
    if (head.timestamp - firstBlock.timestamp >= maxAgeMs / 1000) return fromBlock;
    if (span >= maxBlocks || fromBlock === 0) {
      throw new Error(`Configured activity scan window does not cover the strict ${maxAgeMs}ms interval`);
    }
    span = Math.min(maxBlocks, span * 2);
  }
}

async function readRecentSwap(
  rpc: ethers.JsonRpcProvider,
  head: CeloBlock,
  maxBlocks: number,
  maxAgeMs: number,
): Promise<SwapActivity> {
  const fromBlock = await findActivityStartBlock(rpc, head, maxBlocks, maxAgeMs);
  const logs = await rpc.getLogs({
    address: POOL,
    fromBlock,
    toBlock: head.number,
    topics: [SWAP_TOPIC],
  });
  const latest = [...logs].sort((a, b) => b.blockNumber - a.blockNumber)[0];
  if (!latest) throw new Error('No on-chain Swap activity was found in the strict freshness window');
  const block = await rpc.getBlock(latest.blockNumber);
  if (!block?.hash || block.hash.toLowerCase() !== latest.blockHash.toLowerCase()) {
    throw new Error('Latest pool Swap block could not be verified');
  }
  const ageSeconds = head.timestamp - block.timestamp;
  if (ageSeconds < 0 || ageSeconds * 1000 > maxAgeMs) {
    throw new Error(`Latest pool Swap activity is stale or future-dated (${ageSeconds}s)`);
  }
  return { blockNumber: latest.blockNumber, blockHash: latest.blockHash, timestamp: block.timestamp };
}

export function ageOfObservation(blockTimestamp: number, observationTimestamp: number): number {
  const blockTime32 = BigInt(blockTimestamp) % OBSERVATION_MODULUS;
  const observationTime32 = BigInt(observationTimestamp);
  return Number((blockTime32 - observationTime32 + OBSERVATION_MODULUS) % OBSERVATION_MODULUS);
}

function abs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function notionalToRawAmount(notionalUsdFixed: bigint, priceUsdFixed: bigint, decimals: number): bigint {
  if (priceUsdFixed <= 0n) throw new Error('Asset USD price must be positive');
  return ceilDiv(notionalUsdFixed * pow10(decimals), priceUsdFixed);
}

function expectedOutputAfterFee(
  amountInRaw: bigint,
  inputDecimals: number,
  inputPriceUsdFixed: bigint,
  outputDecimals: number,
  outputPriceUsdFixed: bigint,
): bigint {
  const gross = amountInRaw * inputPriceUsdFixed * pow10(outputDecimals) /
    (pow10(inputDecimals) * outputPriceUsdFixed);
  return gross * BigInt(1_000_000 - POOL_FEE) / FEE_DENOMINATOR;
}

async function quoteExactInput(
  quoter: ethers.Contract,
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
  blockNumber: number,
): Promise<bigint> {
  const result = await quoter.quoteExactInputSingle.staticCall(
    {
      tokenIn,
      tokenOut,
      amountIn,
      fee: POOL_FEE,
      sqrtPriceLimitX96: 0n,
    },
    { blockTag: blockNumber },
  );
  const amountOut: bigint = result.amountOut ?? result[0];
  if (amountOut <= 0n) throw new Error('Quoter returned a non-positive amount');
  return amountOut;
}

function makeUnavailable(...reasons: string[]): CUsdCompositeResult {
  return { available: false, reasons: [...new Set(reasons.filter(Boolean))] };
}

export async function readCeloCusdCompositeValuation(options: {
  provider: ChainlinkProvider;
  chainlinkReader: ChainlinkFeedReader;
  chainlinkFeed: ChainlinkFeedConfig | undefined;
  policy: CUsdCompositeActivationPolicy;
  maxAgeMs?: number;
  nowMs?: number;
}): Promise<CUsdCompositeResult> {
  const { provider, chainlinkReader, chainlinkFeed, policy } = options;
  const maxAgeMs = options.maxAgeMs ?? STRICT_MAX_AGE_MS;
  const nowMs = options.nowMs ?? Date.now();
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    return makeUnavailable('Strict valuation maximum age is invalid');
  }
  const blockers = getCUsdCompositeActivationBlockers(policy, chainlinkFeed);
  if (blockers.length) return makeUnavailable(...blockers);

  try {
    return await provider.call(async (rpc) => {
      const chainIdHex = await rpc.send('eth_chainId', []);
      const chainId = Number(BigInt(chainIdHex));
      if (chainId !== CELO_CHAIN_ID) return makeUnavailable(`Wrong network: expected ${CELO_CHAIN_ID}, received ${chainId}`);

      const headBlock = await rpc.getBlock('latest');
      if (!headBlock?.hash) return makeUnavailable('Latest Celo block or its hash is unavailable');
      const block: CeloBlock = {
        number: headBlock.number,
        hash: headBlock.hash,
        timestamp: headBlock.timestamp,
      };
      const rpcAgeMs = nowMs - block.timestamp * 1000;
      if (rpcAgeMs < -1_000 || rpcAgeMs > maxAgeMs) {
        return makeUnavailable(`RPC block is stale or future-dated (${rpcAgeMs}ms)`);
      }

      const codeAddresses = [USDm, USDT, POOL, FACTORY, QUOTER, USDT_USD_FEED];
      const code = await Promise.all(codeAddresses.map((address) => rpc.getCode(address, block.number)));
      const missingCode = codeAddresses.filter((_, index) => code[index] === '0x');
      if (missingCode.length) return makeUnavailable(`Missing contract bytecode at pinned block: ${missingCode.join(', ')}`);

      const pool = new ethers.Contract(POOL, POOL_ABI, rpc);
      const factory = new ethers.Contract(FACTORY, FACTORY_ABI, rpc);
      const token0 = new ethers.Contract(USDT, ERC20_ABI, rpc);
      const token1 = new ethers.Contract(USDm, ERC20_ABI, rpc);
      const [
        reportedFactory,
        reportedToken0,
        reportedToken1,
        feeValue,
        spacingValue,
        liquidity,
        slot0,
      ] = await Promise.all([
        pool.factory({ blockTag: block.number }) as Promise<string>,
        pool.token0({ blockTag: block.number }) as Promise<string>,
        pool.token1({ blockTag: block.number }) as Promise<string>,
        pool.fee({ blockTag: block.number }) as Promise<bigint>,
        pool.tickSpacing({ blockTag: block.number }) as Promise<bigint>,
        pool.liquidity({ blockTag: block.number }) as Promise<bigint>,
        pool.slot0({ blockTag: block.number }) as Promise<readonly [bigint, bigint, bigint, bigint, bigint, bigint, boolean]>,
      ]);
      const fee = Number(feeValue);
      const spacing = Number(spacingValue);
      if (reportedFactory.toLowerCase() !== FACTORY.toLowerCase()) {
        return makeUnavailable('Pool factory address does not match the approved factory');
      }
      if (
        reportedToken0.toLowerCase() !== USDT.toLowerCase() ||
        reportedToken1.toLowerCase() !== USDm.toLowerCase()
      ) {
        return makeUnavailable('Pool token addresses or ordering do not match the approved pair');
      }
      const factoryPool = await factory.getPool(USDT, USDm, POOL_FEE, { blockTag: block.number }) as string;
      if (factoryPool.toLowerCase() !== POOL.toLowerCase()) {
        return makeUnavailable('Factory lookup does not resolve to the approved pool');
      }
      if (fee !== POOL_FEE || spacing !== TICK_SPACING) {
        return makeUnavailable(`Pool fee or tick spacing mismatch (${fee}/${spacing})`);
      }
      const [decimals0Value, decimals1Value] = await Promise.all([
        token0.decimals({ blockTag: block.number }) as Promise<number>,
        token1.decimals({ blockTag: block.number }) as Promise<number>,
      ]);
      const decimals0 = Number(decimals0Value);
      const decimals1 = Number(decimals1Value);
      if (decimals0 !== TOKEN0_DECIMALS || decimals1 !== TOKEN1_DECIMALS) {
        return makeUnavailable(`Token decimal mismatch (${decimals0}/${decimals1})`);
      }

      const feed = chainlinkFeed!;
      const chainlink = await chainlinkReader.readAtBlock(feed, block);
      if (chainlink.address.toLowerCase() !== USDT_USD_FEED.toLowerCase()) {
        return makeUnavailable('Chainlink feed address does not match the approved USDT/USD feed');
      }
      if (chainlink.description !== 'USDT / USD' || chainlink.decimals !== 8) {
        return makeUnavailable('Chainlink feed description or decimals do not match the approved feed');
      }
      const chainlinkAgeMs = (block.timestamp * 1000) - chainlink.updatedAtMs;
      if (chainlinkAgeMs < 0 || chainlinkAgeMs > maxAgeMs) {
        return makeUnavailable(`Chainlink observation exceeds the strict ${maxAgeMs}ms age limit (${chainlinkAgeMs}ms)`);
      }

      const observationIndex = Number(slot0[2]);
      const [observation, cumulatives, balance0, balance1] = await Promise.all([
        pool.observations(observationIndex, { blockTag: block.number }) as Promise<readonly [bigint, bigint, bigint, boolean]>,
        pool.observe([TWAP_WINDOW_SECONDS, 0], { blockTag: block.number }) as Promise<readonly [readonly bigint[], readonly bigint[]]>,
        token0.balanceOf(POOL, { blockTag: block.number }) as Promise<bigint>,
        token1.balanceOf(POOL, { blockTag: block.number }) as Promise<bigint>,
      ]);
      if (!observation[3]) return makeUnavailable('Latest pool observation is not initialized');
      if (cumulatives[0].length !== 2 || cumulatives[1].length !== 2) {
        return makeUnavailable('Uniswap observe returned malformed TWAP cumulatives');
      }
      const observationTimestamp = Number(observation[0]);
      const observationAgeSeconds = ageOfObservation(block.timestamp, observationTimestamp);
      if (observationAgeSeconds * 1000 > maxAgeMs) {
        return makeUnavailable(`Latest initialized pool observation is stale (${observationAgeSeconds}s)`);
      }

      const meanTick = meanTickFromCumulatives(
        BigInt(cumulatives[0][0]),
        BigInt(cumulatives[0][1]),
        TWAP_WINDOW_SECONDS,
      );
      const tickRatio = humanRatioFromTickFixed(meanTick, decimals0, decimals1);
      const spotRatio = humanRatioFromSqrtPriceFixed(BigInt(slot0[0]), decimals0, decimals1);
      const usdMPerUsdtFixed18 = tickRatio * PRICE_SCALE / TICK_RATIO_SCALE;
      const spotUsdMPerUsdtFixed18 = spotRatio * PRICE_SCALE / TICK_RATIO_SCALE;
      const usdtPerUsdMFixed18 = TICK_RATIO_SCALE * PRICE_SCALE / tickRatio;
      const spotTwapDeviationBps = abs(spotUsdMPerUsdtFixed18 - usdMPerUsdtFixed18) *
        10_000n / usdMPerUsdtFixed18;
      if (spotTwapDeviationBps > BigInt(policy.maxSpotTwapDeviationBps!)) {
        return makeUnavailable(`Spot/TWAP deviation exceeds approved limit (${spotTwapDeviationBps} bps)`);
      }

      const compositePrice = calculateCUsdCompositePriceFixed18(
        meanTick,
        decimals0,
        decimals1,
        BigInt(chainlink.answerRaw),
        chainlink.decimals,
      );
      const chainlinkPriceFixed18 = BigInt(chainlink.answerRaw) * PRICE_SCALE /
        pow10(chainlink.decimals);
      const priceUsdFixed18 = compositePrice.priceUsdFixed18;
      if (priceUsdFixed18 <= 0n) return makeUnavailable('Composite USDm/USD price is non-positive');

      const markedLiquidityUsdFixed18 =
        BigInt(balance0) * chainlinkPriceFixed18 / pow10(decimals0) +
        BigInt(balance1) * priceUsdFixed18 / pow10(decimals1);
      if (markedLiquidityUsdFixed18 < MIN_BALANCE_MARKED_LIQUIDITY_USD * PRICE_SCALE) {
        return makeUnavailable('Pool balance-marked liquidity is below the unchanged $10,000 floor');
      }
      if (BigInt(liquidity) <= 0n) return makeUnavailable('Pool active liquidity is not positive');

      const swap = await readRecentSwap(rpc, block, policy.activityScanMaxBlocks!, maxAgeMs);
      const quoter = new ethers.Contract(QUOTER, QUOTER_ABI, rpc);
      const notionals = new Map<string, bigint>();
      for (const notional of [...policy.requiredDepthNotionalsUsd, policy.maxSupportedNotionalUsd!]) {
        const fixed = parseUsdNotional(notional);
        notionals.set(fixed.toString(), fixed);
      }
      const quoteEvidence: CUsdCompositeQuoteEvidence['quoter'] = [];
      for (const notionalUsdFixed of notionals.values()) {
        for (const direction of ['USDT_TO_USDM', 'USDM_TO_USDT'] as const) {
          const isUsdtInput = direction === 'USDT_TO_USDM';
          const inputDecimals = isUsdtInput ? decimals0 : decimals1;
          const outputDecimals = isUsdtInput ? decimals1 : decimals0;
          const inputPrice = isUsdtInput ? chainlinkPriceFixed18 : priceUsdFixed18;
          const outputPrice = isUsdtInput ? priceUsdFixed18 : chainlinkPriceFixed18;
          const tokenIn = isUsdtInput ? USDT : USDm;
          const tokenOut = isUsdtInput ? USDm : USDT;
          const amountInRaw = notionalToRawAmount(notionalUsdFixed, inputPrice, inputDecimals);
          const amountOutRaw = await quoteExactInput(
            quoter,
            tokenIn,
            tokenOut,
            amountInRaw,
            block.number,
          );
          const expectedOutAfterFeeRaw = expectedOutputAfterFee(
            amountInRaw,
            inputDecimals,
            inputPrice,
            outputDecimals,
            outputPrice,
          );
          if (expectedOutAfterFeeRaw <= 0n) {
            return makeUnavailable(`Expected quote underflow for ${direction}`);
          }
          const executionCostBps = abs(amountOutRaw - expectedOutAfterFeeRaw) *
            10_000n / expectedOutAfterFeeRaw;
          if (executionCostBps > BigInt(policy.maxExecutionCostBps!)) {
            return makeUnavailable(
              `${direction} quote at $${fixed18ToDecimal(notionalUsdFixed)} exceeds approved execution-cost limit (${executionCostBps} bps)`,
            );
          }
          quoteEvidence.push({
            notionalUsd: fixed18ToDecimal(notionalUsdFixed),
            direction,
            amountInRaw: amountInRaw.toString(),
            amountOutRaw: amountOutRaw.toString(),
            expectedOutAfterFeeRaw: expectedOutAfterFeeRaw.toString(),
            executionCostBps: executionCostBps.toString(),
          });
        }
      }

      const asOf = Math.min(
        block.timestamp,
        block.timestamp - observationAgeSeconds,
        swap.timestamp,
        Math.floor(chainlink.updatedAtMs / 1000),
      ) * 1000;
      const priceUsdExact = fixed18ToDecimal(priceUsdFixed18);
      const priceUsd = Number(priceUsdExact);
      if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
        return makeUnavailable('Composite USDm/USD cannot be represented by the financial price interface');
      }

      const validationResults: Record<string, true> = {
        network: true,
        tokenIdentityAndDecimals: true,
        poolFactoryAndOrdering: true,
        poolFeeAndTickSpacing: true,
        rpcBlockFreshness: true,
        twapCalculation: true,
        poolObservationFreshness: true,
        swapActivityFreshness: true,
        chainlinkRoundAndHeartbeat: true,
        balanceMarkedLiquidity: true,
        twoWayExecutableDepth: true,
        spotTwapDeviation: true,
        activationPolicy: true,
      };
      const evidence: CUsdCompositeQuoteEvidence = {
        authorityId: CUSD_COMPOSITE_AUTHORITY_ID,
        policyVersion: CUSD_COMPOSITE_POLICY_VERSION,
        assetAddress: USDm,
        chainId,
        poolAddress: POOL,
        factoryAddress: FACTORY,
        token0: { address: USDT, decimals: decimals0 },
        token1: { address: USDm, decimals: decimals1 },
        fee,
        tickSpacing: spacing,
        twapWindowSeconds: TWAP_WINDOW_SECONDS,
        meanTick,
        usdMPerUsdtFixed18: usdMPerUsdtFixed18.toString(),
        usdtPerUsdMFixed18: usdtPerUsdMFixed18.toString(),
        spotUsdMPerUsdtFixed18: spotUsdMPerUsdtFixed18.toString(),
        block,
        observation: {
          index: observationIndex,
          timestamp: observationTimestamp,
          ageSeconds: observationAgeSeconds,
          tickCumulative: observation[1].toString(),
          secondsPerLiquidityCumulativeX128: observation[2].toString(),
        },
        swap: { ...swap, ageSeconds: block.timestamp - swap.timestamp },
        chainlink: {
          address: chainlink.address,
          description: chainlink.description,
          roundId: chainlink.roundId,
          answer: chainlink.answerRaw,
          decimals: chainlink.decimals,
          updatedAt: Math.floor(chainlink.updatedAtMs / 1000),
          ageSeconds: Math.floor(chainlinkAgeMs / 1000),
          answeredInRound: chainlink.answeredInRound,
          heartbeatSeconds: chainlink.heartbeatSeconds,
        },
        priceUsdFixed18: priceUsdFixed18.toString(),
        priceUsdExact,
        balanceMarkedLiquidityUsdFixed18: markedLiquidityUsdFixed18.toString(),
        quoter: quoteEvidence,
        validationResults,
        dependencyIds: [
          `authority:${CUSD_COMPOSITE_AUTHORITY_ID}`,
          `chain:42220`,
          `pool:${POOL.toLowerCase()}`,
          `factory:${FACTORY.toLowerCase()}`,
          `token:${USDm.toLowerCase()}`,
          `token:${USDT.toLowerCase()}`,
          `chainlink-feed:${USDT_USD_FEED.toLowerCase()}`,
          `chainlink-round:${chainlink.roundId}`,
          `pool-observation:${POOL.toLowerCase()}:${observationIndex}:${observationTimestamp}`,
          `block:${block.number}:${block.hash.toLowerCase()}`,
        ],
      };
      return {
        available: true,
        valuation: { priceUsd, priceUsdExact, asOf, evidence },
      };
    });
  } catch (error) {
    return makeUnavailable(
      `Composite authority read failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export const CUSD_COMPOSITE_IDENTITY = {
  chainId: CELO_CHAIN_ID,
  assetAddress: USDm,
  usdtAddress: USDT,
  poolAddress: POOL,
  factoryAddress: FACTORY,
  quoterAddress: QUOTER,
  chainlinkFeedAddress: USDT_USD_FEED,
  fee: POOL_FEE,
  tickSpacing: TICK_SPACING,
  twapWindowSeconds: TWAP_WINDOW_SECONDS,
} as const;
