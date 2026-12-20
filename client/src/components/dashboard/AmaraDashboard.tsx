import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { authClient } from '@/utils/authClient';
import {
  TrendingUp,
  ShieldAlert,
  Layers,
  Vault,
  PieChart,
  Activity,
  ArrowUpRight,
  Compass,
} from 'lucide-react';

/**
 * AMARA DASHBOARD: Long-Term Investor & Capital Allocator
 *
 * Wired to:
 * - /api/dashboard/portfolio  (assetGraphService portfolio view)
 * - /api/dashboard/exposures  (composite net asset exposures)
 * - /api/dashboard/risks      (liquidation & concentration risks)
 * - /api/dashboard/yields     (realized & projected yield)
 * - /api/dashboard/vaults-pools (Maono Vaults & multi-asset Investment Pools)
 * - /api/dashboard/forecast   (3M/6M/1Y/3Y projections, drawdown scenarios, allocation drift)
 */

interface DashboardData {
  portfolioValue?: number;
  roiYtd?: number;
  gainsSinceStart?: number;
  opportunities?: any[];
  alerts?: any[];
}

type RiskProfile = 'conservative' | 'balanced' | 'growth';

export function AmaraDashboard({ data }: { data: DashboardData }) {
  const [riskProfile, setRiskProfile] = useState<RiskProfile>('balanced');
  const [monthlyDca, setMonthlyDca] = useState<number>(250);

  const { data: portfolioRes } = useQuery({
    queryKey: ['/api/dashboard/portfolio'],
    queryFn: () => authClient.get('/api/dashboard/portfolio'),
  });

  const { data: exposuresRes } = useQuery({
    queryKey: ['/api/dashboard/exposures'],
    queryFn: () => authClient.get('/api/dashboard/exposures'),
  });

  const { data: risksRes } = useQuery({
    queryKey: ['/api/dashboard/risks'],
    queryFn: () => authClient.get('/api/dashboard/risks'),
  });

  const { data: yieldsRes } = useQuery({
    queryKey: ['/api/dashboard/yields'],
    queryFn: () => authClient.get('/api/dashboard/yields'),
  });

  const { data: vaultsPoolsRes } = useQuery({
    queryKey: ['/api/dashboard/vaults-pools'],
    queryFn: () => authClient.get('/api/dashboard/vaults-pools'),
  });

  const { data: forecastRes, isLoading: forecastLoading } = useQuery({
    queryKey: ['/api/dashboard/forecast', riskProfile, monthlyDca],
    queryFn: () =>
      authClient.get(
        `/api/dashboard/forecast?riskProfile=${riskProfile}&monthlyContributionUsd=${monthlyDca}`
      ),
  });

  const portfolio = portfolioRes?.data;
  const exposures: any[] = exposuresRes?.exposures || [];
  const risks = risksRes;
  const yields = yieldsRes;
  const vaultsPools = vaultsPoolsRes?.data;
  const forecast = forecastRes?.data;

  const displayNav =
    forecast?.currentNavUsd && forecast.currentNavUsd > 0
      ? forecast.currentNavUsd
      : portfolio?.sections?.overview?.totalValueUSD ?? data?.portfolioValue ?? 0;

  const displayApy =
    forecast?.weightedApyPct ?? portfolio?.sections?.overview?.yieldAPY ?? 0;

  const roiYtd = data?.roiYtd ?? 0;
  const gainsSinceStart = data?.gainsSinceStart ?? 0;
  const riskScore = risks?.summary?.riskScore ?? portfolio?.sections?.overview?.riskScore ?? 0;

  const maonoVaults: any[] = vaultsPools?.maonoVaults || [];
  const investmentPools: any[] = vaultsPools?.investmentPools || [];

  return (
    <div className="space-y-6">
      {/* Portfolio ROI & Long-Term Conviction Header */}
      <div className="bg-gradient-to-r from-emerald-700 via-green-700 to-teal-800 rounded-xl p-6 text-white shadow-lg">
        <div className="flex flex-wrap items-start justify-between gap-4 mb-4">
          <div>
            <p className="text-emerald-100 text-xs uppercase tracking-wider mb-1">
              Amara Investor Portfolio NAV
            </p>
            <h2 className="text-4xl font-bold">
              $
              {Number(displayNav).toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </h2>
            <p className="text-emerald-100 text-xs mt-1">
              {gainsSinceStart >= 0 ? '+' : '-'}$
              {Math.abs(gainsSinceStart).toLocaleString(undefined, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}{' '}
              realized &amp; unrealized P&amp;L since start
            </p>
          </div>

          <div className="flex gap-6 text-right">
            <div>
              <p className="text-emerald-100 text-xs">ROI (YTD)</p>
              <h3
                className={`text-2xl font-bold ${
                  roiYtd >= 0 ? 'text-emerald-200' : 'text-red-200'
                }`}
              >
                {roiYtd >= 0 ? '+' : ''}
                {roiYtd.toFixed(2)}%
              </h3>
            </div>
            <div>
              <p className="text-emerald-100 text-xs">Blended APY</p>
              <h3 className="text-2xl font-bold text-teal-100">
                {Number(displayApy).toFixed(2)}%
              </h3>
            </div>
            <div>
              <p className="text-emerald-100 text-xs">Risk Score</p>
              <h3 className="text-2xl font-bold text-amber-200">{riskScore}/100</h3>
            </div>
          </div>
        </div>
      </div>

      {/* Main Investor Workspace Tabs */}
      <Tabs defaultValue="forecast" className="w-full">
        <TabsList className="grid w-full grid-cols-4 bg-slate-800">
          <TabsTrigger value="forecast" className="text-xs sm:text-sm">
            <TrendingUp className="w-4 h-4 mr-1.5 hidden sm:inline" />
            Forecast &amp; Plan
          </TabsTrigger>
          <TabsTrigger value="vaults" className="text-xs sm:text-sm">
            <Vault className="w-4 h-4 mr-1.5 hidden sm:inline" />
            Vaults &amp; Pools
          </TabsTrigger>
          <TabsTrigger value="exposures" className="text-xs sm:text-sm">
            <Layers className="w-4 h-4 mr-1.5 hidden sm:inline" />
            Asset Graph
          </TabsTrigger>
          <TabsTrigger value="risks" className="text-xs sm:text-sm">
            <ShieldAlert className="w-4 h-4 mr-1.5 hidden sm:inline" />
            Stress &amp; Risks
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: Long-Term Forecasts & Allocation Plan */}
        <TabsContent value="forecast" className="space-y-4 mt-4">
          <div className="bg-slate-800 rounded-xl p-5 border border-slate-700 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <Compass className="w-5 h-5 text-emerald-400" />
                  Long-Term Trajectory &amp; Compounding
                </h3>
                <p className="text-xs text-slate-400">
                  Horizon compounding based on your current NAV, weighted APY, and monthly DCA
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(['conservative', 'balanced', 'growth'] as RiskProfile[]).map((p) => (
                  <Button
                    key={p}
                    size="sm"
                    variant={riskProfile === p ? 'default' : 'outline'}
                    onClick={() => setRiskProfile(p)}
                    className="capitalize text-xs"
                  >
                    {p}
                  </Button>
                ))}
                <select
                  aria-label="Monthly contribution"
                  value={monthlyDca}
                  onChange={(e) => setMonthlyDca(Number(e.target.value))}
                  className="bg-slate-900 border border-slate-600 text-slate-200 text-xs rounded-md px-2.5 py-1.5"
                >
                  <option value={0}>$0 / mo DCA</option>
                  <option value={100}>$100 / mo DCA</option>
                  <option value={250}>$250 / mo DCA</option>
                  <option value={500}>$500 / mo DCA</option>
                  <option value={1000}>$1,000 / mo DCA</option>
                </select>
              </div>
            </div>

            {forecastLoading ? (
              <p className="text-sm text-slate-400">Calculating multi-horizon forecast...</p>
            ) : (
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                {(forecast?.horizons || []).map((h: any) => (
                  <div
                    key={h.label}
                    className="bg-slate-900/70 rounded-lg p-4 border border-slate-700"
                  >
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-semibold text-emerald-400">
                        {h.label} Horizon
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {h.horizonMonths}m
                      </span>
                    </div>
                    <p className="text-xl font-bold text-white">
                      ${Number(h.baseUsd).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </p>
                    <p className="text-[11px] text-slate-400 mt-1">
                      Bear: ${Number(h.conservativeUsd).toLocaleString(undefined, { maximumFractionDigits: 0 })} · Bull: $
                      {Number(h.bullUsd).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </p>
                    <p className="text-[11px] text-teal-400 mt-0.5">
                      Est. Yield: +$
                      {Number(h.projectedYieldUsd).toLocaleString(undefined, { maximumFractionDigits: 0 })}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Target vs Actual Allocation Plan */}
          <div className="bg-slate-800 rounded-xl p-5 border border-slate-700">
            <h3 className="text-base font-bold text-white mb-3 flex items-center gap-2">
              <PieChart className="w-4 h-4 text-blue-400" />
              Target vs. Actual Allocation Plan ({riskProfile})
            </h3>
            <div className="space-y-3">
              {(forecast?.allocationPlan || []).map((row: any) => (
                <div
                  key={row.bucket}
                  className="bg-slate-900/60 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <p className="text-sm font-medium text-white">{row.label}</p>
                    <p className="text-xs text-slate-400">
                      ${Number(row.currentUsd).toLocaleString()} · Actual {row.currentPct}% vs Target{' '}
                      {row.targetPct}%
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className={
                        row.action === 'OVERWEIGHT'
                          ? 'border-amber-500 text-amber-300'
                          : row.action === 'UNDERWEIGHT'
                          ? 'border-blue-500 text-blue-300'
                          : 'border-emerald-500 text-emerald-300'
                      }
                    >
                      {row.action === 'ON_TARGET'
                        ? 'On Target'
                        : `${row.action} (${row.driftPct > 0 ? '+' : ''}${row.driftPct}%)`}
                    </Badge>
                    {row.action !== 'ON_TARGET' && (
                      <span className="text-xs text-slate-300 font-mono">
                        {row.rebalanceUsd >= 0 ? `+$${row.rebalanceUsd}` : `-$${Math.abs(row.rebalanceUsd)}`}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>

        {/* TAB 2: Maono Vaults & Multi-Asset Investment Pools */}
        <TabsContent value="vaults" className="space-y-4 mt-4">
          <div className="grid md:grid-cols-2 gap-4">
            {/* Maono Vaults */}
            <div className="bg-slate-800 rounded-xl p-5 border border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-white">Maono Vaults</h3>
                <Link to="/maonovault-management">
                  <Button size="sm" variant="outline" className="text-xs">
                    Manage Vaults <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
                  </Button>
                </Link>
              </div>
              {maonoVaults.length === 0 ? (
                <p className="text-sm text-slate-400">
                  No active Maono Vault positions yet. Create a savings or yield vault to compound returns.
                </p>
              ) : (
                maonoVaults.map((v) => (
                  <div key={v.id} className="bg-slate-900/60 rounded-lg p-3 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium text-white">{v.name}</span>
                      <span className="text-sm font-bold text-emerald-400">
                        ${Number(v.balanceUsd).toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-400">
                      <span>
                        {v.vaultType} · {v.currency} · {v.apyPct}% APY
                      </span>
                      <span className="text-teal-300">
                        +${Number(v.yieldGeneratedUsd).toLocaleString()} yield
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Investment Pools */}
            <div className="bg-slate-800 rounded-xl p-5 border border-slate-700 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-white">Multi-Asset Investment Pools</h3>
                <Link to="/investment-pools">
                  <Button size="sm" variant="outline" className="text-xs">
                    Explore Pools <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
                  </Button>
                </Link>
              </div>
              {investmentPools.length === 0 ? (
                <p className="text-sm text-slate-400">
                  No investment pool shares held yet. Allocate into multi-asset DAO pools for diversified exposure.
                </p>
              ) : (
                investmentPools.map((p) => (
                  <Link key={p.poolId} to={`/investment-pools/${p.poolId}`}>
                    <div className="bg-slate-900/60 hover:bg-slate-700/70 rounded-lg p-3 space-y-1 transition-colors">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-white">
                          {p.name} ({p.symbol})
                        </span>
                        <span className="text-sm font-bold text-white">
                          ${Number(p.currentValueUsd).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate-400">
                        <span>
                          {p.sharesHeld} shares @ ${p.sharePriceUsd}
                        </span>
                        <span
                          className={
                            p.unrealizedPnlUsd >= 0 ? 'text-emerald-400' : 'text-red-400'
                          }
                        >
                          {p.unrealizedPnlUsd >= 0 ? '+' : ''}${p.unrealizedPnlUsd} (
                          {p.unrealizedPnlPct}%)
                        </span>
                      </div>
                    </div>
                  </Link>
                ))
              )}
            </div>
          </div>
        </TabsContent>

        {/* TAB 3: Asset Graph & Net Exposures */}
        <TabsContent value="exposures" className="space-y-4 mt-4">
          <div className="bg-slate-800 rounded-xl p-5 border border-slate-700 space-y-3">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-purple-400" />
              Composite Net Asset Exposures
            </h3>
            {exposures.length === 0 ? (
              <p className="text-sm text-slate-400">
                No on-chain or protocol asset exposures indexed yet.
              </p>
            ) : (
              <div className="grid sm:grid-cols-2 gap-3">
                {exposures.map((exp, idx) => (
                  <div key={idx} className="bg-slate-900/60 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-sm font-semibold text-white">
                        {exp.exposureName || exp.symbol}
                      </span>
                      <span className="text-sm font-bold text-emerald-400">
                        ${Number(exp.totalValueUSD || 0).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">
                      {(exp.breakdown || [])
                        .map((b: any) => `${b.protocol || 'wallet'}: ${b.weight}`)
                        .join(' · ')}
                    </p>
                  </div>
                ))}
              </div>
            )}

            {yields?.earned && yields.earned.length > 0 && (
              <div className="pt-3 border-t border-slate-700">
                <h4 className="text-sm font-semibold text-slate-200 mb-2">
                  Active Yield Positions
                </h4>
                <div className="grid sm:grid-cols-3 gap-2">
                  {yields.earned.map((y: any, idx: number) => (
                    <div key={idx} className="bg-slate-900/60 rounded-lg p-2.5 text-xs">
                      <p className="text-white font-medium">
                        {y.symbol} ({y.protocol})
                      </p>
                      <p className="text-emerald-400">
                        {y.apy}% APY · +${Number(y.projected || 0).toFixed(2)}/yr
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </TabsContent>

        {/* TAB 4: Drawdown Stress Scenarios & Risk Recommendations */}
        <TabsContent value="risks" className="space-y-4 mt-4">
          <div className="bg-slate-800 rounded-xl p-5 border border-slate-700 space-y-3">
            <h3 className="text-base font-bold text-white">Drawdown Stress Scenarios</h3>
            <div className="grid md:grid-cols-3 gap-3">
              {(forecast?.drawdownScenarios || []).map((sc: any) => (
                <div key={sc.id} className="bg-slate-900/70 rounded-lg p-4 border border-slate-700">
                  <p className="text-sm font-semibold text-white">{sc.name}</p>
                  <p className="text-xs text-slate-400 mt-1">{sc.description}</p>
                  <p className="text-lg font-bold text-red-400 mt-2">
                    {sc.estimatedImpactPct}% (${Number(sc.estimatedImpactUsd).toLocaleString()})
                  </p>
                  <p className="text-xs text-slate-300 mt-1">
                    Projected NAV: ${Number(sc.projectedNavUsd).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>

            {risks?.recommendations && risks.recommendations.length > 0 && (
              <div className="pt-3 border-t border-slate-700 space-y-2">
                <h4 className="text-sm font-semibold text-white">Risk Advisory</h4>
                {risks.recommendations.map((rec: string, idx: number) => (
                  <div
                    key={idx}
                    className="bg-slate-900/60 rounded-lg p-2.5 text-xs text-slate-300"
                  >
                    {rec}
                  </div>
                ))}
              </div>
            )}
          </div>
        </TabsContent>
      </Tabs>

      {/* Opportunities */}
      {data?.opportunities && data.opportunities.length > 0 && (
        <div className="bg-slate-800 rounded-xl p-6">
          <h3 className="text-lg font-bold text-white mb-4">Investment Opportunities</h3>
          <div className="space-y-3">
            {data.opportunities.map((opp: any, idx: number) => (
              <Link key={idx} to={opp.href || '#'}>
                <div className="bg-slate-700 rounded-lg p-4 hover:bg-slate-600 transition-colors cursor-pointer">
                  <div className="flex items-start justify-between mb-2">
                    <h4 className="text-white font-medium">{opp.title}</h4>
                    <span
                      className={`text-sm font-bold ${
                        opp.apr >= 20
                          ? 'text-green-400'
                          : opp.apr >= 10
                          ? 'text-blue-400'
                          : 'text-slate-300'
                      }`}
                    >
                      {opp.apr}% APR
                    </span>
                  </div>
                  <p className="text-slate-400 text-sm mb-3">{opp.description}</p>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs px-2 py-1 rounded ${
                        opp.risk === 'low'
                          ? 'bg-green-600/30 text-green-300'
                          : opp.risk === 'medium'
                          ? 'bg-amber-600/30 text-amber-300'
                          : 'bg-red-600/30 text-red-300'
                      }`}
                    >
                      {opp.risk} risk
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </div>
      )}

      {/* Alerts */}
      {data?.alerts && data.alerts.length > 0 && (
        <div className="bg-slate-800 rounded-xl p-6">
          <h3 className="text-lg font-bold text-white mb-4">⚡ Active Alerts</h3>
          <div className="space-y-2">
            {data.alerts.map((alert: any, idx: number) => (
              <div key={idx} className="bg-slate-700 rounded-lg p-3 text-sm text-slate-300">
                {typeof alert === 'string' ? alert : alert.message}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Power Tools */}
      <div className="bg-slate-800 rounded-xl p-6 border border-slate-700">
        <h3 className="text-lg font-bold text-white mb-4">Investor &amp; Execution Tools</h3>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Link to="/maonovault-management">
            <Button variant="outline" className="w-full justify-start">
              🏦 Maono Vaults
            </Button>
          </Link>
          <Link to="/investment-pools">
            <Button variant="outline" className="w-full justify-start">
              📊 Investment Pools
            </Button>
          </Link>
          <Link to="/yuki">
            <Button variant="outline" className="w-full justify-start">
              ⚡ YUKI Trading &amp; Lending
            </Button>
          </Link>
          <Link to="/defi-dex">
            <Button variant="outline" className="w-full justify-start">
              🔄 Multi-Chain Swap
            </Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
