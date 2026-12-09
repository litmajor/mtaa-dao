import React, { useState, useMemo } from 'react';
import { TrendingUp, AlertCircle } from 'lucide-react';
import { useTreasuryData } from '../../hooks/useTreasuryData';

interface TreasuryData {
  totalAssets: number;
  tokenHoldings: Array<{
    symbol: string;
    amount: number;
    value: number;
    allocation: number;
    priced?: boolean;
    valuationNote?: string;
  }>;
  governanceWeight: number;
  monthlyBudget: number;
  spentThisMonth: number;
  valuationStatus?: 'healthy' | 'degraded' | 'unavailable';
  valuationIssues?: string[];
}

function formatUsdCompact(amount: number): string {
  if (!Number.isFinite(amount)) return '—';
  if (Math.abs(amount) >= 1_000_000) {
    return `$${(amount / 1_000_000).toFixed(2)}M`;
  }
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(amount);
}

interface TreasuryModeProps {
  exchanges: any[];
  bestPrice: number;
}

/**
 * Treasury Mode: DAO financial operations dashboard
 * 
 * Shows:
 * - Treasury composition and allocation
 * - Monthly budget tracking
 * - Governance voting power
 * - Institutional trade execution
 * - Treasury rebalancing tools
 */
export const TreasuryMode: React.FC<TreasuryModeProps> = ({ exchanges }) => {
  const [selectedTab, setSelectedTab] = useState<'portfolio' | 'budget' | 'governance' | 'transfers'>('portfolio');
  
  // Fetch real treasury data from smart contracts
  const { data: treasuryDataFromContract, loading, error, health, lastUpdated } = useTreasuryData({
    refreshInterval: 30000, // Refresh every 30 seconds
  });

  // No fabricated figures: show zeros until real treasury data arrives.
  const treasury: TreasuryData = treasuryDataFromContract || {
    totalAssets: 0,
    tokenHoldings: [],
    governanceWeight: 0,
    monthlyBudget: 0,
    spentThisMonth: 0,
    valuationStatus: 'unavailable',
    valuationIssues: [],
  };

  const budgetRemaining = treasury.monthlyBudget - treasury.spentThisMonth;
  const budgetUsage = treasury.monthlyBudget > 0 ? (treasury.spentThisMonth / treasury.monthlyBudget) * 100 : 0;
  const valuationIssues = treasury.valuationIssues || [];
  const isValuationDegraded =
    !error &&
    (treasury.valuationStatus === 'degraded' ||
      treasury.valuationStatus === 'unavailable' ||
      valuationIssues.length > 0);

  return (
    <div className="min-h-screen bg-slate-900 text-white">
      {/* Data Loading Indicator */}
      {loading && (
        <div className="fixed top-0 left-0 right-0 h-1 bg-gradient-to-r from-[#FF7F3F] to-amber-500 motion-safe:animate-pulse" />
      )}

      {/* Error Alert */}
      {error && (
        <div className="bg-red-900/30 border border-red-500 rounded-lg p-3 m-4 flex items-center gap-2 text-sm">
          <AlertCircle className="h-4 w-4 text-red-400 shrink-0" />
          <span className="text-red-200">Treasury data is unavailable right now. Figures below are not live.</span>
        </div>
      )}

      {/* Oracle / Valuation Degraded Alert */}
      {isValuationDegraded && (
        <div className="bg-amber-950/60 border border-amber-500/60 rounded-lg p-3 m-4 space-y-1 text-sm">
          <div className="flex items-center gap-2 font-semibold text-amber-300">
            <AlertCircle className="h-4 w-4 text-amber-400 shrink-0" />
            <span>
              {treasury.valuationStatus === 'unavailable'
                ? 'On-chain treasury valuation is currently unavailable'
                : 'Partial treasury valuation: one or more oracle feeds failed quorum or are frozen'}
            </span>
          </div>
          {valuationIssues.length > 0 && (
            <ul className="list-disc pl-6 text-xs text-amber-200/90 space-y-0.5">
              {valuationIssues.map((issue, idx) => (
                <li key={idx}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Header */}
      <div className="border-b border-slate-700 bg-slate-900/50 backdrop-blur-sm sticky top-16 z-40">
        <div className="max-w-7xl mx-auto px-4 py-6">
          <div className="flex items-center justify-between mb-4">
            <h1 className="text-3xl font-bold flex items-center gap-2">
              🔐 Treasury Operations
            </h1>
            <div className="text-right">
              <p className="text-slate-400 text-sm">Total Assets</p>
              <p className="text-3xl font-bold tabular-nums text-emerald-400">
                {treasury.valuationStatus === 'unavailable' ? 'Unavailable' : formatUsdCompact(treasury.totalAssets)}
              </p>
              {lastUpdated && (
                <p className="text-xs text-slate-500 mt-1">
                  Updated {new Date(lastUpdated).toLocaleTimeString()}
                </p>
              )}
            </div>
          </div>

          {/* Tabs */}
          <div className="flex flex-wrap gap-2 border-t border-slate-700 pt-4">
            {(['portfolio', 'budget', 'governance', 'transfers'] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setSelectedTab(tab)}
                className={`px-4 py-2 rounded transition-colors font-medium ${
                  selectedTab === tab
                    ? 'bg-[#FF7F3F] text-slate-950 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab === 'portfolio' && '🏦 Portfolio'}
                {tab === 'budget' && '💰 Budget'}
                {tab === 'governance' && '🗳️ Governance'}
                {tab === 'transfers' && '📤 Transfers'}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-7xl mx-auto px-4 py-8">
        {selectedTab === 'portfolio' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Holdings */}
            <div className="lg:col-span-2">
              <div className="bg-slate-800 rounded-lg border border-slate-700 p-6 mb-6">
                <h2 className="text-xl font-bold mb-6">Token Holdings</h2>

                {/* Allocation Chart */}
                <div className="mb-8">
                  <div className="flex gap-2 h-8 rounded-full overflow-hidden border border-slate-700">
                    {treasury.tokenHoldings.map((holding) => (
                      <div
                        key={holding.symbol}
                        className={`flex items-center justify-center text-xs font-bold ${
                          holding.symbol === 'ETH'
                            ? 'bg-sky-600 text-white'
                            : holding.symbol === 'USDC' || holding.symbol === 'cUSD'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-[#FF7F3F] text-slate-950'
                        }`}
                        style={{ width: `${holding.allocation}%` }}
                      >
                        {holding.symbol}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Holdings Table */}
                <div className="space-y-3">
                  {treasury.tokenHoldings.length === 0 ? (
                    <p className="text-sm text-slate-400">No on-chain token holdings reported.</p>
                  ) : (
                    treasury.tokenHoldings.map((holding) => (
                      <div
                        key={holding.symbol}
                        className="bg-slate-700/50 rounded p-4 flex items-center justify-between"
                      >
                        <div>
                          <p className="font-bold text-lg">{holding.symbol}</p>
                          <p className="text-sm text-slate-400 tabular-nums">
                            {holding.amount.toLocaleString()} tokens
                          </p>
                          {holding.priced === false && (
                            <p className="text-xs text-amber-400 mt-0.5">
                              {holding.valuationNote || 'Oracle price unavailable'}
                            </p>
                          )}
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-lg tabular-nums text-emerald-400">
                            {holding.priced === false ? 'Unpriced' : formatUsdCompact(holding.value)}
                          </p>
                          <p className="text-sm text-slate-400 tabular-nums">{holding.allocation.toFixed(1)}%</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Health Alerts */}
              <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
                <h3 className="text-lg font-bold mb-4 flex items-center gap-2">
                  <TrendingUp className="h-5 w-5 text-[#FF7F3F]" />
                  Treasury &amp; Oracle Diagnostics
                </h3>
                <div className="space-y-2 text-sm">
                  {health?.alerts && health.alerts.length > 0 ? (
                    health.alerts.map((alertItem, idx) => (
                      <p
                        key={idx}
                        className={
                          alertItem.severity === 'high'
                            ? 'text-red-400'
                            : alertItem.severity === 'medium'
                            ? 'text-amber-400'
                            : 'text-slate-300'
                        }
                      >
                        • {alertItem.message}
                      </p>
                    ))
                  ) : (
                    <p className="text-slate-400">
                      {treasury.valuationStatus === 'healthy'
                        ? 'All connected asset oracles and concentration checks are healthy.'
                        : 'Configure MultiAssetVault & oracle feeds to inspect live concentration alerts.'}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* KPIs */}
            <div className="space-y-4">
              <div className="bg-slate-800 rounded-lg border border-slate-700 p-4">
                <p className="text-slate-400 text-sm">Governance Weight</p>
                <p className="text-2xl font-bold tabular-nums text-[#FF7F3F] mt-2">
                  {treasury.governanceWeight.toFixed(1)}%
                </p>
                <p className="text-xs text-slate-400 mt-2">
                  Voting power in DAO
                </p>
              </div>

              <div className="bg-slate-800 rounded-lg border border-slate-700 p-4">
                <p className="text-slate-400 text-sm">Market Value</p>
                <p className="text-2xl font-bold tabular-nums text-emerald-400 mt-2">
                  {treasury.valuationStatus === 'unavailable' ? 'Unavailable' : formatUsdCompact(treasury.totalAssets)}
                </p>
                <p className="text-xs text-slate-400 mt-2">
                  Status: {treasury.valuationStatus || 'unknown'}
                </p>
              </div>

              <div className="bg-slate-800 rounded-lg border border-slate-700 p-4">
                <p className="text-slate-400 text-sm">Health Score</p>
                <div className="text-2xl font-bold tabular-nums text-sky-400 mt-2">
                  {health ? `${Math.round(health.score)}/100` : '—'}
                </div>
                <p className="text-xs text-slate-400 mt-2">
                  Based on live oracle &amp; concentration checks
                </p>
              </div>
            </div>
          </div>
        )}

        {selectedTab === 'budget' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
                <h2 className="text-xl font-bold mb-6">Monthly Budget</h2>

                {/* Progress Bar */}
                <div className="mb-6">
                  <div className="flex justify-between mb-2">
                    <span className="text-sm font-semibold">Spent this month</span>
                    <span className="text-sm font-mono text-slate-300">
                      ${treasury.spentThisMonth.toLocaleString()} / ${treasury.monthlyBudget.toLocaleString()}
                    </span>
                  </div>
                  <div className="w-full bg-slate-700 rounded-full h-3 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        budgetUsage > 90 ? 'bg-red-500' : budgetUsage > 70 ? 'bg-yellow-500' : 'bg-green-500'
                      }`}
                      style={{ width: `${Math.min(budgetUsage, 100)}%` }}
                    />
                  </div>
                  <p className="text-xs text-slate-400 mt-2">{budgetUsage.toFixed(0)}% used</p>
                </div>

                {/* Remaining Budget */}
                <div className="bg-slate-700/50 rounded p-4 mb-6">
                  <p className="text-slate-400 text-sm">Available Budget</p>
                  <p className="text-2xl font-bold text-green-400">
                    ${budgetRemaining.toLocaleString()}
                  </p>
                </div>

                {/* Recent Expenses */}
                <h3 className="text-lg font-bold mb-4">Recent Expenses</h3>
                <div className="space-y-2">
                  {[
                    { name: 'Developer Grants', amount: 125000, date: 'May 20' },
                    { name: 'Marketing Campaign', amount: 75000, date: 'May 18' },
                    { name: 'Infrastructure', amount: 50000, date: 'May 15' },
                    { name: 'Security Audit', amount: 37500, date: 'May 10' },
                  ].map((expense, idx) => (
                    <div key={idx} className="flex justify-between items-center p-3 bg-slate-700/50 rounded">
                      <div>
                        <p className="font-semibold text-sm">{expense.name}</p>
                        <p className="text-xs text-slate-400">{expense.date}</p>
                      </div>
                      <p className="font-bold text-orange-400">${expense.amount.toLocaleString()}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Actions */}
            <div>
              <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
                <h3 className="font-bold mb-4">Budget Actions</h3>
                <div className="space-y-2">
                  <button className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded font-semibold text-sm transition-colors">
                    Propose New Budget
                  </button>
                  <button className="w-full px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded font-semibold text-sm transition-colors">
                    View All Expenses
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {selectedTab === 'governance' && (
          <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
            <h2 className="text-xl font-bold mb-6">🗳️ Governance Position</h2>
            
            {/* Health Status */}
            {health && (
              <div className="mb-6">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm font-semibold">Treasury Health Score</span>
                  <span className={`text-2xl font-bold ${
                    health.score >= 80 ? 'text-green-400' :
                    health.score >= 60 ? 'text-yellow-400' :
                    'text-red-400'
                  }`}>
                    {health.score.toFixed(0)}/100
                  </span>
                </div>
                
                {health.alerts.length > 0 && (
                  <div className="space-y-2 mt-4">
                    <p className="text-sm font-semibold text-slate-300">Alerts:</p>
                    {health.alerts.map((alert, idx) => (
                      <div 
                        key={idx}
                        className={`p-3 rounded text-sm ${
                          alert.severity === 'high' ? 'bg-red-900/30 text-red-200 border border-red-600' :
                          alert.severity === 'medium' ? 'bg-yellow-900/30 text-yellow-200 border border-yellow-600' :
                          'bg-blue-900/30 text-blue-200 border border-blue-600'
                        }`}
                      >
                        {alert.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            
            <p className="text-slate-400">Governance voting power and proposal participation coming soon...</p>
          </div>
        )}

        {selectedTab === 'transfers' && (
          <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
            <h2 className="text-xl font-bold mb-6">📤 Transfers</h2>
            <p className="text-slate-400">Treasury transfer interface coming soon...</p>
          </div>
        )}
      </div>
    </div>
  );
};
