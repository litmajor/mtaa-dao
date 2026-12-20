import { ethers } from 'ethers';
import { ExchangeRateService } from '../services/exchangeRateService';

export type CanonicalChamaType =
  | 'harambee'
  | 'shortTerm'
  | 'savings'
  | 'merryGoRound'
  | 'community'
  | 'investment';

export type SmallTransferCapMode =
  | 'preset'
  | 'explicit_cusd'
  | 'explicit_kes'
  | 'percent_of_target';

export interface ChamaTimelockPreset {
  preset: CanonicalChamaType;
  label: string;
  smallTransferLimitCusd: number;
  smallTransferPctOfTarget: number;
  smallTransferDelaySeconds: number;
  largeTransferDelaySeconds: number;
  /** Share of the live balance that may use the short delay in a rolling day (basis points). */
  fastLaneBps: number;
  rationale: string;
}

export interface ChamaTimelockInput {
  preset?: string;
  smallTransferMode?: SmallTransferCapMode;
  // Option A: Explicit fixed cap in cUSD or KES
  smallTransferLimitCusd?: number | string;
  smallTransferLimitKes?: number | string;
  // Option B: Percentage of target pot or current treasury balance
  smallTransferPctOfTarget?: number | string;
  targetAmountCusd?: number | string;
  targetAmountKes?: number | string;
  currentPotCusd?: number | string;
  minLimitCusd?: number | string;
  maxLimitCusd?: number | string;
  // Optional delay overrides (seconds take precedence over hours)
  smallTransferDelaySeconds?: number | string;
  smallTransferDelayHours?: number | string;
  largeTransferDelaySeconds?: number | string;
  largeTransferDelayHours?: number | string;
}

export interface ResolvedChamaTimelockConfig {
  preset: CanonicalChamaType;
  smallTransferMode: SmallTransferCapMode;
  smallTransferLimitWei: string;
  smallTransferLimitCusd: number;
  smallTransferLimitKes: number | null;
  /** Rolling daily budget for short-delay withdrawals: twice the per-withdrawal limit, in the asset's units. */
  fastLaneCapWei: string;
  fastLaneBps: number;
  smallTransferDelaySeconds: number;
  largeTransferDelaySeconds: number;
  pctOfTarget: number | null;
  targetCusd: number | null;
  kesPerUsd: number | null;
}

/** Contract invariants enforced by ChamaTreasury.sol (`MIN_DELAY`, `MAX_DELAY`). */
export const MIN_TIMELOCK_DELAY_SECONDS = 3600; // 1 hour
export const MIN_LARGE_TIMELOCK_DELAY_SECONDS = 6 * 3600; // contract floor for the long delay
export const MAX_TIMELOCK_DELAY_SECONDS = 30 * 24 * 3600; // 30 days
export const DEFAULT_MIN_PERCENT_CAP_CUSD = 10;

export const DAO_TIMELOCK_PRESETS: Record<CanonicalChamaType, ChamaTimelockPreset> = {
  harambee: {
    preset: 'harambee',
    label: 'Harambee / Emergency Fund',
    smallTransferLimitCusd: 300,
    smallTransferPctOfTarget: 25,
    smallTransferDelaySeconds: 3600, // 1h
    largeTransferDelaySeconds: 21600, // 6h
    fastLaneBps: 2500,
    rationale: 'Same-day release for urgent hospital or welfare disbursements with the short delay limited to a quarter of the balance a day.',
  },
  merryGoRound: {
    preset: 'merryGoRound',
    label: 'Merry-Go-Round',
    smallTransferLimitCusd: 200,
    smallTransferPctOfTarget: 20,
    smallTransferDelaySeconds: 3600, // 1h
    largeTransferDelaySeconds: 43200, // 12h
    fastLaneBps: 2500,
    rationale: 'Covers standard weekly/monthly rotation pots within 1h; larger changes wait 12h.',
  },
  shortTerm: {
    preset: 'shortTerm',
    label: 'Short-Term Savings',
    smallTransferLimitCusd: 100,
    smallTransferPctOfTarget: 10,
    smallTransferDelaySeconds: 7200, // 2h
    largeTransferDelaySeconds: 86400, // 24h
    fastLaneBps: 1500,
    rationale: 'Light 2h buffer on minor costs and 24h protection on main goal withdrawals.',
  },
  savings: {
    preset: 'savings',
    label: 'Savings Group',
    smallTransferLimitCusd: 100,
    smallTransferPctOfTarget: 10,
    smallTransferDelaySeconds: 7200, // 2h
    largeTransferDelaySeconds: 86400, // 24h
    fastLaneBps: 1000,
    rationale: 'Protects group savings from impulse withdrawals with a 24h large-transfer cooldown.',
  },
  community: {
    preset: 'community',
    label: 'Community / Welfare Group',
    smallTransferLimitCusd: 150,
    smallTransferPctOfTarget: 10,
    smallTransferDelaySeconds: 7200, // 2h
    largeTransferDelaySeconds: 86400, // 24h
    fastLaneBps: 1500,
    rationale: 'Fast welfare aid under the small limit with 24h member visibility on major grants.',
  },
  investment: {
    preset: 'investment',
    label: 'Investment Club',
    smallTransferLimitCusd: 350,
    smallTransferPctOfTarget: 5,
    smallTransferDelaySeconds: 21600, // 6h
    largeTransferDelaySeconds: 172800, // 48h
    fastLaneBps: 1000,
    rationale: '6h operating window and 48h cooling-off period for asset allocations and signer changes.',
  },
};

export class TimelockConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TimelockConfigValidationError';
  }
}

function parseFiniteNumber(val: number | string | undefined, field: string): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = typeof val === 'number' ? val : Number(String(val).trim());
  if (!Number.isFinite(n)) {
    throw new TimelockConfigValidationError(`${field} must be a valid finite number`);
  }
  return n;
}

function resolveDelaySeconds(
  secondsVal: number | string | undefined,
  hoursVal: number | string | undefined,
  fallbackSeconds: number,
  field: string
): number {
  const sec = parseFiniteNumber(secondsVal, `${field}Seconds`);
  if (sec !== undefined) return Math.round(sec);
  const hrs = parseFiniteNumber(hoursVal, `${field}Hours`);
  if (hrs !== undefined) return Math.round(hrs * 3600);
  return fallbackSeconds;
}

function normalizePresetKey(raw?: string): CanonicalChamaType {
  if (raw && raw in DAO_TIMELOCK_PRESETS) {
    return raw as CanonicalChamaType;
  }
  return 'savings';
}

/**
 * Resolve a Chama treasury's timelock configuration from:
 * 1) A DAO type preset (`harambee`, `merryGoRound`, `investment`, etc.),
 * 2) An explicit cUSD or KES small-transfer cap, OR
 * 3) A percentage of the Chama's target pot or current treasury balance,
 * plus optional small/large delay overrides.
 *
 * Enforces ChamaTreasury.sol invariants (`MIN_DELAY = 1h`, `MAX_DELAY = 30d`, `smallDelay <= largeDelay`).
 */
export async function resolveChamaTimelockConfig(
  input: ChamaTimelockInput = {},
  options: {
    daoType?: string;
    kesPerUsd?: number;
    allowLiveFx?: boolean;
    /** Decimals of the treasury's settlement token: 18 for the Mento dollar, 6 for USDC and USDT. */
    decimals?: number;
  } = {}
): Promise<ResolvedChamaTimelockConfig> {
  const decimals = options.decimals ?? 18;
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new TimelockConfigValidationError('decimals must be an integer between 0 and 18');
  }
  const presetKey = normalizePresetKey(input.preset || options.daoType);
  const presetCfg = DAO_TIMELOCK_PRESETS[presetKey];

  const smallDelaySeconds = resolveDelaySeconds(
    input.smallTransferDelaySeconds,
    input.smallTransferDelayHours,
    presetCfg.smallTransferDelaySeconds,
    'smallTransferDelay'
  );
  const largeDelaySeconds = resolveDelaySeconds(
    input.largeTransferDelaySeconds,
    input.largeTransferDelayHours,
    presetCfg.largeTransferDelaySeconds,
    'largeTransferDelay'
  );

  if (smallDelaySeconds < MIN_TIMELOCK_DELAY_SECONDS) {
    throw new TimelockConfigValidationError(
      `smallTransferDelay must be at least ${MIN_TIMELOCK_DELAY_SECONDS} seconds (1 hour contract minimum)`
    );
  }
  if (largeDelaySeconds < MIN_LARGE_TIMELOCK_DELAY_SECONDS) {
    throw new TimelockConfigValidationError(
      `largeTransferDelay must be at least ${MIN_LARGE_TIMELOCK_DELAY_SECONDS} seconds (6 hour contract minimum)`
    );
  }
  if (largeDelaySeconds < smallDelaySeconds) {
    throw new TimelockConfigValidationError(
      'largeTransferDelay must be greater than or equal to smallTransferDelay'
    );
  }
  if (largeDelaySeconds > MAX_TIMELOCK_DELAY_SECONDS) {
    throw new TimelockConfigValidationError(
      `largeTransferDelay cannot exceed ${MAX_TIMELOCK_DELAY_SECONDS} seconds (30 days contract maximum)`
    );
  }

  const explicitCusd = parseFiniteNumber(input.smallTransferLimitCusd, 'smallTransferLimitCusd');
  const explicitKes = parseFiniteNumber(input.smallTransferLimitKes, 'smallTransferLimitKes');
  const pct = parseFiniteNumber(input.smallTransferPctOfTarget, 'smallTransferPctOfTarget');
  const targetCusdArg = parseFiniteNumber(input.targetAmountCusd, 'targetAmountCusd');
  const targetKesArg = parseFiniteNumber(input.targetAmountKes, 'targetAmountKes');
  const currentPotCusd = parseFiniteNumber(input.currentPotCusd, 'currentPotCusd');
  const minLimitCusd = parseFiniteNumber(input.minLimitCusd, 'minLimitCusd');
  const maxLimitCusd = parseFiniteNumber(input.maxLimitCusd, 'maxLimitCusd');

  const needsKesConversion = explicitKes !== undefined || targetKesArg !== undefined;
  let kesPerUsd: number | null =
    options.kesPerUsd && Number.isFinite(options.kesPerUsd) && options.kesPerUsd > 0
      ? options.kesPerUsd
      : null;

  const getKesPerUsd = async (): Promise<number> => {
    if (kesPerUsd !== null) return kesPerUsd;
    if (options.allowLiveFx === false) {
      throw new TimelockConfigValidationError('KES/USD exchange rate is required to convert KES timelock values');
    }
    try {
      const liveRate = await ExchangeRateService.getUSDtoKESRate();
      if (!Number.isFinite(liveRate) || liveRate <= 0) {
        throw new Error(`Invalid rate: ${liveRate}`);
      }
      kesPerUsd = liveRate;
      return liveRate;
    } catch (err) {
      throw new TimelockConfigValidationError(
        `Unable to convert KES timelock amount to cUSD: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  if (kesPerUsd === null && !needsKesConversion && options.allowLiveFx !== false) {
    // Best-effort KES display estimate when configuring in cUSD/preset
    try {
      kesPerUsd = await ExchangeRateService.getUSDtoKESRate();
    } catch {
      kesPerUsd = null;
    }
  }

  // Determine active cap resolution mode
  const explicitModesProvided = [
    explicitCusd !== undefined ? 'explicit_cusd' : null,
    explicitKes !== undefined ? 'explicit_kes' : null,
    pct !== undefined ? 'percent_of_target' : null,
  ].filter(Boolean) as SmallTransferCapMode[];

  const mode: SmallTransferCapMode =
    input.smallTransferMode ??
    (explicitModesProvided[0] ?? 'preset');

  if (explicitModesProvided.length > 1 && !input.smallTransferMode) {
    throw new TimelockConfigValidationError(
      'Specify only one small-transfer cap option (smallTransferLimitCusd, smallTransferLimitKes, or smallTransferPctOfTarget), or set smallTransferMode explicitly'
    );
  }

  let limitCusd: number;
  let pctOfTarget: number | null = null;
  let targetCusd: number | null = null;
  let limitKes: number | null = null;

  if (mode === 'explicit_cusd') {
    if (explicitCusd === undefined || explicitCusd < 0) {
      throw new TimelockConfigValidationError('smallTransferLimitCusd must be >= 0 for explicit_cusd mode');
    }
    limitCusd = explicitCusd;
    limitKes = kesPerUsd ? Number((limitCusd * kesPerUsd).toFixed(2)) : null;
  } else if (mode === 'explicit_kes') {
    if (explicitKes === undefined || explicitKes < 0) {
      throw new TimelockConfigValidationError('smallTransferLimitKes must be >= 0 for explicit_kes mode');
    }
    const rate = await getKesPerUsd();
    limitKes = explicitKes;
    limitCusd = Number((explicitKes / rate).toFixed(6));
  } else if (mode === 'percent_of_target') {
    const pctValue = pct ?? presetCfg.smallTransferPctOfTarget;
    if (pctValue <= 0 || pctValue > 100) {
      throw new TimelockConfigValidationError('smallTransferPctOfTarget must be > 0 and <= 100');
    }
    if (targetCusdArg !== undefined && targetCusdArg > 0) {
      targetCusd = targetCusdArg;
    } else if (targetKesArg !== undefined && targetKesArg > 0) {
      const rate = await getKesPerUsd();
      targetCusd = Number((targetKesArg / rate).toFixed(6));
    } else if (currentPotCusd !== undefined && currentPotCusd > 0) {
      targetCusd = currentPotCusd;
    } else {
      throw new TimelockConfigValidationError(
        'percent_of_target mode requires a positive targetAmountCusd, targetAmountKes, or currentPotCusd'
      );
    }

    let computed = Number(((targetCusd * pctValue) / 100).toFixed(6));
    const floor = minLimitCusd !== undefined ? minLimitCusd : DEFAULT_MIN_PERCENT_CAP_CUSD;
    if (floor < 0) {
      throw new TimelockConfigValidationError('minLimitCusd must be >= 0');
    }
    if (maxLimitCusd !== undefined && maxLimitCusd < floor) {
      throw new TimelockConfigValidationError('maxLimitCusd must be >= minLimitCusd');
    }
    computed = Math.max(computed, Math.min(floor, targetCusd));
    if (maxLimitCusd !== undefined) {
      computed = Math.min(computed, maxLimitCusd);
    }
    limitCusd = Number(computed.toFixed(6));
    pctOfTarget = pctValue;
    limitKes = kesPerUsd ? Number((limitCusd * kesPerUsd).toFixed(2)) : null;
  } else {
    limitCusd = presetCfg.smallTransferLimitCusd;
    limitKes = kesPerUsd ? Number((limitCusd * kesPerUsd).toFixed(2)) : null;
  }

  const smallTransferLimitWei = ethers.parseUnits(limitCusd.toFixed(Math.min(6, decimals)), decimals).toString();

  return {
    preset: presetKey,
    smallTransferMode: mode,
    smallTransferLimitWei,
    smallTransferLimitCusd: limitCusd,
    smallTransferLimitKes: limitKes,
    fastLaneCapWei: (BigInt(smallTransferLimitWei) * 2n).toString(),
    fastLaneBps: presetCfg.fastLaneBps,
    smallTransferDelaySeconds: smallDelaySeconds,
    largeTransferDelaySeconds: largeDelaySeconds,
    pctOfTarget,
    targetCusd,
    kesPerUsd,
  };
}
