/**
 * YUKI TRADING DASHBOARD - UNIFIED 5-WORKSPACE TRADING HUB
 *
 * Workspaces:
 * 1. Terminal (CEX Spot/Futures, Non-Custodial DEX Swap & Move, Charts & TA)
 * 2. Portfolio & Positions (Live CEX NAV, Balances, Open Futures Positions)
 * 3. Automation & Bots (TWAP Algo, Strategies, Non-Custodial Rebalance)
 * 4. Opportunities & Intel (Opportunity Scanner, CEX-CEX Arbitrage, Symbol Universe, Watchlist, Alerts)
 * 5. Risk & Guardrails (DB-enforced limits, Asset Allowlist, Emergency Kill Switch)
 */

import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import { Shield, Power, RefreshCw, AlertTriangle, Trash2, Plus, ArrowRightLeft } from 'lucide-react';
import { ErrorState, EmptyState } from '@/components/ui/fintech-states';
import { LoadingState, PartialState } from '@/components/ui/fintech-states';
import { Button } from '@/components/ui/button';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { useAuth } from '@/contexts/auth-context';
import CexManager from './CexManager';
import StrategyMarketplace from './StrategyMarketplace';
import type { OpportunityData as Opportunity } from '../../types/opportunities';
import WatchlistSection from '@/components/dashboard/WatchlistSection';
import * as yukiApi from '../../api/yukiApi';
import { OpportunityScannerDashboard } from '../OpportunityScannerDashboard';
import { useYukiStore } from '../../stores/useYukiStore';
import { useWatchlist } from '@/hooks/useWatchlist';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import StakingComponent from '../staking/StakingComponent';
import { YukiProvider } from '../../contexts/YukiProvider';
import RiskControls from './RiskControls';
import AlgoTradingPanel from './AlgoTradingPanel';
import RebalancingPanel from './RebalancingPanel';
import StrategiesHub from './StrategiesHub';
import LendingPanel from './LendingPanel';
import AdvancedSwap from '../dex/AdvancedSwap';
import AssetInspectorDrawer from './AssetInspectorDrawer';
import useOHLCV, { type OHLCVTimeframe } from '../../hooks/useOHLCV';

const ChartsSection = lazy(() => import('../dashboard/ChartsSection'));

type WorkspaceId = 'terminal' | 'portfolio' | 'automation' | 'opportunities' | 'risk';

export default function YukiDashboard() {
  const [workspace, setWorkspace] = useState<WorkspaceId>('terminal');
  const [terminalTab, setTerminalTab] = useState<'cex' | 'dex' | 'lending' | 'charts'>('cex');
  const [automationTab, setAutomationTab] = useState<'algo' | 'strategies' | 'rebalance'>('algo');
  const [intelTab, setIntelTab] = useState<'scanner' | 'arbitrage' | 'universe' | 'watchlist' | 'alerts'>('scanner');

  const { identityTransition } = useAuth();
  const { userId, identityGeneration, isTransitionSettled } = identityTransition;
  const isIdentityReady = isTransitionSettled && Boolean(userId);
  const latestScopeRef = useRef({ userId, identityGeneration, isTransitionSettled });
  latestScopeRef.current = { userId, identityGeneration, isTransitionSettled };

  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [opportunitiesLoading, setOpportunitiesLoading] = useState(true);
  const [opportunitiesError, setOpportunitiesError] = useState<string | null>(null);
  const [portfolioData, setPortfolioData] = useState<any>(null);
  const [portfolioLoading, setPortfolioLoading] = useState(true);
  const [portfolioError, setPortfolioError] = useState<string | null>(null);
  const [portfolioUpdatedAt, setPortfolioUpdatedAt] = useState<number | null>(null);
  const [isPortfolioStale, setIsPortfolioStale] = useState(false);
  const [killSwitchActive, setKillSwitchActive] = useState(false);
  const [riskSettingsLoading, setRiskSettingsLoading] = useState(true);
  const [riskSettingsError, setRiskSettingsError] = useState<string | null>(null);
  const [togglingKillSwitch, setTogglingKillSwitch] = useState(false);
  const [stakingModalOpen, setStakingModalOpen] = useState(false);
  const [inspectedAsset, setInspectedAsset] = useState<string | null>(null);

  const setPreFilledTrade = useYukiStore((state) => state.setPreFilledTrade);
  const { watchlists } = useWatchlist();

  const [chartSymbol, setChartSymbol] = useState('CELO/USDC');
  const [chartTimeframe, setChartTimeframe] = useState<OHLCVTimeframe>('5m');
  const { candles, error: chartError, refetch: refetchOHLCV, isRefetching } = useOHLCV(
    chartSymbol,
    chartTimeframe,
    200,
    'auto'
  );

  const refreshGlobalState = useCallback(async (signal?: AbortSignal) => {
    if (!isTransitionSettled || !userId) {
      return;
    }

    const capturedUserId = userId;
    const capturedGeneration = identityGeneration;
    const isScopeCurrent = () => {
      const latest = latestScopeRef.current;
      return (
        !signal?.aborted &&
        latest.isTransitionSettled &&
        latest.userId === capturedUserId &&
        latest.identityGeneration === capturedGeneration
      );
    };

    setPortfolioLoading(true);
    setOpportunitiesLoading(true);
    setRiskSettingsLoading(true);
    setRiskSettingsError(null);
    const [opsResult, portfolioResult, riskResult] = await Promise.allSettled([
      yukiApi.fetchOpportunities(),
      yukiApi.getPortfolio(),
      yukiApi.getRiskSettings(),
    ]);

    if (!isScopeCurrent()) {
      return;
    }

    if (opsResult.status === 'fulfilled') {
      const rawOps: any = opsResult.value;
      const items = Array.isArray(rawOps)
        ? rawOps
        : Array.isArray(rawOps?.data)
          ? rawOps.data
          : null;
      if (Array.isArray(items)) {
        setOpportunities(
          items.map((item: any) => ({
            id: String(item.id ?? ''),
            symbol: String(item.symbol ?? item.pair ?? item.ticker ?? ''),
            type: (item.type === 'arbitrage' || item.type === 'dex-spread' || item.type === 'emerging-token')
              ? item.type
              : 'arbitrage',
            venue1: String(item.buyVenue ?? item.venue1 ?? ''),
            venue2: String(item.sellVenue ?? item.venue2 ?? ''),
            price1: Number(item.buyPrice ?? item.price1 ?? item.price ?? 0),
            price2: Number(item.sellPrice ?? item.price2 ?? item.price_alt ?? 0),
            profitPercent: Number(item.profitPercent ?? item.profitPct ?? item.profit ?? 0),
            profitAmount: typeof item.profitAmount === 'number' ? item.profitAmount : undefined,
            volume: Number(item.volume ?? 0),
            timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
            confidence: Number(item.confidence ?? 0),
            risk: item.risk === 'high' || item.risk === 'medium' ? item.risk : 'low',
          }))
        );
        setOpportunitiesError(null);
      } else {
        setOpportunitiesError('The opportunity feed returned an unexpected response.');
      }
    } else {
      setOpportunitiesError(
        opsResult.reason instanceof Error
          ? opsResult.reason.message
          : 'Failed to load market opportunities.',
      );
    }
    setOpportunitiesLoading(false);

    if (portfolioResult.status === 'fulfilled' && portfolioResult.value) {
      const pData: any = (portfolioResult.value as any)?.data ?? portfolioResult.value;
      setPortfolioData(pData);
      setPortfolioError(null);
      setPortfolioUpdatedAt(Date.now());
      setIsPortfolioStale(false);
    } else if (portfolioResult.status === 'rejected') {
      const msg =
        portfolioResult.reason instanceof Error
          ? portfolioResult.reason.message
          : 'Failed to load exchange portfolio';
      setPortfolioError(msg);
      setPortfolioData((prev: any) => {
        if (prev) {
          setIsPortfolioStale(true);
        }
        return prev;
      });
    }
    setPortfolioLoading(false);

    if (riskResult.status === 'fulfilled' && riskResult.value) {
      const rData: any = (riskResult.value as any)?.data ?? riskResult.value;
      if (typeof rData?.killSwitchActive === 'boolean') {
        setKillSwitchActive(rData.killSwitchActive);
        setRiskSettingsError(null);
      } else {
        setRiskSettingsError('Risk settings did not confirm the kill-switch state.');
      }
    } else {
      setRiskSettingsError(
        riskResult.status === 'rejected' && riskResult.reason instanceof Error
          ? riskResult.reason.message
          : 'Risk settings are unavailable.',
      );
    }
    setRiskSettingsLoading(false);
  }, [identityGeneration, isTransitionSettled, userId]);

  useEffect(() => {
    setOpportunities([]);
    setOpportunitiesError(null);
    setOpportunitiesLoading(!isTransitionSettled);
    setPortfolioData(null);
    setPortfolioError(null);
    setPortfolioUpdatedAt(null);
    setIsPortfolioStale(false);
    setRiskSettingsError(null);
    setRiskSettingsLoading(!isTransitionSettled);

    if (!isIdentityReady) {
      setPortfolioLoading(!isTransitionSettled);
      return;
    }

    const controller = new AbortController();
    void refreshGlobalState(controller.signal);
    return () => {
      controller.abort();
    };
  }, [isIdentityReady, isTransitionSettled, refreshGlobalState]);

  const handleToggleKillSwitch = async () => {
    if (riskSettingsLoading || riskSettingsError) return;
    setTogglingKillSwitch(true);
    try {
      const res: any = await yukiApi.setRiskKillSwitch(!killSwitchActive);
      const next = res?.data?.killSwitchActive ?? res?.killSwitchActive;
      if (typeof next !== 'boolean') {
        throw new Error('Risk service did not confirm the kill-switch state.');
      }
      setKillSwitchActive(next);
      setRiskSettingsError(null);
    } catch (err) {
      console.error('Kill switch toggle failed:', err);
      setRiskSettingsError(
        err instanceof Error ? err.message : 'Could not confirm the kill-switch state.',
      );
    } finally {
      setTogglingKillSwitch(false);
    }
  };

  const handleOpportunityClick = (op: Opportunity) => {
    if (op.type === 'emerging-token') {
      setStakingModalOpen(true);
      return;
    }
    const [base, quote] = op.symbol?.split('/') ?? ['USDC', 'ETH'];
    setPreFilledTrade({
      tokenIn: base || 'USDC',
      tokenOut: quote || 'ETH',
      recommendedAmount: op.profitAmount != null ? String(op.profitAmount) : String(op.profitPercent ?? 100),
    });
    setWorkspace('terminal');
    setTerminalTab('dex');
  };

  const handleTradeToken = (symbol: string) => {
    setPreFilledTrade({ tokenIn: 'USDC', tokenOut: symbol, recommendedAmount: '100' });
    setWorkspace('terminal');
    setTerminalTab('dex');
  };

  const custodyBadge =
    workspace === 'terminal' && terminalTab === 'dex'
      ? { label: 'Non-Custodial (Wallet-Signed)', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' }
      : workspace === 'automation' && automationTab === 'rebalance'
        ? { label: 'Non-Custodial Prepare', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' }
        : { label: 'CEX Delegated (API Key)', cls: 'bg-blue-500/15 text-blue-300 border-blue-500/40' };
  const connectedAccounts =
    typeof portfolioData?.performance?.connectedAccounts === 'number'
        ? portfolioData.performance.connectedAccounts
        : Array.isArray(portfolioData?.accounts)
          ? portfolioData.accounts.length
          : null;
  const openPositionCount =
    typeof portfolioData?.performance?.openPositionCount === 'number'
        ? portfolioData.performance.openPositionCount
        : Array.isArray(portfolioData?.openPositions)
          ? portfolioData.openPositions.length
          : null;
  const cexNavLabel =
    portfolioLoading && !portfolioData
        ? 'Loading'
        : portfolioError && !portfolioData
          ? 'Unavailable'
          : connectedAccounts === 0
            ? 'No exchange connected'
            : typeof portfolioData?.totalValueUsd === 'number'
              && Number.isFinite(portfolioData.totalValueUsd)
              ? `$${portfolioData.totalValueUsd.toLocaleString()}`
              : 'Unavailable';

  return (
    <YukiProvider>
        <div data-environment="yuki" className="min-h-screen bg-background p-4 text-foreground md:p-6">
          <div className="mx-auto max-w-7xl space-y-4">
            <WorkspaceHeader
              environment="yuki"
              title="Yuki Markets & Operations"
              description="A dense operational workspace for exchange, portfolio, automation, market intelligence, and risk controls."
              className="lg:sticky lg:top-20 z-30"
              context={
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span>
                    CEX NAV: <strong className="text-foreground">{cexNavLabel}</strong>
                    {isPortfolioStale && <span className="ml-1">(Stale)</span>}
                  </span>
                  <span>Accounts: <strong className="text-foreground">{connectedAccounts ?? 'Unavailable'}</strong></span>
                  <span>Positions: <strong className="text-foreground">{openPositionCount ?? 'Unavailable'}</strong></span>
                  <span>
                    Opportunities:{' '}
                    <strong className="text-foreground">
                      {opportunitiesLoading ? 'Loading' : opportunitiesError ? 'Unavailable' : opportunities.length}
                    </strong>
                  </span>
                  <span className={`rounded border px-2 py-0.5 font-medium ${custodyBadge.cls}`}>
                    {custodyBadge.label}
                  </span>
                </div>
              }
              actions={
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void refreshGlobalState()}
                    disabled={portfolioLoading || opportunitiesLoading || riskSettingsLoading}
                  >
                    <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Refresh
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={killSwitchActive ? 'destructive' : 'outline'}
                    onClick={handleToggleKillSwitch}
                    disabled={togglingKillSwitch || riskSettingsLoading || Boolean(riskSettingsError)}
                    aria-pressed={riskSettingsLoading || riskSettingsError ? undefined : killSwitchActive}
                    aria-label={
                      riskSettingsLoading
                        ? 'Kill switch state loading'
                        : riskSettingsError
                          ? 'Kill switch state unavailable'
                          : `Kill switch ${killSwitchActive ? 'active' : 'inactive'}`
                    }
                  >
                    <Power className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    {riskSettingsLoading
                      ? 'Checking guardrails'
                      : riskSettingsError
                        ? 'Guardrails unavailable'
                        : killSwitchActive
                          ? 'KILL SWITCH: ON'
                          : 'Kill Switch'}
                  </Button>
                  <Button type="button" size="sm" onClick={() => setWorkspace('risk')}>
                    <Shield className="mr-1.5 h-4 w-4" aria-hidden="true" /> Risk Limits
                  </Button>
                </>
              }
            />

            {riskSettingsError && (
              <PartialState
                title="Risk guardrails unavailable"
                message={`${riskSettingsError} Do not assume the kill switch is active or inactive.`}
                onRetry={() => void refreshGlobalState()}
              />
            )}

          {killSwitchActive && (
            <div className="bg-rose-950/70 border border-rose-500/60 rounded-xl p-3 flex items-center justify-between text-xs text-rose-200">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                <span>
                  <strong>Emergency Kill Switch is ACTIVE.</strong> All manual and automated CEX orders (spot, futures, TWAP, strategies, arbitrage) are blocked server-side.
                </span>
              </div>
              <button onClick={() => setWorkspace('risk')} className="underline font-semibold whitespace-nowrap ml-3">
                Manage in Risk
              </button>
            </div>
          )}

          {/* 5 FOCUSED WORKSPACES */}
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-2 flex gap-2 overflow-x-auto">
            {[
              { id: 'terminal' as const, label: '🖥️ Terminal' },
              { id: 'portfolio' as const, label: '💼 Portfolio & Positions' },
              { id: 'automation' as const, label: '🤖 Automation & Bots' },
              { id: 'opportunities' as const, label: '⚡ Opportunities & Intel' },
              { id: 'risk' as const, label: '🛡️ Risk & Guardrails' },
            ].map((w) => (
              <button
                key={w.id}
                onClick={() => setWorkspace(w.id)}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  workspace === w.id
                    ? 'bg-blue-600 text-white'
                    : 'text-slate-300 hover:text-white hover:bg-slate-800'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-12 gap-4">
            <main className="col-span-12 lg:col-span-8 space-y-4">
              {workspace === 'terminal' && (
                <section className="bg-slate-900 border border-slate-700 rounded-xl p-4 space-y-4">
                  <div className="flex gap-2 border-b border-slate-800 pb-3">
                    {[
                      { id: 'cex' as const, label: 'CEX Spot & Futures' },
                      { id: 'dex' as const, label: 'Non-Custodial DEX Swap & Move' },
                      { id: 'lending' as const, label: 'Lending (Aave/Moola/Morpho/Euler)' },
                      { id: 'charts' as const, label: 'Charts & TA' },
                    ].map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setTerminalTab(t.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          terminalTab === t.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {terminalTab === 'cex' && <CexManager />}
                  {terminalTab === 'dex' && (
                    <div className="space-y-4">
                      <AdvancedSwap />
                      <NonCustodialMoveCard />
                      <KesRampCard />
                    </div>
                  )}
                  {terminalTab === 'lending' && <LendingPanel />}
                  {terminalTab === 'charts' && (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        {watchlists
                          .flatMap((w) => w.items)
                          .filter((item) => item.item_type === 'symbol')
                          .map((item) => (
                            <button
                              key={item.id}
                              onClick={() => setChartSymbol(item.target_name)}
                              className={`px-3 py-1.5 rounded-lg text-xs font-medium ${
                                chartSymbol === item.target_name
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                              }`}
                            >
                              {item.target_name}
                            </button>
                          ))}
                      </div>
                      <Suspense fallback={<div className="h-72 bg-slate-800 rounded-lg animate-pulse" />}>
                        <ChartsSection
                          selectedPair={chartSymbol}
                          timeframe={chartTimeframe}
                          candles={candles || []}
                          onTimeframeChange={(tf: string) => setChartTimeframe(tf as OHLCVTimeframe)}
                          onRefresh={refetchOHLCV}
                          isRefreshing={isRefetching}
                          error={chartError}
                        />
                      </Suspense>
                    </div>
                  )}
                </section>
              )}

              {workspace === 'portfolio' && (
                <PortfolioWorkspace
                  portfolioData={portfolioData}
                  portfolioLoading={portfolioLoading}
                  portfolioError={portfolioError}
                  isPortfolioStale={isPortfolioStale}
                  portfolioUpdatedAt={portfolioUpdatedAt}
                  watchlists={watchlists}
                  onRefresh={() => void refreshGlobalState()}
                  onConnectExchange={() => {
                    setWorkspace('terminal');
                    setTerminalTab('cex');
                  }}
                  onInspectAsset={setInspectedAsset}
                />
              )}

              {workspace === 'automation' && (
                <section className="bg-slate-900 border border-slate-700 rounded-xl p-4 space-y-4">
                  <div className="flex gap-2 border-b border-slate-800 pb-3">
                    {[
                      { id: 'algo' as const, label: 'TWAP / Algo Execution' },
                      { id: 'strategies' as const, label: 'Strategies & Live Runner' },
                      { id: 'rebalance' as const, label: 'Non-Custodial Rebalance' },
                    ].map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setAutomationTab(t.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                          automationTab === t.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  {automationTab === 'algo' && <AlgoTradingPanel />}
                  {automationTab === 'strategies' && (
                    <StrategiesHub onSwitchToRebalance={() => setAutomationTab('rebalance')} />
                  )}
                  {automationTab === 'rebalance' && <RebalancingPanel />}
                </section>
              )}

              {workspace === 'opportunities' && (
                <section className="bg-slate-900 border border-slate-700 rounded-xl p-4 space-y-4">
                  <div className="flex gap-2 border-b border-slate-800 pb-3 overflow-x-auto">
                    {[
                      { id: 'scanner' as const, label: 'Opportunity Scanner' },
                      { id: 'arbitrage' as const, label: 'CEX-CEX Spatial Arbitrage' },
                      { id: 'universe' as const, label: 'Symbol Universe' },
                      { id: 'watchlist' as const, label: 'Watchlist' },
                      { id: 'alerts' as const, label: 'Price & Vault Alerts' },
                    ].map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setIntelTab(t.id)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                          intelTab === t.id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  {intelTab === 'scanner' && <OpportunityScannerDashboard />}
                  {intelTab === 'arbitrage' && <SpatialArbitragePanel />}
                  {intelTab === 'universe' && (
                    <SymbolUniversePanel onTradeToken={handleTradeToken} onInspectAsset={setInspectedAsset} />
                  )}
                  {intelTab === 'watchlist' && <WatchlistSection onTradeToken={handleTradeToken} />}
                  {intelTab === 'alerts' && <AlertsSection />}
                </section>
              )}

              {workspace === 'risk' && (
                <div className="space-y-4">
                  <RiskControls />
                  <TelegramLinkCard />
                </div>
              )}
            </main>

            {/* INTELLIGENCE STREAM SIDEBAR */}
            <aside className="col-span-12 lg:col-span-4 space-y-4">
              <AlertsSection compact />
              <div className="bg-slate-800/60 rounded-xl border border-slate-700 p-4 text-sm">
                <h4 className="font-semibold mb-2">Opportunity Feed</h4>
                <div className="space-y-2">
                  {opportunitiesLoading ? (
                    <LoadingState label="Loading market opportunities" />
                  ) : opportunitiesError ? (
                    <ErrorState
                      title="Opportunity feed unavailable"
                      message={opportunitiesError}
                      onRetry={() => void refreshGlobalState()}
                    />
                  ) : opportunities.length > 0 ? (
                    opportunities.slice(0, 6).map((op, idx) => (
                      <button
                        key={idx}
                        onClick={() => (op.symbol ? setInspectedAsset(op.symbol) : handleOpportunityClick(op))}
                        className="w-full text-left p-3 bg-slate-900 rounded-lg flex items-start justify-between hover:bg-slate-800 transition-colors border border-slate-800 hover:border-blue-500/50"
                      >
                        <div>
                          <div className="text-sm font-medium text-white">{op.symbol || op.id}</div>
                          <div className="text-xs text-slate-400">
                            {op.venue1 && op.venue2 ? `${op.venue1} → ${op.venue2}` : op.type}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded text-xs ${
                            op.risk === 'high' ? 'bg-red-600' : op.risk === 'medium' ? 'bg-amber-600' : 'bg-emerald-600'
                          }`}
                        >
                          {op.risk ? op.risk.toUpperCase() : 'LOW'}
                        </span>
                      </button>
                    ))
                  ) : (
                    <EmptyState
                      title="No opportunities detected"
                      description="The market opportunity feed returned no current results."
                    />
                  )}
                </div>
              </div>
            </aside>
          </div>
        </div>

        <Dialog open={stakingModalOpen} onOpenChange={setStakingModalOpen}>
          <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto bg-slate-900 border-slate-700 p-0 sm:rounded-xl">
            <div className="p-1">
              <StakingComponent />
            </div>
          </DialogContent>
        </Dialog>

        <AssetInspectorDrawer
          asset={inspectedAsset}
          onClose={() => setInspectedAsset(null)}
          onTradeCex={(pair) => {
            setChartSymbol(pair);
            setWorkspace('terminal');
            setTerminalTab('cex');
          }}
          onSwapDex={(sym) => handleTradeToken(sym)}
        />
      </div>
    </YukiProvider>
  );
}

const PortfolioWorkspace = ({
  portfolioData,
  portfolioLoading,
  portfolioError,
  isPortfolioStale,
  portfolioUpdatedAt,
  watchlists,
  onRefresh,
  onConnectExchange,
  onInspectAsset,
}: {
  portfolioData: any;
  portfolioLoading: boolean;
  portfolioError: string | null;
  isPortfolioStale: boolean;
  portfolioUpdatedAt: number | null;
  watchlists: ReturnType<typeof useWatchlist>['watchlists'];
  onRefresh: () => void;
  onConnectExchange: () => void;
  onInspectAsset: (symbol: string) => void;
}) => {
  const assets = Array.isArray(portfolioData?.assets) ? portfolioData.assets : [];
  const openPositions = Array.isArray(portfolioData?.openPositions) ? portfolioData.openPositions : [];
  const warnings: any[] = Array.isArray(portfolioData?.warnings) ? portfolioData.warnings : [];
  const connectedAccounts =
    typeof portfolioData?.performance?.connectedAccounts === 'number'
      ? portfolioData.performance.connectedAccounts
      : Array.isArray(portfolioData?.accounts)
        ? portfolioData.accounts.length
        : null;
  const allWatchlistItems = watchlists.flatMap((w) => w.items);

  if (portfolioLoading && !portfolioData) {
    return (
      <div className="bg-slate-800 rounded-xl border border-slate-700 p-6 text-sm text-slate-300">
        Loading connected exchange accounts and positions...
      </div>
    );
  }

  if (portfolioError && !portfolioData) {
    return (
      <ErrorState
        title="Exchange portfolio unavailable"
        message={portfolioError}
        onRetry={onRefresh}
      />
    );
  }

  if (!portfolioError && connectedAccounts === 0) {
    return (
      <div className="space-y-4">
        <EmptyState
          title="No exchange account connected"
          description="Connect a CEX API key in the Terminal → CEX tab to view live exchange balances and open futures positions. Non-custodial DEX swaps and charts remain available."
          actionLabel="Connect Exchange"
          onAction={onConnectExchange}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {isPortfolioStale && portfolioError && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200">
          <span>
            Stale exchange data{portfolioUpdatedAt ? ` (last synced ${new Date(portfolioUpdatedAt).toLocaleTimeString()})` : ''}: refresh failed ({portfolioError}).
          </span>
          <button onClick={onRefresh} className="px-2.5 py-1 rounded bg-slate-700 hover:bg-slate-600 text-white">
            Retry
          </button>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-4 py-2.5 text-xs text-amber-200">
          Partial exchange sync: {warnings.map((w: any) => (typeof w === 'string' ? w : `${w.exchange || 'Exchange'}: ${w.error || 'failed'}`)).join(' · ')}
        </div>
      )}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-slate-800 p-4 rounded-xl border border-slate-700">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-400">Aggregated CEX NAV</p>
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-300">
              Temporary Liquidity
            </span>
          </div>
          <p className="text-2xl font-bold mt-1">
            {typeof portfolioData?.totalValueUsd === 'number' && Number.isFinite(portfolioData.totalValueUsd)
              ? `$${portfolioData.totalValueUsd.toLocaleString()}`
              : 'Unavailable'}
          </p>
          <p className="text-[11px] text-slate-400 mt-1">
            Treat exchange balances as temporary bridges — sweep settled funds to your self-custody wallet or Chama treasury.
          </p>
        </div>
        <div className="bg-slate-800 p-4 rounded-xl border border-slate-700">
          <p className="text-xs text-slate-400">Unrealized Futures PnL</p>
          <p className={`text-2xl font-bold mt-1 ${Number(portfolioData?.performance?.unrealizedPnlUsd ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            ${Number(portfolioData?.performance?.unrealizedPnlUsd ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="bg-slate-800 p-4 rounded-xl border border-slate-700 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-400">Open Futures Positions</p>
            <p className="text-2xl font-bold mt-1">{openPositions.length}</p>
          </div>
          <button onClick={onRefresh} className="px-3 py-1.5 rounded bg-slate-700 hover:bg-slate-600 text-xs">
            Sync
          </button>
        </div>
      </div>

      <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-200 uppercase tracking-wider">CEX Asset Allocation</h3>
            <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-amber-300">
              Temporary Liquidity
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href="/wallet"
              className="rounded-md bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white transition-colors"
            >
              Move to My Wallet
            </a>
            <a
              href="/daos"
              className="rounded-md border border-slate-600 bg-slate-900 hover:bg-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200 transition-colors"
            >
              Send to Chama Treasury
            </a>
          </div>
        </div>
        {assets.length === 0 ? (
          <p className="text-xs text-slate-400">No CEX balances found across active credentials.</p>
        ) : (
          <div className="space-y-2">
            {assets.map((a: any) => (
              <button
                key={a.symbol}
                onClick={() => onInspectAsset(a.symbol)}
                className="w-full text-left flex justify-between items-center bg-slate-900 hover:bg-slate-800 border border-transparent hover:border-blue-500/40 p-3 rounded-lg text-xs transition-colors"
              >
                <div>
                  <span className="font-bold text-white">{a.symbol}</span>
                  <span className="text-slate-400 ml-2">{Number(a.amount).toFixed(4)}</span>
                </div>
                <div className="text-right">
                  <div className="font-semibold text-emerald-300">${Number(a.valueUsd).toFixed(2)}</div>
                  <div className="text-slate-400">{(Number(a.allocation) * 100).toFixed(1)}%</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-200 uppercase tracking-wider">Watchlist Summary ({allWatchlistItems.length})</h3>
        {allWatchlistItems.length === 0 ? (
          <p className="text-xs text-slate-400">No watchlist items yet.</p>
        ) : (
          <div className="space-y-2">
            {allWatchlistItems.slice(0, 6).map((item) => (
              <div key={item.id} className="flex justify-between items-center bg-slate-900 p-2.5 rounded-lg text-xs">
                <span className="font-medium text-white">{item.target_name} ({item.item_type})</span>
                <span className="text-slate-300">
                  {item.liveValueSource === 'live' && item.liveValue !== null ? `$${item.liveValue.toLocaleString()}` : 'pending'}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

const KesRampCard = () => {
  const [direction, setDirection] = useState<'fund' | 'cashout'>('fund');
  const [phoneNumber, setPhoneNumber] = useState('+254712345678');
  const [walletAddress, setWalletAddress] = useState('');
  const [amount, setAmount] = useState('1000');
  const [token, setToken] = useState<'cUSD' | 'USDC' | 'USDT'>('cUSD');
  const [chain, setChain] = useState<'celo' | 'base' | 'polygon' | 'arbitrum' | 'ethereum'>('celo');
  const [quoteRes, setQuoteRes] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleQuote = async () => {
    setLoading(true);
    setError(null);
    setQuoteRes(null);
    try {
      const res: any =
        direction === 'fund'
          ? await yukiApi.getKesFundQuote({
              phoneNumber,
              walletAddress,
              fiatAmount: amount,
              targetToken: token,
              targetChain: chain,
            })
          : await yukiApi.getKesCashoutQuote({
              phoneNumber,
              walletAddress,
              cryptoAmount: amount,
              sourceToken: token,
              sourceChain: chain,
            });
      setQuoteRes(res?.data ?? res);
    } catch (err: any) {
      setError(err?.message || 'Failed to get KES quote');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-3 text-xs">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-white">KES ↔ USDC / USDT / cUSD (Fund & Cash Out)</h3>
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
              Self-Custody Vault Destination
            </span>
          </div>
          <p className="text-slate-400 mt-0.5">Direct M-Pesa ↔ Celo cUSD via KotaniPay settles straight to your 0x self-custody wallet or Chama treasury.</p>
        </div>
        <div className="flex gap-1">
          {(['fund', 'cashout'] as const).map((d) => (
            <button
              key={d}
              onClick={() => setDirection(d)}
              className={`px-3 py-1 rounded font-semibold uppercase ${
                direction === d ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-300'
              }`}
            >
              {d === 'fund' ? 'Fund (KES → Crypto)' : 'Cash Out (Crypto → KES)'}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
        <input
          value={phoneNumber}
          onChange={(e) => setPhoneNumber(e.target.value)}
          placeholder="+2547..."
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5"
        />
        <input
          value={walletAddress}
          onChange={(e) => setWalletAddress(e.target.value)}
          placeholder="0x Wallet Address"
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 md:col-span-2"
        />
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder={direction === 'fund' ? 'KES Amount' : 'Token Amount'}
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5"
        />
        <div className="flex gap-1">
          <select
            value={token}
            onChange={(e) => setToken(e.target.value as any)}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 flex-1"
          >
            <option value="cUSD">cUSD</option>
            <option value="USDC">USDC</option>
            <option value="USDT">USDT</option>
          </select>
          <select
            value={chain}
            onChange={(e) => setChain(e.target.value as any)}
            className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 flex-1"
          >
            <option value="celo">Celo</option>
            <option value="base">Base</option>
            <option value="polygon">Polygon</option>
            <option value="arbitrum">Arbitrum</option>
            <option value="ethereum">Ethereum</option>
          </select>
        </div>
      </div>

      <button
        onClick={handleQuote}
        disabled={loading || !walletAddress}
        className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 font-semibold disabled:opacity-50"
      >
        {loading ? 'Quoting...' : direction === 'fund' ? 'Get KES Fund Quote' : 'Get KES Cashout Quote'}
      </button>

      {error && <p className="text-rose-400">{error}</p>}
      {quoteRes && (
        <div className="bg-slate-900 border border-slate-700 rounded p-3 space-y-1">
          <div className="text-emerald-300 font-semibold">
            Mode: {quoteRes.mode} {quoteRes.estimatedOutput ? `• Est. Output: ${quoteRes.estimatedOutput} ${quoteRes.targetToken}` : ''}
            {quoteRes.estimatedKes ? `• Est. Payout: KES ${quoteRes.estimatedKes}` : ''}
          </div>
          {quoteRes.quote?.referenceId && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                onClick={() => yukiApi.initiateKesRamp(quoteRes.quote.referenceId)}
                className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold"
              >
                Initiate M-Pesa ({quoteRes.quote.referenceId.slice(0, 8)})
              </button>
              <a
                href="/wallet"
                className="px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-semibold"
              >
                Verify in Self-Custody Wallet
              </a>
              <a
                href="/daos"
                className="px-3 py-1.5 rounded border border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 font-semibold"
              >
                Send to Chama Treasury
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const NonCustodialMoveCard = () => {
  const [recipient, setRecipient] = useState('');
  const [token, setToken] = useState('CELO');
  const [amount, setAmount] = useState('1');
  const [chainId, setChainId] = useState(42220);
  const [prepared, setPrepared] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const handlePrepare = async () => {
    setError(null);
    setPrepared(null);
    try {
      const res: any = await yukiApi.prepareMoveAssets({
        walletId: recipient,
        recipient,
        token,
        amount,
        chainId,
      });
      setPrepared(res?.data || res);
    } catch (err: any) {
      setError(err?.message || 'Failed to prepare transfer');
    }
  };

  return (
    <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-3">
      <h3 className="text-sm font-semibold text-white">Non-Custodial Token Transfer (Prepare → Wallet Sign)</h3>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
        <input
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="Recipient 0x..."
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs md:col-span-2"
        />
        <input
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="CELO or 0xToken"
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs"
        />
        <input
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="Amount"
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs"
        />
      </div>
      <div className="flex items-center gap-2">
        <select
          value={chainId}
          onChange={(e) => setChainId(Number(e.target.value))}
          className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-xs"
        >
          <option value={42220}>Celo (42220)</option>
          <option value={1}>Ethereum (1)</option>
          <option value={137}>Polygon (137)</option>
          <option value={42161}>Arbitrum (42161)</option>
        </select>
        <button onClick={handlePrepare} className="px-4 py-1.5 rounded bg-blue-600 hover:bg-blue-500 text-xs font-semibold">
          Prepare Unsigned Tx
        </button>
      </div>
      {error && <p className="text-xs text-rose-400">{error}</p>}
      {prepared?.unsignedTx && (
        <pre className="bg-slate-950 border border-slate-800 rounded p-2 text-[11px] text-emerald-300 overflow-x-auto">
          {JSON.stringify(prepared.unsignedTx, null, 2)}
        </pre>
      )}
    </div>
  );
};

const SpatialArbitragePanel = () => {
  const [exchanges, setExchanges] = useState<any[]>([]);
  const [symbol, setSymbol] = useState('CELO/USDC');
  const [amount, setAmount] = useState('10');
  const [buyCredentialId, setBuyCredentialId] = useState('');
  const [sellCredentialId, setSellCredentialId] = useState('');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    yukiApi.getConnectedExchanges().then((res: any) => {
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      setExchanges(list);
      if (list[0]) setBuyCredentialId(list[0].id);
      if (list[1]) setSellCredentialId(list[1].id);
    }).catch(() => {});
  }, []);

  const handleExecute = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res: any = await yukiApi.executeCexArbitrage({
        symbol,
        amount: Number(amount),
        buyCredentialId,
        sellCredentialId,
      });
      setResult(res?.data || res);
    } catch (err: any) {
      setError(err?.message || 'Arbitrage execution failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-4">
      <div className="flex items-center gap-2">
        <ArrowRightLeft className="h-4 w-4 text-blue-400" />
        <h3 className="text-sm font-semibold">CEX-CEX Spatial Arbitrage Executor</h3>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-3 text-xs">
        <input value={symbol} onChange={(e) => setSymbol(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-3 py-2" placeholder="CELO/USDC" />
        <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-3 py-2" placeholder="Amount" />
        <select value={buyCredentialId} onChange={(e) => setBuyCredentialId(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-3 py-2">
          <option value="">Buy Account...</option>
          {exchanges.map((ex) => (
            <option key={ex.id} value={ex.id}>Buy: {ex.name || ex.exchange}</option>
          ))}
        </select>
        <select value={sellCredentialId} onChange={(e) => setSellCredentialId(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-3 py-2">
          <option value="">Sell Account...</option>
          {exchanges.map((ex) => (
            <option key={ex.id} value={ex.id}>Sell: {ex.name || ex.exchange}</option>
          ))}
        </select>
      </div>
      <button
        onClick={handleExecute}
        disabled={loading || !buyCredentialId || !sellCredentialId}
        className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold disabled:opacity-50"
      >
        {loading ? 'Executing Dual Legs...' : 'Execute Spatial Arbitrage'}
      </button>
      {error && <p className="text-xs text-rose-400">{error}</p>}
      {result && (
        <div className={`p-3 rounded text-xs border ${result.status === 'partial_unhedged' ? 'bg-amber-950/60 border-amber-500 text-amber-200' : 'bg-emerald-950/60 border-emerald-500 text-emerald-200'}`}>
          Status: <strong>{result.status}</strong> • Net Spread: {result.estimatedNetProfitPct}% {result.warning ? `• ${result.warning}` : ''}
        </div>
      )}
    </div>
  );
};

const SymbolUniversePanel = ({
  onTradeToken,
  onInspectAsset,
}: {
  onTradeToken: (symbol: string) => void;
  onInspectAsset: (symbol: string) => void;
}) => {
  const [symbols, setSymbols] = useState<any[]>([]);
  const [query, setQuery] = useState('');
  const [selectedMeta, setSelectedMeta] = useState<any>(null);

  useEffect(() => {
    yukiApi.getSymbolUniverseAll().then((res: any) => {
      const list = Array.isArray(res?.symbols) ? res.symbols : Array.isArray(res?.data) ? res.data : [];
      setSymbols(list.slice(0, 60));
    }).catch(() => {});
  }, []);

  const filtered = symbols.filter((s: any) => {
    const sym = String(s?.symbol || s || '').toLowerCase();
    return sym.includes(query.toLowerCase());
  });

  const inspectSymbol = async (sym: string) => {
    try {
      const res: any = await yukiApi.getSymbolMetadata(sym);
      setSelectedMeta(res?.metadata || res);
    } catch {
      setSelectedMeta(null);
    }
  };

  return (
    <div className="bg-slate-800 rounded-xl border border-slate-700 p-5 space-y-4">
      <div className="flex justify-between items-center gap-3">
        <h3 className="text-sm font-semibold">Symbol Universe Registry</h3>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search symbol..."
          className="bg-slate-900 border border-slate-700 rounded px-3 py-1.5 text-xs"
        />
      </div>
      <div className="flex flex-wrap gap-2 max-h-48 overflow-y-auto">
        {filtered.map((item: any, idx: number) => {
          const sym = String(item?.symbol || item);
          return (
            <button
              key={`${sym}-${idx}`}
              onClick={() => {
                void inspectSymbol(sym);
                onInspectAsset(sym);
              }}
              className="px-2.5 py-1 rounded bg-slate-900 hover:bg-slate-700 border border-slate-700 text-xs font-medium"
            >
              {sym}
            </button>
          );
        })}
      </div>
      {selectedMeta && (
        <div className="bg-slate-900 border border-slate-700 rounded-lg p-3 text-xs space-y-2">
          <div className="flex justify-between items-center">
            <strong className="text-white">{selectedMeta.symbol || selectedMeta.name}</strong>
            <button
              onClick={() => onTradeToken(String(selectedMeta.symbol || 'ETH'))}
              className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white"
            >
              Trade
            </button>
          </div>
          <pre className="text-[11px] text-slate-300 overflow-x-auto">{JSON.stringify(selectedMeta, null, 2)}</pre>
        </div>
      )}
    </div>
  );
};

const TelegramLinkCard = () => {
  const [linked, setLinked] = useState(false);
  const [chatId, setChatId] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState<{ code: string; botCommand: string; expiresAt: string } | null>(null);
  const [loading, setLoading] = useState(false);

  const loadStatus = async () => {
    try {
      const res: any = await yukiApi.getTelegramStatus();
      const data = res?.data ?? res;
      setLinked(Boolean(data?.linked));
      setChatId(data?.chatId || null);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const handleGenerate = async () => {
    setLoading(true);
    try {
      const res: any = await yukiApi.createTelegramLinkCode();
      setLinkCode(res?.data ?? res);
    } finally {
      setLoading(false);
    }
  };

  const handleUnlink = async () => {
    setLoading(true);
    try {
      await yukiApi.unlinkTelegram();
      setLinked(false);
      setChatId(null);
      setLinkCode(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-700 rounded-xl p-5 space-y-3 text-xs">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <h3 className="text-sm font-bold text-white">Telegram Position Management & Alerts</h3>
          <p className="text-slate-400">
            Secure one-time link for <code>/portfolio</code>, <code>/positions</code>, <code>/bots</code>, <code>/close</code>, and <code>/kill</code>.
          </p>
        </div>
        <span className={`px-2.5 py-1 rounded font-semibold ${linked ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-300'}`}>
          {linked ? `Linked (${chatId})` : 'Not Linked'}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <button
          onClick={handleGenerate}
          disabled={loading}
          className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 font-semibold text-white"
        >
          {linked ? 'Re-link Telegram' : 'Generate One-Time Link Code'}
        </button>
        {linked && (
          <button
            onClick={handleUnlink}
            disabled={loading}
            className="px-3 py-1.5 rounded bg-rose-600/20 border border-rose-500/40 text-rose-300 hover:bg-rose-600/30 font-semibold"
          >
            Unlink
          </button>
        )}
      </div>

      {linkCode && (
        <div className="bg-slate-950 border border-blue-500/40 rounded-lg p-3 space-y-1">
          <div className="text-slate-300">Send this command to your MtaaDAO Telegram bot (expires in 10 minutes):</div>
          <code className="block text-sm font-bold text-emerald-300">{linkCode.botCommand}</code>
        </div>
      )}
    </div>
  );
};

const AlertsSection = ({ compact = false }: { compact?: boolean }) => {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [symbol, setSymbol] = useState('CELO/USDC');
  const [message, setMessage] = useState('');

  const loadAlerts = async () => {
    try {
      const res: any = await yukiApi.getAlerts();
      const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
      setAlerts(list);
    } catch {
      setAlerts([]);
    }
  };

  useEffect(() => {
    void loadAlerts();
  }, []);

  const handleCreate = async () => {
    if (!symbol.trim()) return;
    await yukiApi.createAlert({ symbol, type: 'price_alert', message: message || `Alert on ${symbol}` });
    setMessage('');
    await loadAlerts();
  };

  const handleDelete = async (id: string) => {
    await yukiApi.deleteAlert(id);
    await loadAlerts();
  };

  return (
    <div className="bg-slate-800/80 rounded-xl border border-slate-700 p-4 space-y-3">
      <h3 className="text-sm font-semibold">YUKI Alerts ({alerts.length})</h3>
      {!compact && (
        <div className="flex gap-2 text-xs">
          <input value={symbol} onChange={(e) => setSymbol(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 w-28" placeholder="CELO/USDC" />
          <input value={message} onChange={(e) => setMessage(e.target.value)} className="bg-slate-900 border border-slate-700 rounded px-2 py-1.5 flex-1" placeholder="Alert note..." />
          <button onClick={handleCreate} className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 flex items-center gap-1 font-semibold">
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>
      )}
      <div className="space-y-2 max-h-52 overflow-y-auto">
        {alerts.length === 0 ? (
          <p className="text-xs text-slate-400">No active user alerts.</p>
        ) : (
          alerts.slice(0, compact ? 4 : 20).map((a: any) => (
            <div key={a.id} className="p-2.5 bg-slate-900 rounded-lg border border-slate-700 flex justify-between items-center text-xs">
              <div>
                <span className="font-semibold text-amber-300">{a.symbol}</span>
                <span className="text-slate-300 ml-2">{a.message}</span>
              </div>
              <button onClick={() => handleDelete(a.id)} className="text-slate-400 hover:text-rose-400">
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
