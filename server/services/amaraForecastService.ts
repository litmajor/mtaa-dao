import { db } from '../storage';
import {
  vaults,
  investmentPools,
  poolAssets,
  poolInvestments,
  poolWithdrawals,
} from '@shared/schema';
import { eq, and, desc } from 'drizzle-orm';
import { assetGraphService } from './assetGraphService';

type AmaraPortfolioView = Awaited<ReturnType<typeof assetGraphService.getAmaraPortfolioView>>;

export type RiskProfile = 'conservative' | 'balanced' | 'growth';

export type AllocationBucket = 'stablecoins' | 'bluechip' | 'vaults_pools' | 'defi_lp';

export interface TargetWeights {
  stablecoins: number;
  bluechip: number;
  vaults_pools: number;
  defi_lp: number;
}

export const RISK_PROFILE_PRESETS: Record<RiskProfile, TargetWeights> = {
  conservative: {
    stablecoins: 50,
    bluechip: 20,
    vaults_pools: 25,
    defi_lp: 5,
  },
  balanced: {
    stablecoins: 30,
    bluechip: 35,
    vaults_pools: 25,
    defi_lp: 10,
  },
  growth: {
    stablecoins: 15,
    bluechip: 45,
    vaults_pools: 20,
    defi_lp: 20,
  },
};

export interface HorizonPoint {
  month: number;
  label: string;
  conservativeUsd: number;
  baseUsd: number;
  bullUsd: number;
  cumulativeYieldUsd: number;
}

export interface HorizonSummary {
  horizonMonths: number;
  label: string;
  conservativeUsd: number;
  baseUsd: number;
  bullUsd: number;
  projectedYieldUsd: number;
}

export interface DrawdownScenario {
  id: string;
  name: string;
  description: string;
  shockDescription: string;
  estimatedImpactUsd: number;
  estimatedImpactPct: number;
  projectedNavUsd: number;
  atRiskPositions: number;
}

export interface AllocationPlanRow {
  bucket: AllocationBucket;
  label: string;
  currentUsd: number;
  currentPct: number;
  targetPct: number;
  driftPct: number;
  rebalanceUsd: number;
  action: 'OVERWEIGHT' | 'UNDERWEIGHT' | 'ON_TARGET';
}

export interface MaonoVaultPosition {
  id: string;
  name: string;
  vaultType: string;
  currency: string;
  balanceUsd: number;
  yieldGeneratedUsd: number;
  apyPct: number;
  riskLevel: string;
  lockDurationDays: number | null;
  lockedUntil: string | null;
  yieldStrategy: string | null;
}

export interface InvestmentPoolPosition {
  poolId: string;
  name: string;
  symbol: string;
  sharesHeld: number;
  sharePriceUsd: number;
  currentValueUsd: number;
  costBasisUsd: number;
  unrealizedPnlUsd: number;
  unrealizedPnlPct: number;
  poolTvlUsd: number;
  assets: Array<{
    symbol: string;
    network: string | null;
    targetAllocationPct: number;
  }>;
}

export interface AmaraVaultsAndPoolsResult {
  maonoVaults: MaonoVaultPosition[];
  investmentPools: InvestmentPoolPosition[];
  totals: {
    maonoVaultsUsd: number;
    maonoYieldEarnedUsd: number;
    investmentPoolsUsd: number;
    investmentPoolsPnlUsd: number;
  };
}

export interface AmaraForecastResult {
  currentNavUsd: number;
  weightedApyPct: number;
  riskProfile: RiskProfile;
  monthlyContributionUsd: number;
  horizons: HorizonSummary[];
  series: HorizonPoint[];
  drawdownScenarios: DrawdownScenario[];
  allocationPlan: AllocationPlanRow[];
}

const STABLECOIN_SYMBOLS = new Set([
  'USDC',
  'USDT',
  'CUSD',
  'CEUR',
  'CREAL',
  'CKES',
  'DAI',
  'FRAX',
  'USDE',
]);

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

export function computeHorizonProjections(params: {
  startingNavUsd: number;
  weightedApyPct: number;
  monthlyContributionUsd: number;
  horizonMonths?: number;
  riskProfile?: RiskProfile;
}): { horizons: HorizonSummary[]; series: HorizonPoint[] } {
  const {
    startingNavUsd,
    weightedApyPct,
    monthlyContributionUsd,
    horizonMonths = 36,
    riskProfile = 'balanced',
  } = params;

  const profileDriftBonus =
    riskProfile === 'growth' ? 0.06 : riskProfile === 'balanced' ? 0.03 : 0.01;
  const clampedApy = Math.max(0, Math.min(weightedApyPct, 100)) / 100;

  const conservativeAnnual = Math.max(0.01, clampedApy * 0.6);
  const baseAnnual = Math.max(0.02, clampedApy + profileDriftBonus);
  const bullAnnual = Math.max(0.04, clampedApy * 1.3 + profileDriftBonus * 2.2);

  const rCons = conservativeAnnual / 12;
  const rBase = baseAnnual / 12;
  const rBull = bullAnnual / 12;
  const rYieldOnly = clampedApy / 12;

  let consVal = startingNavUsd;
  let baseVal = startingNavUsd;
  let bullVal = startingNavUsd;
  let cumulativeYield = 0;

  const series: HorizonPoint[] = [
    {
      month: 0,
      label: 'Now',
      conservativeUsd: round2(consVal),
      baseUsd: round2(baseVal),
      bullUsd: round2(bullVal),
      cumulativeYieldUsd: 0,
    },
  ];

  const checkpoints = new Map<number, string>([
    [3, '3M'],
    [6, '6M'],
    [12, '1Y'],
    [36, '3Y'],
  ]);

  const horizons: HorizonSummary[] = [];

  for (let m = 1; m <= horizonMonths; m++) {
    const monthlyYield = baseVal * rYieldOnly;
    cumulativeYield += monthlyYield;

    consVal = consVal * (1 + rCons) + monthlyContributionUsd;
    baseVal = baseVal * (1 + rBase) + monthlyContributionUsd;
    bullVal = bullVal * (1 + rBull) + monthlyContributionUsd;

    series.push({
      month: m,
      label: checkpoints.get(m) || `M${m}`,
      conservativeUsd: round2(consVal),
      baseUsd: round2(baseVal),
      bullUsd: round2(bullVal),
      cumulativeYieldUsd: round2(cumulativeYield),
    });

    const cpLabel = checkpoints.get(m);
    if (cpLabel) {
      horizons.push({
        horizonMonths: m,
        label: cpLabel,
        conservativeUsd: round2(consVal),
        baseUsd: round2(baseVal),
        bullUsd: round2(bullVal),
        projectedYieldUsd: round2(cumulativeYield),
      });
    }
  }

  return { horizons, series };
}

export function computeDrawdownScenarios(params: {
  totalNavUsd: number;
  stablecoinUsd: number;
  volatileUsd: number;
  liquidationRiskCount: number;
}): DrawdownScenario[] {
  const { totalNavUsd, stablecoinUsd, volatileUsd, liquidationRiskCount } = params;
  const safeNav = Math.max(0, totalNavUsd);
  const volatileShare = safeNav > 0 ? volatileUsd / safeNav : 0;

  const pullbackImpact = -(volatileUsd * 0.15 + stablecoinUsd * 0.005);
  const bearImpact = -(volatileUsd * 0.35 + stablecoinUsd * 0.015);
  const depegImpact = -(stablecoinUsd * 0.05 + volatileUsd * 0.1);

  return [
    {
      id: 'pullback_15',
      name: 'Market Pullback (-15%)',
      description: 'Routine 15% correction in volatile crypto assets',
      shockDescription: `${round2(volatileShare * 100)}% volatile exposure shocked -15%`,
      estimatedImpactUsd: round2(pullbackImpact),
      estimatedImpactPct: safeNav > 0 ? round2((pullbackImpact / safeNav) * 100) : 0,
      projectedNavUsd: round2(Math.max(0, safeNav + pullbackImpact)),
      atRiskPositions: liquidationRiskCount,
    },
    {
      id: 'bear_35',
      name: 'Bear Drawdown (-35%)',
      description: 'Severe 35% drawdown across BTC/ETH/altcoin and LP positions',
      shockDescription: 'Volatile assets -35%; elevated liquidation watch on leveraged collateral',
      estimatedImpactUsd: round2(bearImpact),
      estimatedImpactPct: safeNav > 0 ? round2((bearImpact / safeNav) * 100) : 0,
      projectedNavUsd: round2(Math.max(0, safeNav + bearImpact)),
      atRiskPositions: liquidationRiskCount + (volatileShare > 0.6 ? 1 : 0),
    },
    {
      id: 'stable_yield_compression',
      name: 'Stablecoin Stress & Yield Compression',
      description: 'Temporary 5% stablecoin depeg + 30% DeFi yield compression',
      shockDescription: 'Stablecoins -5%, volatile -10%',
      estimatedImpactUsd: round2(depegImpact),
      estimatedImpactPct: safeNav > 0 ? round2((depegImpact / safeNav) * 100) : 0,
      projectedNavUsd: round2(Math.max(0, safeNav + depegImpact)),
      atRiskPositions: liquidationRiskCount,
    },
  ];
}

export function computeAllocationPlan(params: {
  bucketUsd: Record<AllocationBucket, number>;
  targetWeights: TargetWeights;
}): AllocationPlanRow[] {
  const { bucketUsd, targetWeights } = params;
  const totalUsd = Object.values(bucketUsd).reduce((s, v) => s + Math.max(0, v), 0);

  const labels: Record<AllocationBucket, string> = {
    stablecoins: 'Stablecoins & Cash',
    bluechip: 'Blue-Chip & Native Assets',
    vaults_pools: 'Maono Vaults & Investment Pools',
    defi_lp: 'DeFi Lending & LP Positions',
  };

  const buckets: AllocationBucket[] = ['stablecoins', 'bluechip', 'vaults_pools', 'defi_lp'];
  return buckets.map((bucket) => {
    const currentUsd = Math.max(0, bucketUsd[bucket] || 0);
    const currentPct = totalUsd > 0 ? (currentUsd / totalUsd) * 100 : 0;
    const targetPct = targetWeights[bucket];
    const driftPct = currentPct - targetPct;
    const targetUsd = (totalUsd * targetPct) / 100;
    const rebalanceUsd = targetUsd - currentUsd;

    let action: AllocationPlanRow['action'] = 'ON_TARGET';
    if (driftPct > 2.5) action = 'OVERWEIGHT';
    else if (driftPct < -2.5) action = 'UNDERWEIGHT';

    return {
      bucket,
      label: labels[bucket],
      currentUsd: round2(currentUsd),
      currentPct: round2(currentPct),
      targetPct: round2(targetPct),
      driftPct: round2(driftPct),
      rebalanceUsd: round2(rebalanceUsd),
      action,
    };
  });
}

export async function getAmaraVaultsAndPools(userId: string): Promise<AmaraVaultsAndPoolsResult> {
  const rawVaults = await db
    .select({
      id: vaults.id,
      name: vaults.name,
      vaultType: vaults.vaultType,
      currency: vaults.currency,
      balance: vaults.balance,
      totalValueLocked: vaults.totalValueLocked,
      yieldGenerated: vaults.yieldGenerated,
      interestRate: vaults.interestRate,
      riskLevel: vaults.riskLevel,
      lockDuration: vaults.lockDuration,
      lockedUntil: vaults.lockedUntil,
      yieldStrategy: vaults.yieldStrategy,
    })
    .from(vaults)
    .where(and(eq(vaults.userId, userId), eq(vaults.isActive, true)))
    .orderBy(desc(vaults.createdAt));

  const maonoVaults: MaonoVaultPosition[] = rawVaults.map((v) => ({
    id: v.id,
    name: v.name || 'Maono Vault',
    vaultType: v.vaultType || 'regular',
    currency: v.currency,
    balanceUsd: round2(parseFloat(v.totalValueLocked || v.balance || '0')),
    yieldGeneratedUsd: round2(parseFloat(v.yieldGenerated || '0')),
    apyPct: round2(parseFloat(v.interestRate || '0') * 100),
    riskLevel: v.riskLevel || 'low',
    lockDurationDays: v.lockDuration ?? null,
    lockedUntil: v.lockedUntil ? new Date(v.lockedUntil).toISOString() : null,
    yieldStrategy: v.yieldStrategy ?? null,
  }));

  const investments = await db
    .select({
      poolId: poolInvestments.poolId,
      amountUsd: poolInvestments.investmentAmountUsd,
      sharesMinted: poolInvestments.sharesMinted,
      poolName: investmentPools.name,
      poolSymbol: investmentPools.symbol,
      sharePrice: investmentPools.sharePrice,
      poolTvl: investmentPools.totalValueLocked,
    })
    .from(poolInvestments)
    .innerJoin(investmentPools, eq(poolInvestments.poolId, investmentPools.id))
    .where(and(eq(poolInvestments.userId, userId), eq(poolInvestments.status, 'completed')));

  const withdrawals = await db
    .select({
      poolId: poolWithdrawals.poolId,
      sharesBurned: poolWithdrawals.sharesBurned,
      withdrawalValueUsd: poolWithdrawals.withdrawalValueUsd,
    })
    .from(poolWithdrawals)
    .where(and(eq(poolWithdrawals.userId, userId), eq(poolWithdrawals.status, 'completed')));

  const burnedMap = new Map<string, { shares: number; usd: number }>();
  for (const w of withdrawals) {
    const prev = burnedMap.get(w.poolId) || { shares: 0, usd: 0 };
    prev.shares += parseFloat(w.sharesBurned || '0');
    prev.usd += parseFloat(w.withdrawalValueUsd || '0');
    burnedMap.set(w.poolId, prev);
  }

  const grouped = new Map<
    string,
    {
      name: string;
      symbol: string;
      sharePrice: number;
      poolTvl: number;
      shares: number;
      costUsd: number;
    }
  >();

  for (const inv of investments) {
    const prev = grouped.get(inv.poolId) || {
      name: inv.poolName,
      symbol: inv.poolSymbol,
      sharePrice: parseFloat(inv.sharePrice || '1'),
      poolTvl: parseFloat(inv.poolTvl || '0'),
      shares: 0,
      costUsd: 0,
    };
    prev.shares += parseFloat(inv.sharesMinted || '0');
    prev.costUsd += parseFloat(inv.amountUsd || '0');
    grouped.set(inv.poolId, prev);
  }

  const poolPositions: InvestmentPoolPosition[] = [];
  for (const [poolId, pos] of grouped.entries()) {
    const burned = burnedMap.get(poolId) || { shares: 0, usd: 0 };
    const sharesHeld = Math.max(0, pos.shares - burned.shares);
    if (sharesHeld <= 0) continue;

    const currentValueUsd = sharesHeld * pos.sharePrice;
    const costBasisUsd = Math.max(0, pos.costUsd - burned.usd);
    const unrealizedPnlUsd = currentValueUsd - costBasisUsd;
    const unrealizedPnlPct = costBasisUsd > 0 ? (unrealizedPnlUsd / costBasisUsd) * 100 : 0;

    const assets = await db
      .select({
        symbol: poolAssets.assetSymbol,
        network: poolAssets.network,
        targetAllocation: poolAssets.targetAllocation,
      })
      .from(poolAssets)
      .where(and(eq(poolAssets.poolId, poolId), eq(poolAssets.isActive, true)));

    poolPositions.push({
      poolId,
      name: pos.name,
      symbol: pos.symbol,
      sharesHeld: round2(sharesHeld),
      sharePriceUsd: round2(pos.sharePrice),
      currentValueUsd: round2(currentValueUsd),
      costBasisUsd: round2(costBasisUsd),
      unrealizedPnlUsd: round2(unrealizedPnlUsd),
      unrealizedPnlPct: round2(unrealizedPnlPct),
      poolTvlUsd: round2(pos.poolTvl),
      assets: assets.map((a) => ({
        symbol: a.symbol,
        network: a.network,
        targetAllocationPct: round2((a.targetAllocation || 0) / 100),
      })),
    });
  }

  const maonoVaultsUsd = maonoVaults.reduce((s, v) => s + v.balanceUsd, 0);
  const maonoYieldEarnedUsd = maonoVaults.reduce((s, v) => s + v.yieldGeneratedUsd, 0);
  const investmentPoolsUsd = poolPositions.reduce((s, p) => s + p.currentValueUsd, 0);
  const investmentPoolsPnlUsd = poolPositions.reduce((s, p) => s + p.unrealizedPnlUsd, 0);

  return {
    maonoVaults,
    investmentPools: poolPositions,
    totals: {
      maonoVaultsUsd: round2(maonoVaultsUsd),
      maonoYieldEarnedUsd: round2(maonoYieldEarnedUsd),
      investmentPoolsUsd: round2(investmentPoolsUsd),
      investmentPoolsPnlUsd: round2(investmentPoolsPnlUsd),
    },
  };
}

export async function getAmaraForecastAndPlan(
  userId: string,
  options?: {
    riskProfile?: RiskProfile;
    monthlyContributionUsd?: number;
    targetWeights?: Partial<TargetWeights>;
  }
): Promise<AmaraForecastResult> {
  const riskProfile: RiskProfile = options?.riskProfile || 'balanced';
  const monthlyContributionUsd = Math.max(0, options?.monthlyContributionUsd ?? 0);

  const [portfolioView, vaultsAndPools]: [AmaraPortfolioView, AmaraVaultsAndPoolsResult] =
    await Promise.all([
      assetGraphService.getAmaraPortfolioView(userId),
      getAmaraVaultsAndPools(userId),
    ]);

  let stablecoinsUsd = 0;
  let bluechipUsd = 0;
  let defiLpUsd = 0;

  for (const node of portfolioView.sections.positions.direct) {
    if (STABLECOIN_SYMBOLS.has((node.symbol || '').toUpperCase())) {
      stablecoinsUsd += node.balanceUSD || 0;
    } else {
      bluechipUsd += node.balanceUSD || 0;
    }
  }

  for (const node of [
    ...portfolioView.sections.positions.protocol,
    ...portfolioView.sections.positions.lp,
  ]) {
    defiLpUsd += node.balanceUSD || 0;
  }

  const graphVaultsUsd = portfolioView.sections.positions.vault.reduce(
    (s: number, n: { balanceUSD?: number }) => s + (n.balanceUSD || 0),
    0
  );
  const vaultsPoolsUsd = Math.max(
    graphVaultsUsd,
    vaultsAndPools.totals.maonoVaultsUsd + vaultsAndPools.totals.investmentPoolsUsd
  );

  const currentNavUsd = round2(
    Math.max(
      portfolioView.sections.overview.totalValueUSD,
      stablecoinsUsd + bluechipUsd + defiLpUsd + vaultsPoolsUsd
    )
  );

  const weightedApyPct = round2(
    portfolioView.sections.overview.yieldAPY > 0
      ? portfolioView.sections.overview.yieldAPY
      : vaultsPoolsUsd > 0
      ? 8.5
      : 4.5
  );

  const preset = RISK_PROFILE_PRESETS[riskProfile];
  const mergedWeights: TargetWeights = {
    stablecoins: options?.targetWeights?.stablecoins ?? preset.stablecoins,
    bluechip: options?.targetWeights?.bluechip ?? preset.bluechip,
    vaults_pools: options?.targetWeights?.vaults_pools ?? preset.vaults_pools,
    defi_lp: options?.targetWeights?.defi_lp ?? preset.defi_lp,
  };

  const { horizons, series } = computeHorizonProjections({
    startingNavUsd: currentNavUsd,
    weightedApyPct,
    monthlyContributionUsd,
    horizonMonths: 36,
    riskProfile,
  });

  const drawdownScenarios = computeDrawdownScenarios({
    totalNavUsd: currentNavUsd,
    stablecoinUsd: stablecoinsUsd,
    volatileUsd: bluechipUsd + defiLpUsd + vaultsPoolsUsd,
    liquidationRiskCount: portfolioView.sections.risks.liquidation.filter((r: { atRisk?: boolean }) => r.atRisk).length,
  });

  const allocationPlan = computeAllocationPlan({
    bucketUsd: {
      stablecoins: stablecoinsUsd,
      bluechip: bluechipUsd,
      vaults_pools: vaultsPoolsUsd,
      defi_lp: defiLpUsd,
    },
    targetWeights: mergedWeights,
  });

  return {
    currentNavUsd,
    weightedApyPct,
    riskProfile,
    monthlyContributionUsd,
    horizons,
    series,
    drawdownScenarios,
    allocationPlan,
  };
}
