import { describe, it, expect } from 'vitest';
import {
  computeHorizonProjections,
  computeDrawdownScenarios,
  computeAllocationPlan,
  RISK_PROFILE_PRESETS,
} from '../services/amaraForecastService';

describe('Amara Forecast & Allocation Plan Engine', () => {
  it('computes 3M, 6M, 1Y, 3Y horizons with compounding and DCA', () => {
    const { horizons, series } = computeHorizonProjections({
      startingNavUsd: 10000,
      weightedApyPct: 10,
      monthlyContributionUsd: 200,
      horizonMonths: 36,
      riskProfile: 'balanced',
    });

    expect(series.length).toBe(37); // month 0..36
    expect(horizons.map((h) => h.label)).toEqual(['3M', '6M', '1Y', '3Y']);

    const y3 = horizons.find((h) => h.label === '3Y')!;
    expect(y3.bullUsd).toBeGreaterThan(y3.baseUsd);
    expect(y3.baseUsd).toBeGreaterThan(y3.conservativeUsd);
    expect(y3.projectedYieldUsd).toBeGreaterThan(0);
  });

  it('computes drawdown stress scenarios from stablecoin vs volatile exposure', () => {
    const scenarios = computeDrawdownScenarios({
      totalNavUsd: 10000,
      stablecoinUsd: 4000,
      volatileUsd: 6000,
      liquidationRiskCount: 1,
    });

    expect(scenarios.length).toBe(3);
    const pullback = scenarios.find((s) => s.id === 'pullback_15')!;
    const bear = scenarios.find((s) => s.id === 'bear_35')!;
    expect(pullback.estimatedImpactUsd).toBeLessThan(0);
    expect(bear.estimatedImpactUsd).toBeLessThan(pullback.estimatedImpactUsd);
    expect(bear.projectedNavUsd).toBeLessThan(10000);
  });

  it('identifies OVERWEIGHT, UNDERWEIGHT, and ON_TARGET buckets', () => {
    const plan = computeAllocationPlan({
      bucketUsd: {
        stablecoins: 6000, // 60% vs 30% target -> OVERWEIGHT
        bluechip: 3500,    // 35% vs 35% target -> ON_TARGET
        vaults_pools: 500, // 5% vs 25% target  -> UNDERWEIGHT
        defi_lp: 0,        // 0% vs 10% target  -> UNDERWEIGHT
      },
      targetWeights: RISK_PROFILE_PRESETS.balanced,
    });

    const stableRow = plan.find((r) => r.bucket === 'stablecoins')!;
    const blueRow = plan.find((r) => r.bucket === 'bluechip')!;
    const vaultRow = plan.find((r) => r.bucket === 'vaults_pools')!;

    expect(stableRow.action).toBe('OVERWEIGHT');
    expect(stableRow.rebalanceUsd).toBe(-3000);
    expect(blueRow.action).toBe('ON_TARGET');
    expect(vaultRow.action).toBe('UNDERWEIGHT');
    expect(vaultRow.rebalanceUsd).toBe(2000);
  });
});
