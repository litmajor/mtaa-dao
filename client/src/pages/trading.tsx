/**
 * UNIFIED TRADING HUB PAGE (/trading)
 * 
 * Scalable trading interface supporting:
 * - 6-100+ exchanges
 * - Multiple view modes
 * - Smart filtering & sorting
 * - Real-time market data
 * 
 * Features:
 * - Smart Ranking (Top exchanges by criteria)
 * - Price Heatmap (Color-coded comparison)
 * - Advanced Comparison (Select & compare)
 * - Sparkline Grid (Compact overview)
 * - Market Insights (Auto-calculated analytics)
 */

import React, { useState, useEffect, useMemo } from 'react';
import { Filter, AlertCircle } from 'lucide-react';
import { Helmet } from 'react-helmet-async';
import { authClient } from '@/utils/authClient';

import Shell from '../components/ui/shell';

// Custom hooks
import { useTradingFilters } from '@/hooks/useTradingFilters';
import { useUrlState, deserializePageState, type ViewMode } from '@/hooks/useUrlState';

// Components
import { AlertBanner, detectMarketSignals, type MarketSignal } from '@/components/trading/MarketSignals';
import { PresetsManager } from '@/components/trading/PresetsManager';

const DATA_VIEWS = ['ranking', 'heatmap', 'comparison', 'sparklines', 'insights'] as const;
type ViewModeLocal = (typeof DATA_VIEWS)[number];

function isDataView(value: unknown): value is ViewModeLocal {
  return typeof value === 'string' && (DATA_VIEWS as readonly string[]).includes(value);
}

export interface ExchangeData {
  name: string;
  symbol: string;
  price: number;
  volume24h: number;
  liquidity?: number;
  spread: number;
  fees?: { maker: number; taker: number };
  uptime?: number; // percentage
  region: string;
  rating?: number; // 1-5 stars
}

// FilterState is now in useTradingFilters hook

const AVAILABLE_REGIONS = [
  'North America',
  'Europe',
  'Asia-Pacific',
  'Middle East',
  'Africa',
  'South America',
  'Global',
];

export default function TradingPage() {
  // Initialize state from URL or defaults
  const urlState = useMemo(() => deserializePageState(window.location.search), []);
  
  // State
  const [viewMode, setViewMode] = useState<ViewModeLocal>(isDataView(urlState.viewMode) ? urlState.viewMode : 'ranking');
  const [tokenPair, setTokenPair] = useState(urlState.tokenPair || 'ETH/USDT');
  const { filters, updateFilters, setDensityMode, presets, savePreset, loadPreset, deletePreset } = useTradingFilters(
    urlState.densityMode
  );
  const [showFilters, setShowFilters] = useState(false);
  const [exchanges, setExchanges] = useState<ExchangeData[]>([]);
  const [loading, setLoading] = useState(true);
  const [marketDataError, setMarketDataError] = useState<string | null>(null);
  const [dismissedSignals, setDismissedSignals] = useState<number[]>([]);
  const [timeframe, setTimeframe] = useState('1h');

  // Sync state to URL
  useUrlState(
    { viewMode: viewMode as ViewMode, densityMode: filters.densityMode, tokenPair },
    (newState) => {
      if (isDataView(newState.viewMode)) setViewMode(newState.viewMode);
      if (newState.densityMode) setDensityMode(newState.densityMode);
      if (newState.tokenPair) setTokenPair(newState.tokenPair);
    }
  );

  // Read live ticker data from the authenticated CCXT-backed API.
  useEffect(() => {
    let active = true;
    let firstRequest = true;
    let inFlight = false;

    const fetchExchanges = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await authClient.get<{
          prices: Record<string, {
            symbol: string;
            exchange: string;
            bid: number;
            ask: number;
            last: number;
            volume: number;
          } | null>;
        }>(`/api/exchanges/prices?symbol=${encodeURIComponent(tokenPair)}`);

        if (!active) return;
        const regions: Record<string, string> = {
          binance: 'Asia-Pacific',
          bybit: 'Asia-Pacific',
          okx: 'Asia-Pacific',
          kucoin: 'Asia-Pacific',
          coinbase: 'North America',
          kraken: 'Europe',
        };
        const labels: Record<string, string> = {
          binance: 'Binance',
          bybit: 'Bybit',
          okx: 'OKX',
          kucoin: 'KuCoin',
          coinbase: 'Coinbase',
          kraken: 'Kraken',
          gateio: 'Gate.io',
        };
        const transformedData = Object.values(response.prices)
          .filter((ticker): ticker is NonNullable<typeof ticker> => !!ticker && ticker.last > 0)
          .map((ticker): ExchangeData => {
            const bid = Number(ticker.bid) || 0;
            const ask = Number(ticker.ask) || 0;
            const exchangeId = ticker.exchange.toLowerCase();
            return {
              name: labels[exchangeId] || ticker.exchange,
              symbol: ticker.symbol || tokenPair,
              price: ticker.last,
              volume24h: ticker.volume || 0,
              spread: bid > 0 && ask > 0 ? ((ask - bid) / bid) * 100 : 0,
              region: regions[exchangeId] || 'Global',
            };
          });
        setExchanges(transformedData);
        setMarketDataError(transformedData.length === 0 ? `No live prices are available for ${tokenPair}.` : null);
      } catch (error) {
        if (!active) return;
        const message = error instanceof Error ? error.message : 'Unable to load live exchange prices.';
        setMarketDataError(message);
        setExchanges([]);
      } finally {
        inFlight = false;
        if (active && firstRequest) {
          setLoading(false);
          firstRequest = false;
        }
      }
    };

    setLoading(true);
    setExchanges([]);
    setMarketDataError(null);
    void fetchExchanges();
    const interval = setInterval(() => void fetchExchanges(), 15_000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [tokenPair]);

  // Filter and sort exchanges
  const filteredExchanges = useMemo(() => {
    let result = [...exchanges];

    if (result.length > 0) {
      const average = result.reduce((sum, exchange) => sum + exchange.price, 0) / result.length;
      const priceDelta = average * (filters.priceRange / 100);
      result = result.filter((exchange) => Math.abs(exchange.price - average) <= priceDelta);
    }

    if (filters.regions.length > 0) {
      result = result.filter((exchange) => filters.regions.includes(exchange.region));
    }

    // Search filter
    if (filters.searchQuery) {
      result = result.filter((e) =>
        e.name.toLowerCase().includes(filters.searchQuery.toLowerCase())
      );
    }

    // Quality filter
    if (result.some((exchange) => exchange.rating !== undefined)) {
      if (filters.quality === 'premium') {
        result = result.filter((e) => e.rating === 5 && e.volume24h > 1000000000);
      } else if (filters.quality === 'established') {
        result = result.filter((e) => (e.rating ?? 0) >= 4);
      } else if (filters.quality === 'growing') {
        result = result.filter((e) => (e.rating ?? 0) >= 3);
      }
    }

    // Sort
    switch (filters.sortBy) {
      case 'price':
        result.sort((a, b) => a.price - b.price);
        break;
      case 'volume':
        result.sort((a, b) => b.volume24h - a.volume24h);
        break;
      case 'liquidity':
        result.sort((a, b) => (b.liquidity ?? 0) - (a.liquidity ?? 0));
        break;
      case 'fees':
        result.sort((a, b) => (a.fees?.maker ?? Number.POSITIVE_INFINITY) - (b.fees?.maker ?? Number.POSITIVE_INFINITY));
        break;
      case 'spread':
        result.sort((a, b) => Math.abs(a.spread) - Math.abs(b.spread));
        break;
      case 'uptime':
        result.sort((a, b) => (b.uptime ?? 0) - (a.uptime ?? 0));
        break;
    }

    return result;
  }, [exchanges, filters]);

  // Memoized stats calculation (safely handles empty array)
  const stats = useMemo(() => {
    if (!filteredExchanges.length) {
      return {
        bestPrice: 0,
        bestExchange: '',
        worstPrice: 0,
        worstExchange: '',
        avgPrice: 0,
        spread: 0,
      };
    }

    const best = filteredExchanges.reduce((current, exchange) => exchange.price < current.price ? exchange : current);
    const worst = filteredExchanges.reduce((current, exchange) => exchange.price > current.price ? exchange : current);
    const avg = filteredExchanges.reduce((sum, exchange) => sum + exchange.price, 0) / filteredExchanges.length;
    const spreadPercent = best.price > 0 ? ((worst.price - best.price) / best.price) * 100 : 0;

    return {
      bestPrice: best.price,
      bestExchange: best.name,
      worstPrice: worst.price,
      worstExchange: worst.name,
      avgPrice: avg,
      spread: spreadPercent,
    };
  }, [filteredExchanges]);

  // Market signals detection (typed)
  const marketSignals: MarketSignal[] = useMemo(() => {
    return detectMarketSignals(
      filteredExchanges.map((e) => ({
        name: e.name,
        price: e.price,
        uptime: e.uptime,
        volume24h: e.volume24h,
      })),
      stats.avgPrice
    ).filter((_, idx) => !dismissedSignals.includes(idx));
  }, [filteredExchanges, stats.avgPrice, dismissedSignals]);

  const activeSurface = SurfaceRegistry[viewMode];
  const ActiveSurface = activeSurface.component;

  return (
    <Shell brand={<h1 className="text-2xl font-bold text-foreground">Trading Hub</h1>}>
      <Helmet>
        <title>Trading Hub | MTAA DAO</title>
        <meta name="description" content="Unified trading hub with 100+ exchanges" />
      </Helmet>

      <div data-environment="yuki" className="min-h-screen bg-background text-foreground">
        {/* Header */}
        <div className="border-b border-border bg-background/80 backdrop-blur-sm lg:sticky lg:top-16 z-30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground mb-3">
              <p>Live CEX prices · refreshed every 15 seconds</p>
              <span className="inline-flex items-center gap-2" role="status">
                <span className={`h-2 w-2 rounded-full ${marketDataError ? 'bg-warning' : loading ? 'bg-warning animate-pulse' : 'bg-success'}`} />
                {marketDataError ? 'Live data unavailable' : loading ? 'Loading live prices' : 'Market feed active'}
              </span>
            </div>

            {/* Pair, timeframe, and density controls share one toolbar. */}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={tokenPair}
                onChange={(e) => setTokenPair(e.target.value)}
                placeholder="ETH/USDT"
                aria-label="Trading pair"
                className="h-9 w-40 rounded-md border border-input bg-card px-3 text-sm text-foreground"
              />
              <div className="flex flex-wrap gap-1" aria-label="Chart timeframe">
                {['1m', '5m', '15m', '1h', '4h', '1d'].map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    aria-pressed={timeframe === tf}
                    onClick={() => setTimeframe(tf)}
                    className={`rounded-md px-2.5 py-1.5 text-xs transition-colors ${
                      timeframe === tf
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
              <span className="ml-1 text-xs font-semibold text-muted-foreground">Density</span>
              {[
                { id: 'focus' as const, label: '⚡ Focus', desc: 'Minimal execution UI' },
                { id: 'analyst' as const, label: '📊 Analyst', desc: 'Deep metrics' },
                { id: 'network' as const, label: '🌐 Network', desc: 'Full-width venue view' },
                { id: 'treasuryMode' as const, label: '💰 Treasury', desc: 'Expanded financial summary' },
              ].map((mode) => (
                <button
                  key={mode.id}
                  onClick={() => setDensityMode(mode.id)}
                  className={`px-3 py-2 rounded text-xs transition-all ${
                    filters.densityMode === mode.id
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'bg-muted text-muted-foreground hover:text-foreground'
                  }`}
                  title={mode.desc}
                  aria-pressed={filters.densityMode === mode.id}
                >
                  {mode.label}
                </button>
              ))}
            </div>

            <div className="mt-3 flex gap-1 overflow-x-auto border-t border-border pt-2" role="tablist" aria-label="Market data views">
              {[
                { id: 'ranking' as const, label: 'Smart Ranking' },
                { id: 'heatmap' as const, label: 'Heatmap' },
                { id: 'comparison' as const, label: 'Comparison' },
                { id: 'sparklines' as const, label: 'Sparklines' },
                { id: 'insights' as const, label: 'Insights' },
              ].map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === mode.id}
                  onClick={() => setViewMode(mode.id)}
                  className={`px-3 py-2 rounded-t-md border-b-2 transition-colors whitespace-nowrap text-sm font-semibold ${
                    viewMode === mode.id
                      ? 'border-primary text-primary'
                      : 'border-transparent text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {mode.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Filters & Content */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <div className={`grid grid-cols-1 gap-6 ${filters.densityMode === 'network' ? 'lg:grid-cols-1' : 'lg:grid-cols-4'}`}>
            {/* Filter Panel */}
            <div className={`${filters.densityMode === 'network' ? 'hidden' : 'lg:col-span-1'}`}>
              <div className="bg-card text-card-foreground rounded-lg p-6 border border-border sticky top-32">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="font-semibold flex items-center gap-2">
                    <Filter className="h-4 w-4" />
                    Filters
                  </h3>
                  <button
                    onClick={() => setShowFilters(!showFilters)}
                    className="lg:hidden text-primary text-sm"
                  >
                    {showFilters ? 'Hide' : 'Show'}
                  </button>
                </div>

                <div className={`space-y-4 ${showFilters ? 'block' : 'hidden lg:block'}`}>
                  {/* Search */}
                  <div>
                    <label className="text-xs text-muted-foreground block mb-2">Search</label>
                    <input
                      type="text"
                      placeholder="Binance, Coinbase..."
                      value={filters.searchQuery}
                      onChange={(e) => updateFilters({ searchQuery: e.target.value })}
                      className="w-full px-3 py-2 rounded-md bg-muted border border-input text-sm text-foreground"
                    />
                  </div>

                  {/* Quality Filter */}
                  <div>
                    <label htmlFor="quality-filter" className="text-xs text-muted-foreground block mb-2">Exchange Quality</label>
                    <select
                      id="quality-filter"
                      value={filters.quality}
                      onChange={(e) => updateFilters({ quality: e.target.value as any })}
                      className="w-full px-3 py-2 rounded-md bg-muted border border-input text-sm text-foreground disabled:opacity-60"
                      aria-label="Filter by exchange quality"
                      title="Select exchange quality level"
                      disabled={!exchanges.some((exchange) => exchange.rating !== undefined)}
                    >
                      <option value="all">All Exchanges</option>
                      <option value="premium">⭐⭐⭐⭐⭐ Premium</option>
                      <option value="established">⭐⭐⭐⭐ Established</option>
                      <option value="growing">⭐⭐⭐ Growing</option>
                    </select>
                    {!exchanges.some((exchange) => exchange.rating !== undefined) && (
                      <p className="mt-1 text-xs text-muted-foreground">Ratings are not provided by the live ticker feed.</p>
                    )}
                  </div>

                  {/* Sort By */}
                  <div>
                    <label htmlFor="sort-by-filter" className="text-xs text-muted-foreground block mb-2">Sort By</label>
                    <select
                      id="sort-by-filter"
                      value={filters.sortBy}
                      onChange={(e) => updateFilters({ sortBy: e.target.value as any })}
                      className="w-full px-3 py-2 rounded-md bg-muted border border-input text-sm text-foreground"
                      aria-label="Sort by criteria"
                      title="Select sort criteria"
                    >
                      <option value="price">Price (Best First)</option>
                      <option value="volume">Volume (Highest)</option>
                      <option value="liquidity" disabled={!exchanges.some((exchange) => exchange.liquidity !== undefined)}>Liquidity (Deepest)</option>
                      <option value="fees" disabled={!exchanges.some((exchange) => exchange.fees !== undefined)}>Fees (Lowest)</option>
                      <option value="spread">Spread (Tightest)</option>
                      <option value="uptime" disabled={!exchanges.some((exchange) => exchange.uptime !== undefined)}>Uptime (Best)</option>
                    </select>
                  </div>

                  {/* Region Filter */}
                  <div>
                    <label className="text-xs text-muted-foreground block mb-2">Region</label>
                    <div className="space-y-2">
                      {AVAILABLE_REGIONS.map((region) => (
                        <label key={region} className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={filters.regions.includes(region)}
                            onChange={(e) => {
                              if (e.target.checked) {
                                updateFilters({ regions: [...filters.regions, region] });
                              } else {
                                updateFilters({ regions: filters.regions.filter((r) => r !== region) });
                              }
                            }}
                            className="rounded"
                          />
                          <span className="text-sm text-foreground">{region}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {/* Price Range */}
                  <div>
                    <label className="text-xs text-muted-foreground block mb-2">Price Range</label>
                    <div className="flex gap-2">
                      {[5, 10, 15, 20].map((pct) => (
                        <button
                          key={pct}
                          onClick={() => updateFilters({ priceRange: pct })}
                          className={`flex-1 px-2 py-1 rounded text-xs transition-colors ${
                            filters.priceRange === pct
                              ? 'bg-primary text-primary-foreground'
                              : 'bg-muted text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          ±{pct}%
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Presets Manager */}
                  <div className="border-t border-border pt-4 mt-4">
                    <PresetsManager
                      presets={presets}
                      onLoadPreset={loadPreset}
                      onSavePreset={savePreset}
                      onDeletePreset={deletePreset}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Main Content */}
            <div className={filters.densityMode === 'network' ? 'lg:col-span-1' : 'lg:col-span-3'}>
              {marketDataError && (
                <div className="mb-4 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-foreground" role="alert">
                  {marketDataError}
                </div>
              )}

              {/* Market Signals */}
              {filters.densityMode !== 'focus' && (
                <AlertBanner
                  signals={marketSignals}
                  onDismiss={(idx) => setDismissedSignals([...dismissedSignals, idx])}
                />
              )}

              {/* Loading indicator */}
              {loading && (
                <div className="mb-4 text-sm text-muted-foreground">Loading exchange data…</div>
              )}

              {/* Stats - Hide in focus mode */}
              {filters.densityMode !== 'focus' && (
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6">
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Best Price</p>
                  <p className="text-2xl font-bold text-success mt-2 tabular-nums">{stats.bestPrice ? `$${stats.bestPrice.toFixed(2)}` : '—'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{stats.bestExchange || 'No venue data'}</p>
                </div>
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Average Price</p>
                  <p className="text-2xl font-bold text-info mt-2 tabular-nums">{stats.avgPrice ? `$${stats.avgPrice.toFixed(2)}` : '—'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{filteredExchanges.length} live venue{filteredExchanges.length === 1 ? '' : 's'}</p>
                </div>
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Worst Price</p>
                  <p className="text-2xl font-bold text-warning mt-2 tabular-nums">{stats.worstPrice ? `$${stats.worstPrice.toFixed(2)}` : '—'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{stats.worstExchange || 'No venue data'}</p>
                </div>
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Spread</p>
                  <p className="text-2xl font-bold text-warning mt-2 tabular-nums">
                    {stats.spread.toFixed(2)}%
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">Gross arb window, before fees/slippage</p>
                </div>
              </div>
              )}

              <div className={`rounded-lg border border-border bg-card text-card-foreground ${
                filters.densityMode === 'focus' ? 'p-3' : filters.densityMode === 'treasuryMode' ? 'p-6' : 'p-4'
              }`}>
                <div className="mb-3 text-sm font-semibold text-muted-foreground">{activeSurface.title}</div>
                {filteredExchanges.length === 0 && !loading ? (
                  <p className="py-8 text-center text-sm text-muted-foreground">
                    {marketDataError ? 'Market data could not be loaded.' : 'No venues match the current filters.'}
                  </p>
                ) : (
                  <ActiveSurface
                    exchanges={filteredExchanges}
                    bestPrice={stats.bestPrice}
                    avgPrice={stats.avgPrice}
                  />
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}

// View Components

// FIXED: Proper typing for view component props
interface ViewComponentProps {
  exchanges: ExchangeData[];
  bestPrice?: number;
  avgPrice?: number;
}

function SmartRankingView({ exchanges, bestPrice }: ViewComponentProps) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-muted text-muted-foreground">
          <tr>
            <th className="px-6 py-4 text-left font-semibold">Rank</th>
            <th className="px-6 py-4 text-left font-semibold">Exchange</th>
            <th className="px-6 py-4 text-right font-semibold">Price</th>
            <th className="px-6 py-4 text-right font-semibold">Spread</th>
            <th className="px-6 py-4 text-right font-semibold">Volume 24h</th>
            <th className="px-6 py-4 text-right font-semibold">Liquidity</th>
            <th className="px-6 py-4 text-center font-semibold">Rating</th>
          </tr>
        </thead>
        <tbody>
          {exchanges.map((ex: ExchangeData, idx: number) => (
            <tr key={ex.name} className="border-t border-border hover:bg-muted/50 transition-colors">
              <td className="px-4 py-3 font-bold text-primary tabular-nums">{idx + 1}</td>
              <td className="px-4 py-3 font-semibold">
                <div>{ex.name}</div>
                <div className="mt-0.5 text-xs font-normal text-muted-foreground">{ex.region}</div>
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                <span className={ex.price === bestPrice ? 'text-success font-bold' : 'text-foreground'}>
                  ${ex.price.toFixed(2)}
                </span>
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                <span className={ex.spread <= 0 ? 'text-success' : 'text-warning'}>
                  {ex.spread >= 0 ? '+' : ''}{ex.spread.toFixed(2)}%
                </span>
              </td>
              <td className="px-4 py-3 text-right text-muted-foreground tabular-nums">${(ex.volume24h / 1000000000).toFixed(1)}B</td>
              <td className="px-4 py-3 text-right text-muted-foreground tabular-nums">{ex.liquidity === undefined ? '—' : `$${(ex.liquidity / 1000000).toFixed(1)}M`}</td>
              <td className="px-4 py-3 text-center">{ex.rating === undefined ? '—' : '⭐'.repeat(ex.rating)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HeatmapView({ exchanges, bestPrice = 0 }: ViewComponentProps) {
  return (
    <div className="space-y-2">
      {exchanges.map((ex: ExchangeData) => {
        const pricePercent = (ex.price - bestPrice) / (bestPrice || 1) * 100;
        const colorIntensity = Math.min(Math.abs(pricePercent) / 2, 100);
        const isGreen = pricePercent === 0;
        const color = isGreen ? 'bg-success' : pricePercent < 0 ? 'bg-success' : 'bg-warning';

        return (
            <div key={ex.name} className="flex items-center gap-4">
            <div className="w-32 min-w-32">
              <div className="font-semibold">{ex.name}</div>
              <div className="text-xs text-muted-foreground">{ex.region}</div>
            </div>
            <div className={`flex-1 h-10 rounded transition-colors ${color}`} style={{opacity: 0.3 + (colorIntensity / 200)}} role="img" aria-label={`Price change visualization: ${pricePercent.toFixed(2)}%`} />
            <div className="w-28 text-right tabular-nums">
              <span className="font-semibold">${ex.price.toFixed(2)}</span>
              <span className={`text-sm ml-2 ${isGreen ? 'text-success' : pricePercent < 0 ? 'text-success' : 'text-warning'}`}>
                {isGreen ? 'Best' : pricePercent < 0 ? pricePercent.toFixed(2) : '+' + pricePercent.toFixed(2)}%
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ComparisonView({ exchanges }: ViewComponentProps) {
  return (
    <div>
      <p className="text-muted-foreground text-sm mb-4">Select exchanges to compare side-by-side</p>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        {exchanges.slice(0, 6).map((ex: ExchangeData) => (
          <div key={ex.name} className="bg-muted rounded-lg p-4 cursor-pointer hover:bg-muted/70 transition-colors">
            <input type="checkbox" className="float-right" aria-label={`Select ${ex.name} for comparison`} title={`Compare ${ex.name}`} />
            <p className="font-semibold">{ex.name}</p>
            <p className="text-2xl font-bold text-primary mt-2 tabular-nums">${ex.price.toFixed(2)}</p>
            <p className="text-xs text-muted-foreground mt-2">{ex.region} · Vol: ${(ex.volume24h / 1000000000).toFixed(1)}B</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function SparklinesView({ exchanges }: ViewComponentProps) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      {exchanges.map((ex: ExchangeData) => (
        <div key={ex.name} className="bg-muted/50 rounded-lg p-4 border border-border">
          <p className="font-semibold text-sm">{ex.name}</p>
          <p className="text-xl font-bold text-primary mt-2 tabular-nums">${ex.price.toFixed(2)}</p>
          <p className="text-xs text-muted-foreground mt-2">{ex.region} · 24h vol ${(ex.volume24h / 1000000000).toFixed(1)}B</p>
          <p className="text-xs text-muted-foreground mt-2">Historical sparkline unavailable from ticker feed</p>
        </div>
      ))}
    </div>
  );
}

function InsightsView({ exchanges, avgPrice = 0 }: ViewComponentProps) {
  const prices = exchanges.map((exchange) => exchange.price);
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  const totalVolume = exchanges.reduce((sum, exchange) => sum + exchange.volume24h, 0);
  const regions = new Set(exchanges.map((exchange) => exchange.region)).size;

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-border bg-muted/30 p-6">
        <h3 className="font-bold mb-4 flex items-center gap-2">
          <AlertCircle className="h-5 w-5 text-info" />
          Market Intelligence
        </h3>
        <div className="space-y-3 text-sm">
          <p><span className="text-muted-foreground">Live venues:</span> <span className="font-semibold">{exchanges.length}</span></p>
          <p><span className="text-muted-foreground">Gross price range:</span> <span className="font-semibold tabular-nums">{prices.length ? `$${minPrice.toFixed(2)} – $${maxPrice.toFixed(2)}` : '—'}</span></p>
          <p><span className="text-muted-foreground">Reported 24h quote volume:</span> <span className="font-semibold tabular-nums">${(totalVolume / 1000000000).toFixed(2)}B</span></p>
          <p><span className="text-muted-foreground">Regions represented:</span> <span className="font-semibold">{regions}</span></p>
          <p><span className="text-muted-foreground">Average price:</span> <span className="font-semibold tabular-nums">{avgPrice > 0 ? `$${avgPrice.toFixed(2)}` : '—'}</span></p>
        </div>
      </div>
    </div>
  );
}

// Trading surface registry
export interface TradingSurface {
  title: string;
  component: React.ComponentType<ViewComponentProps>;
}

const SurfaceRegistry: Record<ViewModeLocal, TradingSurface> = {
  ranking: { title: 'Ranking', component: SmartRankingView },
  heatmap: { title: 'Heatmap', component: HeatmapView },
  comparison: { title: 'Comparison', component: ComparisonView },
  sparklines: { title: 'Sparklines', component: SparklinesView },
  insights: { title: 'Insights', component: InsightsView },
};
