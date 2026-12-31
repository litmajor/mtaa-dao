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

import React, { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Filter, AlertCircle, Star } from 'lucide-react';
import { Helmet } from 'react-helmet-async';
import { authClient } from '@/utils/authClient';
import { getDexPools, type Watchlist } from '@/api/yukiApi';
import MarketSparkline, { type SparklinePoint } from '@/components/MarketSparkline';
import '@/components/charts/ChartJSSetup';

import Shell from '../components/ui/shell';
const ChartsSection = React.lazy(() => import('@/components/dashboard/ChartsSection'));

// Custom hooks
import { useTradingFilters } from '@/hooks/useTradingFilters';
import { useUrlState, deserializePageState, type ViewMode } from '@/hooks/useUrlState';
import { useWatchlist } from '@/hooks/useWatchlist';

// Components
import { AlertBanner, detectMarketSignals, type MarketSignal } from '@/components/trading/MarketSignals';
import { PresetsManager } from '@/components/trading/PresetsManager';

const DATA_VIEWS = ['ranking', 'heatmap', 'comparison', 'sparklines', 'insights'] as const;
type ViewModeLocal = (typeof DATA_VIEWS)[number];
const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
type TradingTimeframe = (typeof TIMEFRAMES)[number];

interface TradingCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface TradingCandlesResponse {
  data: TradingCandle[];
  error?: string;
}

interface MarketUniverseAsset {
  symbol: string;
  availableOn: string[];
  quoteCurrencies: string[];
  arbitrageEligible: boolean;
  coingeckoId?: string;
  chain?: string;
  category?: string;
  dexAvailable?: boolean;
  dexAddressMapped?: boolean;
  dexMarkets?: Array<{
    chain: string;
    tokenAddress: string;
    pairCount: number;
    dexes: string[];
    liquidityUsd: number;
    volume24h: number;
  }>;
}

interface MarketUniverseResponse {
  assets: MarketUniverseAsset[];
  total: number;
  page: number;
  pageSize: number;
  availableExchanges: string[];
  stats: {
    total: number;
    arbitrageEligible: number;
    singleExchange: number;
    withMetadata: number;
    withDexMarkets: number;
  };
}

const DEX_SUPPORTED_CHAINS = [
  'ethereum',
  'polygon',
  'arbitrum',
  'optimism',
  'bsc',
  'celo',
  'solana',
  'base',
  'robinhood',
] as const;

function formatCompactUsd(value: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(value);
}

function MarketExplorerModeSwitch({
  mode,
  onChange,
}: {
  mode: 'assets' | 'pools';
  onChange: (mode: 'assets' | 'pools') => void;
}) {
  return (
    <div className="mb-5 flex gap-2" role="tablist" aria-label="Market explorer mode">
      {([
        ['assets', 'Assets'],
        ['pools', 'DEX pools'],
      ] as const).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={mode === id}
          onClick={() => onChange(id)}
          className={`rounded-md px-3 py-2 text-sm font-semibold ${
            mode === id ? 'bg-primary text-primary-foreground' : 'border border-border bg-card text-muted-foreground'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function MarketPoolsExplorer() {
  const [chain, setChain] = useState('all');
  const [search, setSearch] = useState('');
  const [minLiquidity, setMinLiquidity] = useState(10_000);
  const query = useQuery({
    queryKey: ['trading-dex-pools', chain, minLiquidity],
    queryFn: () => getDexPools({ chain, limit: 100, minLiquidity, minVolume24h: 0 }),
    staleTime: 60_000,
    retry: 1,
  });
  const pools = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (query.data?.pools ?? []).filter((pool) =>
      !term || [pool.token0, pool.token1, pool.dex, pool.chain].some((value) => value.toLowerCase().includes(term))
    );
  }, [query.data?.pools, search]);

  return (
    <div>
      <div className="mb-2">
        <h3 className="text-xl font-semibold text-foreground">Indexed liquidity pools</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          DexScreener-indexed active pools across supported chains. This is a provider-indexed discovery view, not a complete on-chain pool registry.
        </p>
      </div>
      <div className="mb-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_220px_200px]">
        <label className="sr-only" htmlFor="dex-pool-search">Search pools</label>
        <input
          id="dex-pool-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search token, DEX, or chain…"
          className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        />
        <label className="sr-only" htmlFor="dex-pool-chain">Filter pools by chain</label>
        <select
          id="dex-pool-chain"
          value={chain}
          onChange={(event) => setChain(event.target.value)}
          className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        >
          <option value="all">All supported chains</option>
          {DEX_SUPPORTED_CHAINS.map((chainId) => (
            <option key={chainId} value={chainId}>{chainId}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="dex-pool-min-liquidity">Minimum liquidity</label>
        <select
          id="dex-pool-min-liquidity"
          value={minLiquidity}
          onChange={(event) => setMinLiquidity(Number(event.target.value))}
          className="h-10 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        >
          <option value={0}>Any liquidity</option>
          <option value={1000}>$1K+ liquidity</option>
          <option value={10000}>$10K+ liquidity</option>
          <option value={50000}>$50K+ liquidity</option>
        </select>
      </div>
      {query.isLoading ? (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground" role="status">
          Loading indexed pools…
        </div>
      ) : query.error ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-foreground" role="alert">
          {query.error instanceof Error ? query.error.message : 'Unable to load DEX pools.'}
        </div>
      ) : pools.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground">
          No indexed pools match these filters.
        </div>
      ) : (
        <>
          <p className="mb-3 text-sm text-muted-foreground">{pools.length} indexed pools</p>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="bg-muted text-left text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-semibold">Pool</th>
                  <th className="px-4 py-3 font-semibold">Chain / DEX</th>
                  <th className="px-4 py-3 text-right font-semibold">Liquidity</th>
                  <th className="px-4 py-3 text-right font-semibold">24h volume</th>
                  <th className="px-4 py-3 text-right font-semibold">Price</th>
                  <th className="px-4 py-3 text-right font-semibold">24h change</th>
                  <th className="px-4 py-3 text-right font-semibold">Source</th>
                </tr>
              </thead>
              <tbody>
                {pools.map((pool) => (
                  <tr key={`${pool.chain}:${pool.pairAddress}`} className="border-t border-border hover:bg-muted/40">
                    <td className="px-4 py-3 font-semibold text-foreground">{pool.token0}/{pool.token1}</td>
                    <td className="px-4 py-3 text-muted-foreground">
                      <span className="block capitalize">{pool.chain}</span>
                      <span className="text-xs">{pool.dex}</span>
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-foreground">{formatCompactUsd(pool.liquidity)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">{formatCompactUsd(pool.volume24h)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-muted-foreground">
                      {pool.priceUsd ? formatCompactUsd(pool.priceUsd) : '—'}
                    </td>
                    <td className={`px-4 py-3 text-right tabular-nums ${pool.priceChange24h >= 0 ? 'text-success' : 'text-destructive'}`}>
                      {Number(pool.priceChange24h).toFixed(2)}%
                    </td>
                    <td className="px-4 py-3 text-right">
                      {pool.url ? (
                        <a
                          href={pool.url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-medium text-primary hover:underline"
                        >
                          DexScreener
                        </a>
                      ) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function useMarketUniverse(page: number, search: string, exchange: string, coverage: string) {
  return useQuery({
    queryKey: ['trading-market-universe', page, search, exchange, coverage],
    queryFn: async () => {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '50',
        search,
        coverage,
      });
      if (exchange !== 'all') params.set('exchange', exchange);
      return authClient.get<MarketUniverseResponse>(`/api/v1/yuki/market/universe?${params.toString()}`);
    },
    staleTime: 60_000,
    retry: 1,
  });
}

function useTradingCandles(
  exchangeId: string,
  symbol: string,
  timeframe: TradingTimeframe,
  enabled = true,
  refetchInterval: number | false = false
) {
  return useQuery({
    queryKey: ['trading-hub-candles', exchangeId, symbol, timeframe],
    queryFn: async () => {
      const params = new URLSearchParams({
        exchange: exchangeId,
        symbol,
        timeframe,
        limit: '100',
      });
      const response = await authClient.get<TradingCandlesResponse>(
        `/api/v1/yuki/market/analytics/ohlcv?${params.toString()}`
      );
      if (response.error) throw new Error(response.error);
      return response.data;
    },
    enabled: enabled && !!symbol,
    staleTime: 30_000,
    refetchInterval,
    retry: 1,
  });
}

function isDataView(value: unknown): value is ViewModeLocal {
  return typeof value === 'string' && (DATA_VIEWS as readonly string[]).includes(value);
}

export interface ExchangeData {
  id: string;
  name: string;
  symbol: string;
  quoteCurrency: string;
  price: number;
  bid: number;
  ask: number;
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

function formatPrice(price: number): string {
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: 8 }).format(price);
}

function formatQuotedPrice(price: number, quoteCurrency: string): string {
  return `${formatPrice(price)} ${quoteCurrency}`;
}

function formatVolume(volume: number, quoteCurrency: string): string {
  return `${new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(volume)} ${quoteCurrency}`;
}

function preferredPair(asset: MarketUniverseAsset): string {
  const preferredQuotes = ['USDT', 'USD', 'USDC', 'BUSD', 'DAI', 'TUSD', 'BTC', 'ETH'];
  const quote = preferredQuotes.find((candidate) => asset.quoteCurrencies.includes(candidate))
    ?? asset.quoteCurrencies[0];
  return quote ? `${asset.symbol}/${quote}` : asset.symbol;
}

interface AssetWatchlistActionsProps {
  asset: MarketUniverseAsset;
  watchlists: Watchlist[];
  isFavorite: boolean;
  busy: boolean;
  onToggleFavorite: (asset: MarketUniverseAsset) => void;
  onAddToWatchlist: (asset: MarketUniverseAsset, watchlistId: string) => void;
  watchlistsLoading: boolean;
}

function AssetWatchlistActions({
  asset,
  watchlists,
  isFavorite,
  busy,
  onToggleFavorite,
  onAddToWatchlist,
  watchlistsLoading,
}: AssetWatchlistActionsProps) {
  const availableWatchlists = watchlists.filter(
    (watchlist) => !watchlist.items.some(
      (item) => item.item_type === 'symbol' && item.target_name?.toUpperCase() === asset.symbol.toUpperCase()
    )
  );

  return (
    <div className="flex items-center justify-end gap-2">
      <button
        type="button"
        disabled={busy || watchlistsLoading}
        onClick={() => onToggleFavorite(asset)}
        aria-label={`${isFavorite ? 'Remove' : 'Add'} ${asset.symbol} ${isFavorite ? 'from' : 'to'} Favorites`}
        aria-pressed={isFavorite}
        title={isFavorite ? 'Remove from Favorites' : 'Add to Favorites'}
        className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-card text-foreground hover:bg-muted disabled:opacity-50"
      >
        <Star className={`h-4 w-4 ${isFavorite ? 'fill-amber-400 text-amber-500' : ''}`} aria-hidden="true" />
      </button>
      <label className="sr-only" htmlFor={`watchlist-${asset.symbol}`}>Add {asset.symbol} to a watchlist</label>
      <select
        id={`watchlist-${asset.symbol}`}
        defaultValue=""
        disabled={busy || watchlistsLoading || availableWatchlists.length === 0}
        onChange={(event) => {
          const watchlistId = event.target.value;
          event.target.value = '';
          if (watchlistId) onAddToWatchlist(asset, watchlistId);
        }}
        className="h-9 max-w-36 rounded-md border border-input bg-card px-2 text-xs text-foreground disabled:opacity-50"
      >
        <option value="">{availableWatchlists.length ? 'Add to list' : 'Already in all lists'}</option>
        {availableWatchlists.map((watchlist) => (
          <option key={watchlist.id} value={watchlist.id}>{watchlist.name}</option>
        ))}
      </select>
    </div>
  );
}

interface MarketExplorerProps extends Omit<AssetWatchlistActionsProps, 'asset' | 'isFavorite' | 'busy'> {
  onSelect: (asset: MarketUniverseAsset) => void;
  favoriteSymbols: Set<string>;
  busySymbol: string | null;
  actionError: string | null;
  onCreateWatchlist: (name: string) => Promise<boolean>;
}

function MarketExplorer({
  onSelect,
  watchlists,
  watchlistsLoading,
  favoriteSymbols,
  busySymbol,
  actionError,
  onToggleFavorite,
  onAddToWatchlist,
  onCreateWatchlist,
}: MarketExplorerProps) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [exchange, setExchange] = useState('all');
  const [coverage, setCoverage] = useState('all');
  const [explorerMode, setExplorerMode] = useState<'assets' | 'pools'>('assets');
  const [newWatchlistName, setNewWatchlistName] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const query = useMarketUniverse(page, deferredSearch, exchange, coverage);
  const data = query.data;
  const totalPages = Math.ceil((data?.total ?? 0) / (data?.pageSize ?? 50));

  if (explorerMode === 'pools') {
    return (
      <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8" aria-labelledby="market-explorer-title">
        <div className="mb-6">
          <p className="text-sm font-semibold uppercase tracking-wide text-primary">Market Universe</p>
          <h2 id="market-explorer-title" className="mt-1 text-3xl font-bold text-foreground">Explore markets</h2>
        </div>
        <MarketExplorerModeSwitch mode={explorerMode} onChange={setExplorerMode} />
        <MarketPoolsExplorer />
      </section>
    );
  }

  return (
    <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8" aria-labelledby="market-explorer-title">
      <div className="mb-6">
        <p className="text-sm font-semibold uppercase tracking-wide text-primary">Market Universe</p>
        <h2 id="market-explorer-title" className="mt-1 text-3xl font-bold text-foreground">Explore assets</h2>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Search assets discovered across configured CEX markets. Select an asset to load its live venue prices and chart.
        </p>
      </div>

      <MarketExplorerModeSwitch mode={explorerMode} onChange={setExplorerMode} />

      <div className="mb-5 grid gap-3 md:grid-cols-[minmax(0,1fr)_220px_200px]">
        <label className="sr-only" htmlFor="market-universe-search">Search assets</label>
        <input
          id="market-universe-search"
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
          placeholder="Search symbol, token metadata, or chain…"
          className="h-11 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        />
        <label className="sr-only" htmlFor="market-universe-exchange">Filter by exchange</label>
        <select
          id="market-universe-exchange"
          value={exchange}
          onChange={(event) => {
            setExchange(event.target.value);
            setPage(1);
          }}
          className="h-11 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        >
          <option value="all">All exchanges</option>
          {(data?.availableExchanges ?? []).map((exchangeId) => (
            <option key={exchangeId} value={exchangeId}>{exchangeId}</option>
          ))}
        </select>
        <label className="sr-only" htmlFor="market-universe-coverage">Filter by venue coverage</label>
        <select
          id="market-universe-coverage"
          value={coverage}
          onChange={(event) => {
            setCoverage(event.target.value);
            setPage(1);
          }}
          className="h-11 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        >
          <option value="all">All coverage</option>
          <option value="arbitrage">Multiple exchanges</option>
          <option value="single">Single exchange</option>
          <option value="dex">DEX markets indexed</option>
        </select>
      </div>

      <form
        className="mb-4 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const name = newWatchlistName.trim();
          if (!name) return;
          void onCreateWatchlist(name).then((created) => {
            if (created) setNewWatchlistName('');
          });
        }}
      >
        <label className="sr-only" htmlFor="new-market-watchlist">New watchlist name</label>
        <input
          id="new-market-watchlist"
          value={newWatchlistName}
          onChange={(event) => setNewWatchlistName(event.target.value)}
          placeholder="New watchlist name"
          maxLength={100}
          className="h-9 rounded-md border border-input bg-card px-3 text-sm text-foreground"
        />
        <button
          type="submit"
          disabled={!newWatchlistName.trim() || watchlistsLoading}
          className="h-9 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
        >
          Create watchlist
        </button>
        <span className="text-xs text-muted-foreground">
          Favorites are available from the star on any asset.
        </span>
      </form>

      {actionError && (
        <p className="mb-4 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-foreground" role="alert">
          {actionError}
        </p>
      )}

      {data && (
        <div className="mb-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted-foreground">
          <span>{data.stats.total.toLocaleString()} discovered assets</span>
          <span>{data.stats.arbitrageEligible.toLocaleString()} listed on 2+ exchanges</span>
          <span>{data.stats.singleExchange.toLocaleString()} listed on one exchange</span>
          <span>{data.stats.withMetadata.toLocaleString()} with token metadata</span>
          <span>{data.stats.withDexMarkets.toLocaleString()} with indexed DEX pools</span>
        </div>
      )}

      {query.isLoading ? (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground" role="status">
          Loading discovered assets…
        </div>
      ) : query.error ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm text-foreground" role="alert">
          {query.error instanceof Error ? query.error.message : 'Unable to load the market universe.'}
        </div>
      ) : !data?.assets.length ? (
        <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground">
          No discovered assets match these filters.
        </div>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-muted text-left text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-semibold">Asset</th>
                  <th className="px-4 py-3 font-semibold">CEX coverage</th>
                  <th className="px-4 py-3 font-semibold">Quotes</th>
                  <th className="px-4 py-3 font-semibold">Discovery</th>
                  <th className="px-4 py-3 font-semibold">DEX data</th>
                  <th className="px-4 py-3 text-right font-semibold">Action</th>
                </tr>
              </thead>
              <tbody>
                {data.assets.map((asset) => (
                  <tr key={asset.symbol} className="border-t border-border hover:bg-muted/40">
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        onClick={() => onSelect(asset)}
                        className="text-left"
                        aria-label={`Open ${asset.symbol} market details`}
                      >
                        <span className="font-semibold text-foreground">{asset.symbol}</span>
                        <span className="ml-2 text-xs text-muted-foreground">
                          {[asset.category, asset.chain].filter(Boolean).join(' · ')}
                        </span>
                      </button>
                    </td>
                    <td className="px-4 py-3">
                      <span className="font-medium tabular-nums">{asset.availableOn.length}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{asset.availableOn.join(', ')}</span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{asset.quoteCurrencies.join(', ') || '—'}</td>
                    <td className="px-4 py-3">
                      <span className={asset.arbitrageEligible ? 'text-success' : 'text-muted-foreground'}>
                        {asset.arbitrageEligible ? 'Multiple venues' : 'Single venue'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">
                      {asset.dexMarkets?.length ? (
                        <div>
                          <span className="block text-foreground">
                            {asset.dexMarkets.map((market) => market.chain).join(', ')}
                          </span>
                          <span className="text-xs">
                            {formatCompactUsd(asset.dexMarkets.reduce((total, market) => total + market.liquidityUsd, 0))} liquidity · {
                              asset.dexMarkets.reduce((total, market) => total + market.pairCount, 0)
                            } pools
                          </span>
                        </div>
                      ) : asset.dexAddressMapped ? 'No indexed pools' : 'No token address mapping'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <AssetWatchlistActions
                          asset={asset}
                          watchlists={watchlists}
                          watchlistsLoading={watchlistsLoading}
                          isFavorite={favoriteSymbols.has(asset.symbol.toUpperCase())}
                          busy={busySymbol === asset.symbol}
                          onToggleFavorite={onToggleFavorite}
                          onAddToWatchlist={onAddToWatchlist}
                        />
                        <button
                          type="button"
                          onClick={() => onSelect(asset)}
                          className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                        >
                          View markets
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex items-center justify-between text-sm text-muted-foreground">
            <span>
              Showing {(page - 1) * (data.pageSize) + 1}–{Math.min(page * data.pageSize, data.total)} of {data.total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((current) => current - 1)}
                className="rounded-md border border-border px-3 py-1.5 disabled:opacity-50"
              >
                Previous
              </button>
              <span>Page {page} of {Math.max(totalPages, 1)}</span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((current) => current + 1)}
                className="rounded-md border border-border px-3 py-1.5 disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}

export default function TradingPage() {
  // Initialize state from URL or defaults
  const urlState = useMemo(() => deserializePageState(window.location.search), []);
  const {
    watchlists,
    loading: watchlistsLoading,
    error: watchlistError,
    createWatchlist,
    addItem,
    removeItem,
  } = useWatchlist();
  const [watchlistActionError, setWatchlistActionError] = useState<string | null>(null);
  const [busyWatchlistSymbol, setBusyWatchlistSymbol] = useState<string | null>(null);
  
  // State
  const [viewMode, setViewMode] = useState<ViewModeLocal>(isDataView(urlState.viewMode) ? urlState.viewMode : 'ranking');
  const [tokenPair, setTokenPair] = useState(urlState.tokenPair || '');
  const [selectedAssetSymbol, setSelectedAssetSymbol] = useState(
    urlState.tokenPair?.split('/')[0] ?? null
  );
  const [selectedUniverseAsset, setSelectedUniverseAsset] = useState<MarketUniverseAsset | null>(null);
  const { filters, updateFilters, setDensityMode, presets, savePreset, loadPreset, deletePreset } = useTradingFilters(
    urlState.densityMode
  );
  const [showFilters, setShowFilters] = useState(false);
  const [exchanges, setExchanges] = useState<ExchangeData[]>([]);
  const [loading, setLoading] = useState(true);
  const [marketDataError, setMarketDataError] = useState<string | null>(null);
  const [dismissedSignals, setDismissedSignals] = useState<number[]>([]);
  const [timeframe, setTimeframe] = useState<TradingTimeframe>('1h');
  const [chartExchangeId, setChartExchangeId] = useState('binance');
  const [comparisonSelection, setComparisonSelection] = useState<string[]>([]);
  const chartQuery = useTradingCandles(chartExchangeId, tokenPair, timeframe, true, 30_000);
  const favoriteWatchlist = watchlists.find((watchlist) => watchlist.name.trim().toLowerCase() === 'favorites');
  const favoriteSymbols = useMemo(
    () => new Set(
      (favoriteWatchlist?.items ?? [])
        .filter((item) => item.item_type === 'symbol' && item.target_name)
        .map((item) => item.target_name.toUpperCase())
    ),
    [favoriteWatchlist]
  );

  // Sync state to URL
  useUrlState(
    { viewMode: viewMode as ViewMode, densityMode: filters.densityMode, tokenPair },
    (newState) => {
      if (isDataView(newState.viewMode)) setViewMode(newState.viewMode);
      if (newState.densityMode) setDensityMode(newState.densityMode);
      if (newState.tokenPair) {
        setTokenPair(newState.tokenPair);
        setSelectedAssetSymbol(newState.tokenPair.split('/')[0]);
      }
    }
  );

  // Read live ticker data from the authenticated CCXT-backed API.
  useEffect(() => {
    let active = true;
    let firstRequest = true;
    let inFlight = false;

    const fetchExchanges = async () => {
      if (!tokenPair) {
        setExchanges([]);
        setMarketDataError(null);
        setLoading(false);
        return;
      }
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
              id: exchangeId,
              name: labels[exchangeId] || ticker.exchange,
              symbol: ticker.symbol || tokenPair,
              quoteCurrency: (ticker.symbol || tokenPair).split('/')[1] || 'quote units',
              price: ticker.last,
              bid,
              ask,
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
    if (!tokenPair) {
      setLoading(false);
      return () => {
        active = false;
      };
    }
    void fetchExchanges();
    const interval = setInterval(() => void fetchExchanges(), 15_000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [tokenPair]);

  useEffect(() => {
    setComparisonSelection([]);
  }, [tokenPair]);

  const openAssetDetails = (asset: MarketUniverseAsset) => {
    const pair = preferredPair(asset);
    setSelectedUniverseAsset(asset);
    setSelectedAssetSymbol(asset.symbol);
    setTokenPair(pair);
    setViewMode('ranking');
    setMarketDataError(null);
  };

  const toggleFavorite = async (asset: MarketUniverseAsset) => {
    setWatchlistActionError(null);
    setBusyWatchlistSymbol(asset.symbol);
    try {
      const list = favoriteWatchlist ?? await createWatchlist('Favorites');
      const existing = list.items.find(
        (item) => item.item_type === 'symbol' && item.target_name?.toUpperCase() === asset.symbol.toUpperCase()
      );
      if (existing) {
        await removeItem(list.id, existing.id);
      } else {
        await addItem(list.id, {
          itemType: 'symbol',
          targetId: asset.symbol,
          metadata: { preferredPair: preferredPair(asset) },
        });
      }
    } catch (error) {
      setWatchlistActionError(error instanceof Error ? error.message : 'Unable to update Favorites.');
    } finally {
      setBusyWatchlistSymbol(null);
    }
  };

  const addAssetToWatchlist = async (asset: MarketUniverseAsset, watchlistId: string) => {
    setWatchlistActionError(null);
    setBusyWatchlistSymbol(asset.symbol);
    try {
      await addItem(watchlistId, {
        itemType: 'symbol',
        targetId: asset.symbol,
        metadata: { preferredPair: preferredPair(asset) },
      });
    } catch (error) {
      setWatchlistActionError(error instanceof Error ? error.message : 'Unable to add asset to watchlist.');
    } finally {
      setBusyWatchlistSymbol(null);
    }
  };

  const createAssetWatchlist = async (name: string): Promise<boolean> => {
    setWatchlistActionError(null);
    try {
      await createWatchlist(name);
      return true;
    } catch (error) {
      setWatchlistActionError(error instanceof Error ? error.message : 'Unable to create watchlist.');
      return false;
    }
  };

  const returnToExplorer = () => {
    setSelectedUniverseAsset(null);
    setSelectedAssetSymbol(null);
    setTokenPair('');
    setExchanges([]);
    setMarketDataError(null);
    setLoading(false);
  };

  useEffect(() => {
    if (exchanges.length && !exchanges.some((exchange) => exchange.id === chartExchangeId)) {
      setChartExchangeId(exchanges[0].id);
    }
  }, [exchanges, chartExchangeId]);

  const toggleComparisonExchange = (exchangeId: string) => {
    setComparisonSelection((selected) => selected.includes(exchangeId)
      ? selected.filter((id) => id !== exchangeId)
      : [...selected, exchangeId]);
  };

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

  const isDetailView = Boolean(selectedAssetSymbol && tokenPair);
  const detailAsset = selectedUniverseAsset ?? (
    isDetailView && selectedAssetSymbol
      ? {
          symbol: selectedAssetSymbol,
          availableOn: [],
          quoteCurrencies: tokenPair.includes('/') ? [tokenPair.split('/')[1]] : [],
          arbitrageEligible: false,
        }
      : null
  );
  const activeSurface = SurfaceRegistry[viewMode];
  const ActiveSurface = activeSurface.component;

  return (
    <Shell brand={<h1 className="text-2xl font-bold text-foreground">{isDetailView ? 'Trading Hub' : 'Market Explorer'}</h1>}>
      <Helmet>
        <title>{isDetailView ? `${selectedAssetSymbol} Markets | Trading Hub` : 'Market Explorer | Trading Hub'} | MTAA DAO</title>
        <meta name="description" content={isDetailView ? `Live market data and venue comparison for ${tokenPair}` : 'Explore assets discovered across configured CEX markets'} />
      </Helmet>

      <div data-environment="yuki" className="min-h-screen bg-background text-foreground">
        {!isDetailView ? (
          <MarketExplorer
            onSelect={openAssetDetails}
            watchlists={watchlists}
            watchlistsLoading={watchlistsLoading}
            favoriteSymbols={favoriteSymbols}
            busySymbol={busyWatchlistSymbol}
            actionError={watchlistActionError ?? watchlistError}
            onToggleFavorite={toggleFavorite}
            onAddToWatchlist={addAssetToWatchlist}
            onCreateWatchlist={createAssetWatchlist}
          />
        ) : (
          <>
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
              <button
                type="button"
                onClick={returnToExplorer}
                className="h-9 rounded-md border border-border bg-card px-3 text-sm font-medium text-foreground hover:bg-muted"
              >
                All markets
              </button>
              {detailAsset && (
                <AssetWatchlistActions
                  asset={detailAsset}
                  watchlists={watchlists}
                  watchlistsLoading={watchlistsLoading}
                  isFavorite={favoriteSymbols.has(detailAsset.symbol.toUpperCase())}
                  busy={busyWatchlistSymbol === detailAsset.symbol}
                  onToggleFavorite={toggleFavorite}
                  onAddToWatchlist={addAssetToWatchlist}
                />
              )}
              {selectedUniverseAsset?.quoteCurrencies.length ? (
                <select
                  value={tokenPair}
                  onChange={(event) => setTokenPair(event.target.value)}
                  aria-label="Trading pair"
                  className="h-9 rounded-md border border-input bg-card px-3 text-sm text-foreground"
                >
                  {selectedUniverseAsset.quoteCurrencies.map((quote) => (
                    <option key={quote} value={`${selectedUniverseAsset.symbol}/${quote}`}>
                      {selectedUniverseAsset.symbol}/{quote}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={tokenPair}
                  onChange={(event) => {
                    setTokenPair(event.target.value);
                    setSelectedAssetSymbol(event.target.value.split('/')[0] || null);
                  }}
                  placeholder="BTC/USDT"
                  aria-label="Trading pair"
                  className="h-9 w-40 rounded-md border border-input bg-card px-3 text-sm text-foreground"
                />
              )}
              <div className="flex flex-wrap gap-1" aria-label="Chart timeframe">
                {TIMEFRAMES.map((tf) => (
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
              <label className="sr-only" htmlFor="trading-chart-exchange">Chart exchange</label>
              <select
                id="trading-chart-exchange"
                value={chartExchangeId}
                onChange={(event) => setChartExchangeId(event.target.value)}
                className="h-9 rounded-md border border-input bg-card px-2 text-xs text-foreground"
              >
                {(exchanges.length ? exchanges : [{ id: 'binance', name: 'Binance' }]).map((exchange) => (
                  <option key={exchange.id} value={exchange.id}>{exchange.name} chart</option>
                ))}
              </select>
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
            {(watchlistActionError ?? watchlistError) && (
              <p className="mt-2 text-sm text-warning" role="alert">
                {watchlistActionError ?? watchlistError}
              </p>
            )}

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
                  <p className="text-2xl font-bold text-success mt-2 tabular-nums">{stats.bestPrice ? formatQuotedPrice(stats.bestPrice, filteredExchanges[0]?.quoteCurrency ?? '') : '—'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{stats.bestExchange || 'No venue data'}</p>
                </div>
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Average Price</p>
                  <p className="text-2xl font-bold text-info mt-2 tabular-nums">{stats.avgPrice ? formatQuotedPrice(stats.avgPrice, filteredExchanges[0]?.quoteCurrency ?? '') : '—'}</p>
                  <p className="text-xs text-muted-foreground mt-1">{filteredExchanges.length} live venue{filteredExchanges.length === 1 ? '' : 's'}</p>
                </div>
                <div className="bg-card text-card-foreground rounded-lg p-4 border border-border">
                  <p className="text-muted-foreground text-sm">Worst Price</p>
                  <p className="text-2xl font-bold text-warning mt-2 tabular-nums">{stats.worstPrice ? formatQuotedPrice(stats.worstPrice, filteredExchanges[0]?.quoteCurrency ?? '') : '—'}</p>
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
                    comparisonSelection={comparisonSelection}
                    onToggleComparisonExchange={toggleComparisonExchange}
                    tokenPair={tokenPair}
                  />
                )}
              </div>
              <div className="mt-6">
                <React.Suspense fallback={<div className="h-96 animate-pulse rounded-xl bg-muted" />}>
                  <ChartsSection
                    selectedPair={tokenPair}
                    timeframe={timeframe}
                    candles={chartQuery.data ?? []}
                    onTimeframeChange={(next) => {
                      if (TIMEFRAMES.includes(next as TradingTimeframe)) setTimeframe(next as TradingTimeframe);
                    }}
                    onRefresh={() => chartQuery.refetch()}
                    isRefreshing={chartQuery.isFetching}
                    error={chartQuery.error instanceof Error ? chartQuery.error.message : null}
                    showTimeframes={false}
                    venueLabel={exchanges.find((exchange) => exchange.id === chartExchangeId)?.name ?? chartExchangeId}
                  />
                </React.Suspense>
              </div>
            </div>
          </div>
        </div>
          </>
        )}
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
  comparisonSelection: string[];
  onToggleComparisonExchange: (exchangeId: string) => void;
  tokenPair: string;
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
                  {formatQuotedPrice(ex.price, ex.quoteCurrency)}
                </span>
              </td>
              <td className="px-4 py-3 text-right tabular-nums">
                <span className={ex.spread <= 0 ? 'text-success' : 'text-warning'}>
                  {ex.spread >= 0 ? '+' : ''}{ex.spread.toFixed(2)}%
                </span>
              </td>
              <td className="px-4 py-3 text-right text-muted-foreground tabular-nums">{formatVolume(ex.volume24h, ex.quoteCurrency)}</td>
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
              <span className="font-semibold">{formatQuotedPrice(ex.price, ex.quoteCurrency)}</span>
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

function ComparisonView({ exchanges, comparisonSelection, onToggleComparisonExchange }: ViewComponentProps) {
  const selected = exchanges.filter((exchange) => comparisonSelection.includes(exchange.id));

  return (
    <div>
      <p className="text-muted-foreground text-sm mb-4">
        Select venues to compare ({selected.length} selected). Data is live ticker data; venue history is shown below in the chart.
      </p>
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        {exchanges.map((ex: ExchangeData) => (
          <label key={ex.id} className="bg-muted rounded-lg p-4 cursor-pointer hover:bg-muted/70 transition-colors">
            <input
              type="checkbox"
              className="float-right"
              checked={comparisonSelection.includes(ex.id)}
              onChange={() => onToggleComparisonExchange(ex.id)}
              aria-label={`Select ${ex.name} for comparison`}
              title={`Compare ${ex.name}`}
            />
            <p className="font-semibold">{ex.name}</p>
            <p className="text-2xl font-bold text-primary mt-2 tabular-nums">{formatQuotedPrice(ex.price, ex.quoteCurrency)}</p>
            <p className="text-xs text-muted-foreground mt-2">{ex.region} · 24h vol: {formatVolume(ex.volume24h, ex.quoteCurrency)}</p>
          </label>
        ))}
      </div>
      {selected.length > 0 && (
        <div className="mt-5 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th className="px-4 py-3 text-left">Venue</th>
                <th className="px-4 py-3 text-right">Bid</th>
                <th className="px-4 py-3 text-right">Ask</th>
                <th className="px-4 py-3 text-right">Spread</th>
                <th className="px-4 py-3 text-right">24h volume</th>
              </tr>
            </thead>
            <tbody>
              {selected.map((exchange) => (
                <tr key={exchange.id} className="border-t border-border">
                  <td className="px-4 py-3 font-medium">{exchange.name}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{exchange.bid ? formatQuotedPrice(exchange.bid, exchange.quoteCurrency) : 'N/A'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{exchange.ask ? formatQuotedPrice(exchange.ask, exchange.quoteCurrency) : 'N/A'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{exchange.spread ? `${exchange.spread.toFixed(3)}%` : 'N/A'}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatVolume(exchange.volume24h, exchange.quoteCurrency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ExchangeSparkline({ exchange, symbol }: { exchange: ExchangeData; symbol: string }) {
  const { data, isLoading, error } = useTradingCandles(exchange.id, symbol, '1h', true, 60_000);
  const points: SparklinePoint[] = (data ?? []).map((candle) => ({
    time: candle.timestamp * 1000,
    value: candle.close,
  }));
  const change = points.length > 1
    ? ((points[points.length - 1].value - points[0].value) / points[0].value) * 100
    : null;

  return (
    <div className="bg-muted/50 rounded-lg p-4 border border-border">
      <p className="font-semibold text-sm">{exchange.name}</p>
      <p className="text-xl font-bold text-primary mt-2 tabular-nums">{formatQuotedPrice(exchange.price, exchange.quoteCurrency)}</p>
      <p className="text-xs text-muted-foreground mt-1">{exchange.region} · 24h vol {formatVolume(exchange.volume24h, exchange.quoteCurrency)}</p>
      <div className="mt-3">
        {error ? (
          <p className="text-xs text-warning">Historical candles unavailable</p>
        ) : points.length ? (
          <>
            <MarketSparkline data={points} height={48} />
            <p className={`mt-1 text-xs tabular-nums ${change !== null && change >= 0 ? 'text-success' : 'text-warning'}`}>
              {change === null ? 'Insufficient history' : `1h candles · ${change >= 0 ? '+' : ''}${change.toFixed(2)}% over loaded range`}
            </p>
          </>
        ) : (
          isLoading
            ? <MarketSparkline data={[]} height={48} isLoading />
            : <p className="text-xs text-muted-foreground">No historical candles returned for this venue.</p>
        )}
      </div>
    </div>
  );
}

function SparklinesView({ exchanges, tokenPair }: ViewComponentProps) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      {exchanges.map((ex: ExchangeData) => (
        <ExchangeSparkline key={ex.id} exchange={ex} symbol={tokenPair} />
      ))}
    </div>
  );
}

function InsightsView({ exchanges, avgPrice = 0 }: ViewComponentProps) {
  const prices = exchanges.map((exchange) => exchange.price);
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 0;
  const volumeByQuote = exchanges.reduce<Record<string, number>>((totals, exchange) => {
    totals[exchange.quoteCurrency] = (totals[exchange.quoteCurrency] ?? 0) + exchange.volume24h;
    return totals;
  }, {});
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
          <p><span className="text-muted-foreground">Gross price range:</span> <span className="font-semibold tabular-nums">{prices.length ? `${formatQuotedPrice(minPrice, exchanges[0]?.quoteCurrency ?? '')} – ${formatQuotedPrice(maxPrice, exchanges[0]?.quoteCurrency ?? '')}` : '—'}</span></p>
          <div>
            <span className="text-muted-foreground">Reported 24h quote volume by currency:</span>
            {Object.entries(volumeByQuote).map(([currency, volume]) => (
              <span key={currency} className="ml-2 font-semibold tabular-nums">{formatVolume(volume, currency)}</span>
            ))}
          </div>
          <p><span className="text-muted-foreground">Regions represented:</span> <span className="font-semibold">{regions}</span></p>
          <p><span className="text-muted-foreground">Average price:</span> <span className="font-semibold tabular-nums">{avgPrice > 0 ? formatQuotedPrice(avgPrice, exchanges[0]?.quoteCurrency ?? '') : '—'}</span></p>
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
