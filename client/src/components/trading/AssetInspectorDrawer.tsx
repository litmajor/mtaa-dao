import React, { useEffect, useState, lazy, Suspense } from 'react';
import { X, ArrowRightLeft, CandlestickChart, Layers, Activity, BellPlus } from 'lucide-react';
import * as yukiApi from '@/api/yukiApi';
import useOHLCV, { type OHLCVTimeframe } from '@/hooks/useOHLCV';

const ChartsSection = lazy(() => import('../dashboard/ChartsSection'));

const SUPPORTED_CHAINS = [
  { id: 'all', label: 'All DEX Chains' },
  { id: 'celo', label: 'Celo' },
  { id: 'ethereum', label: 'Ethereum' },
  { id: 'arbitrum', label: 'Arbitrum' },
  { id: 'optimism', label: 'Optimism' },
  { id: 'polygon', label: 'Polygon' },
  { id: 'base', label: 'Base' },
  { id: 'bsc', label: 'BSC' },
  { id: 'avalanche', label: 'Avalanche' },
  { id: 'solana', label: 'Solana' },
] as const;

export function toChartPair(symbolOrPair: string): string {
  const clean = symbolOrPair.trim().toUpperCase();
  if (clean.includes('/')) return clean;
  if (['CUSD', 'CEUR', 'CKES', 'CREAL', 'EXOF'].includes(clean)) return `CELO/${clean}`;
  if (clean === 'CELO') return 'CELO/USDC';
  return `${clean}/USDT`;
}

export function extractBaseSymbol(symbolOrPair: string): string {
  const clean = symbolOrPair.trim().toUpperCase();
  return clean.includes('/') ? clean.split('/')[0] : clean;
}

interface AssetInspectorDrawerProps {
  asset: string | null;
  onClose: () => void;
  onTradeCex: (pair: string) => void;
  onSwapDex: (symbol: string) => void;
}

export default function AssetInspectorDrawer({
  asset,
  onClose,
  onTradeCex,
  onSwapDex,
}: AssetInspectorDrawerProps) {
  const [venueMode, setVenueMode] = useState<'auto' | 'cex' | 'dex'>('auto');
  const [cexExchange, setCexExchange] = useState<'binance' | 'kraken' | 'coinbase'>('binance');
  const [dexChain, setDexChain] = useState<string>('all');
  const [timeframe, setTimeframe] = useState<OHLCVTimeframe>('1h');

  const [metadata, setMetadata] = useState<any>(null);
  const [dexPairs, setDexPairs] = useState<any[]>([]);
  const [technicals, setTechnicals] = useState<any>(null);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);

  const pair = asset ? toChartPair(asset) : '';
  const baseSymbol = asset ? extractBaseSymbol(asset) : '';

  const ohlcvSource = venueMode === 'cex' ? cexExchange : venueMode;
  const { candles, error: chartError, refetch, isRefetching } = useOHLCV(
    pair,
    timeframe,
    150,
    ohlcvSource,
    venueMode === 'dex' ? dexChain : undefined
  );

  useEffect(() => {
    if (!asset) return;
    setAlertMessage(null);
    let cancelled = false;

    const loadIntel = async () => {
      const [metaRes, pairsRes, techRes] = await Promise.allSettled([
        yukiApi.getSymbolMetadata(baseSymbol),
        yukiApi.getDexPairs(baseSymbol, dexChain),
        yukiApi.getTechnicalIndicators(pair, cexExchange, timeframe),
      ]);

      if (cancelled) return;

      if (metaRes.status === 'fulfilled') {
        const m: any = metaRes.value;
        setMetadata(m?.metadata || m || null);
      } else {
        setMetadata(null);
      }

      if (pairsRes.status === 'fulfilled') {
        const p: any = pairsRes.value;
        setDexPairs(Array.isArray(p?.pairs) ? p.pairs : []);
      } else {
        setDexPairs([]);
      }

      if (techRes.status === 'fulfilled') {
        const t: any = techRes.value;
        setTechnicals(t?.indicators || null);
      } else {
        setTechnicals(null);
      }
    };

    void loadIntel();
    return () => {
      cancelled = true;
    };
  }, [asset, baseSymbol, pair, dexChain, cexExchange, timeframe]);

  if (!asset) return null;

  const handleQuickAlert = async () => {
    try {
      await yukiApi.createAlert({
        symbol: pair,
        type: 'price_alert',
        message: `Watch alert created from Asset Inspector for ${pair}`,
      });
      setAlertMessage(`Alert created for ${pair}`);
    } catch (err: any) {
      setAlertMessage(err?.message || 'Failed to create alert');
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex justify-end">
      <div className="w-full max-w-4xl bg-slate-900 border-l border-slate-700 h-full overflow-y-auto p-6 space-y-5 text-white">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <CandlestickChart className="h-5 w-5 text-blue-400" />
              <h2 className="text-xl font-bold">{baseSymbol}</h2>
              <span className="text-xs px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                {pair}
              </span>
              {metadata?.category && (
                <span className="text-xs px-2 py-0.5 rounded bg-blue-600/20 border border-blue-500/40 text-blue-300">
                  {metadata.category}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              TradingView Lightweight Charts • Multi-Chain DEX Liquidity • Symbol Universe Metadata
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            aria-label="Close Asset Inspector"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Venue & Chain Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-800/60 border border-slate-700 rounded-xl p-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400 font-semibold">Feed:</span>
            {(['auto', 'cex', 'dex'] as const).map((m) => (
              <button
                key={m}
                onClick={() => setVenueMode(m)}
                className={`px-3 py-1.5 rounded-lg font-semibold uppercase ${
                  venueMode === m ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {m}
              </button>
            ))}

            {venueMode === 'cex' && (
              <select
                value={cexExchange}
                onChange={(e) => setCexExchange(e.target.value as any)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs"
              >
                <option value="binance">Binance</option>
                <option value="kraken">Kraken</option>
                <option value="coinbase">Coinbase</option>
              </select>
            )}

            {venueMode === 'dex' && (
              <select
                value={dexChain}
                onChange={(e) => setDexChain(e.target.value)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs"
              >
                {SUPPORTED_CHAINS.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => {
                onTradeCex(pair);
                onClose();
              }}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold"
            >
              Trade on CEX
            </button>
            <button
              onClick={() => {
                onSwapDex(baseSymbol);
                onClose();
              }}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold flex items-center gap-1"
            >
              <ArrowRightLeft className="h-3.5 w-3.5" /> Swap on DEX
            </button>
            <button
              onClick={handleQuickAlert}
              className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-semibold flex items-center gap-1"
            >
              <BellPlus className="h-3.5 w-3.5" /> Alert
            </button>
          </div>
        </div>

        {alertMessage && (
          <div className="text-xs px-3 py-2 rounded-lg bg-blue-950/60 border border-blue-500/40 text-blue-200">
            {alertMessage}
          </div>
        )}

        {/* Lightweight Charts */}
        <Suspense fallback={<div className="h-96 bg-slate-800 rounded-xl animate-pulse" />}>
          <ChartsSection
            selectedPair={pair}
            timeframe={timeframe}
            candles={candles || []}
            onTimeframeChange={(tf) => setTimeframe(tf as OHLCVTimeframe)}
            onRefresh={refetch}
            isRefreshing={isRefetching}
            error={chartError}
          />
        </Suspense>

        {/* Technicals + Symbol Metadata */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Activity className="h-4 w-4 text-emerald-400" /> Technical Indicators ({cexExchange})
            </h3>
            {technicals ? (
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="bg-slate-900 p-2 rounded">
                  <span className="text-slate-400">RSI (14):</span>{' '}
                  <strong className="text-white">{Number(technicals?.rsi?.value ?? technicals?.rsi ?? 0).toFixed(2)}</strong>
                </div>
                <div className="bg-slate-900 p-2 rounded">
                  <span className="text-slate-400">Trend:</span>{' '}
                  <strong className="text-emerald-300">{String(technicals?.signal || technicals?.trend || 'neutral')}</strong>
                </div>
                <div className="bg-slate-900 p-2 rounded">
                  <span className="text-slate-400">MACD:</span>{' '}
                  <strong className="text-white">{Number(technicals?.macd?.macd ?? technicals?.macd ?? 0).toFixed(4)}</strong>
                </div>
                <div className="bg-slate-900 p-2 rounded">
                  <span className="text-slate-400">SMA 20:</span>{' '}
                  <strong className="text-white">{Number(technicals?.sma20 ?? technicals?.movingAverages?.sma20 ?? 0).toFixed(4)}</strong>
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400">Technical indicators unavailable for this pair/venue.</p>
            )}
          </div>

          <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-4 space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-blue-400" /> Symbol Universe Registry
            </h3>
            {metadata ? (
              <div className="text-xs space-y-1.5">
                <div>
                  <span className="text-slate-400">Name:</span>{' '}
                  <strong className="text-white">{metadata.name || baseSymbol}</strong>
                </div>
                {Array.isArray(metadata.chains) && (
                  <div className="flex flex-wrap gap-1 pt-1">
                    {metadata.chains.map((c: string) => (
                      <span key={c} className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[11px]">
                        {c}
                      </span>
                    ))}
                  </div>
                )}
                {metadata.description && <p className="text-slate-400 pt-1">{metadata.description}</p>}
              </div>
            ) : (
              <p className="text-xs text-slate-400">No Symbol Universe registry entry found for {baseSymbol}.</p>
            )}
          </div>
        </div>

        {/* Multi-Chain DEX Liquidity Pools */}
        <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Multi-Chain DEX Liquidity Pools ({dexPairs.length})
            </h3>
            <select
              value={dexChain}
              onChange={(e) => setDexChain(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-2 py-1 text-xs"
            >
              {SUPPORTED_CHAINS.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          {dexPairs.length === 0 ? (
            <p className="text-xs text-slate-400">No DEX pools found for {baseSymbol} on {dexChain}.</p>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {dexPairs.map((p: any) => (
                <div
                  key={`${p.chainId}-${p.pairAddress}`}
                  className="bg-slate-900 border border-slate-800 rounded-lg p-3 flex flex-wrap justify-between items-center text-xs gap-2"
                >
                  <div>
                    <span className="font-bold text-white">
                      {p.baseToken?.symbol}/{p.quoteToken?.symbol}
                    </span>
                    <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-800 text-blue-300 uppercase text-[10px]">
                      {p.chainId}
                    </span>
                    <span className="ml-1.5 text-slate-400">{p.dexId}</span>
                  </div>
                  <div className="flex items-center gap-4 text-right">
                    <div>
                      <div className="text-white font-semibold">${Number(p.priceUsd ?? 0).toFixed(4)}</div>
                      <div className={Number(p.priceChange?.h24 ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                        {Number(p.priceChange?.h24 ?? 0) >= 0 ? '+' : ''}
                        {Number(p.priceChange?.h24 ?? 0).toFixed(2)}% (24h)
                      </div>
                    </div>
                    <div className="text-slate-400">
                      <div>Liq: ${Number(p.liquidity?.usd ?? 0).toLocaleString()}</div>
                      <div>Vol: ${Number(p.volume?.h24 ?? 0).toLocaleString()}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
