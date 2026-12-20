import React, { useEffect, useState } from 'react';
import { Bot, Play, Pause, Square, FlaskConical, Wrench, Store, Activity, Shield, Download } from 'lucide-react';
import * as yukiApi from '@/api/yukiApi';
import VisualStrategyBuilder from './VisualStrategyBuilder';
import StrategyMarketplace from './StrategyMarketplace';

type StrategySubTab = 'bots' | 'builder' | 'marketplace' | 'datasets';

const DATASET_CHAINS = [
  { id: 'celo', label: 'Celo' },
  { id: 'base', label: 'Base' },
  { id: 'ethereum', label: 'Ethereum' },
  { id: 'arbitrum', label: 'Arbitrum' },
  { id: 'optimism', label: 'Optimism' },
  { id: 'polygon', label: 'Polygon' },
  { id: 'bsc', label: 'BSC' },
  { id: 'avalanche', label: 'Avalanche' },
  { id: 'solana', label: 'Solana' },
  { id: 'robinhood', label: 'Robinhood Chain' },
] as const;

export default function StrategiesHub({ onSwitchToRebalance }: { onSwitchToRebalance?: () => void }) {
  const [subTab, setSubTab] = useState<StrategySubTab>('bots');
  const [strategies, setStrategies] = useState<any[]>([]);
  const [executions, setExecutions] = useState<any[]>([]);
  const [exchanges, setExchanges] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Deploy form state
  const [deployTargetId, setDeployTargetId] = useState<string | null>(null);
  const [deployPair, setDeployPair] = useState('CELO/USDC');
  const [deployCredId, setDeployCredId] = useState('');
  const [deployMaxOrder, setDeployMaxOrder] = useState('100');
  const [deployLive, setDeployLive] = useState(false);
  const [deploying, setDeploying] = useState(false);

  // Backtest state
  const [backtestStatus, setBacktestStatus] = useState<{ jobId: string; status: string; metrics?: any } | null>(null);
  const [signalsPreview, setSignalsPreview] = useState<{ strategyName: string; signals: any[] } | null>(null);

  // Dataset export state
  const [dsSymbol, setDsSymbol] = useState('CELO/USDC');
  const [dsSource, setDsSource] = useState<'cex' | 'dex'>('cex');
  const [dsExchange, setDsExchange] = useState('binance');
  const [dsChain, setDsChain] = useState('base');
  const [dsTimeframe, setDsTimeframe] = useState('1h');
  const [dsLimit, setDsLimit] = useState(500);
  const [dsFormat, setDsFormat] = useState<'json' | 'csv'>('json');
  const [downloadingDs, setDownloadingDs] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [stratRes, execRes, exchRes] = await Promise.allSettled([
        yukiApi.getUserStrategies(),
        yukiApi.getStrategyExecutions(),
        yukiApi.getConnectedExchanges(),
      ]);

      if (stratRes.status === 'fulfilled') {
        const s: any = stratRes.value;
        const list = s?.data?.strategies ?? s?.strategies ?? [];
        setStrategies(Array.isArray(list) ? list : []);
      }
      if (execRes.status === 'fulfilled') {
        const e: any = execRes.value;
        const list = e?.data?.executions ?? e?.executions ?? [];
        setExecutions(Array.isArray(list) ? list : []);
      }
      if (exchRes.status === 'fulfilled') {
        const x: any = exchRes.value;
        const list = Array.isArray(x?.data) ? x.data : Array.isArray(x) ? x : [];
        setExchanges(list);
        if (list[0] && !deployCredId) setDeployCredId(list[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleBacktest = async (strategyId: string) => {
    setStatusMsg(null);
    try {
      const end = new Date().toISOString();
      const start = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
      const job = await yukiApi.backtestStrategy(strategyId, start, end, deployPair, 10000);
      setBacktestStatus({ jobId: job.jobId, status: job.status || 'queued' });
      setStatusMsg(`Freqtrade backtest queued (Job ${job.jobId.slice(0, 8)})`);

      if (job.jobId) {
        const poll = async (attempts = 0) => {
          if (attempts >= 12) return;
          try {
            const res: any = await yukiApi.getStrategyBacktestJobStatus(job.jobId);
            const data = res?.data ?? res;
            setBacktestStatus({ jobId: job.jobId, status: data?.status || 'running', metrics: data?.metrics });
            if (data?.status === 'completed' || data?.status === 'failed') {
              await loadAll();
              return;
            }
          } catch {
            // ignore transient poll error
          }
          setTimeout(() => void poll(attempts + 1), 2500);
        };
        setTimeout(() => void poll(0), 2000);
      }
    } catch (err: any) {
      setStatusMsg(`Backtest failed: ${err?.message || 'Unknown error'}`);
    }
  };

  const handleDeploy = async () => {
    if (!deployTargetId) return;
    setDeploying(true);
    setStatusMsg(null);
    try {
      await yukiApi.deployStrategy(deployTargetId, {
        exchangeConnections: deployCredId ? [deployCredId] : [],
        tradingPair: deployPair,
        enableRealTrading: deployLive,
        maxOrderSize: Number(deployMaxOrder) || undefined,
      });
      setStatusMsg(
        deployLive
          ? `Live CEX bot deployed for ${deployPair} (enforced by CexRiskService & Kill Switch).`
          : `Paper/signal bot deployed for ${deployPair}.`
      );
      setDeployTargetId(null);
      await loadAll();
    } catch (err: any) {
      setStatusMsg(`Deploy failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setDeploying(false);
    }
  };

  const handlePause = async (strategyId: string, executionId: string) => {
    await yukiApi.pauseStrategyExecution(strategyId, executionId);
    await loadAll();
  };

  const handleStop = async (strategyId: string, executionId: string) => {
    await yukiApi.stopStrategyExecution(strategyId, executionId);
    await loadAll();
  };

  const handleViewSignals = async (strategyId: string, strategyName: string) => {
    try {
      const res: any = await yukiApi.getStrategySignals(strategyId);
      const list = res?.data?.signals ?? res?.signals ?? [];
      setSignalsPreview({ strategyName, signals: Array.isArray(list) ? list : [] });
    } catch {
      setSignalsPreview({ strategyName, signals: [] });
    }
  };

  const handleDownloadDataset = async () => {
    setDownloadingDs(true);
    setStatusMsg(null);
    try {
      const url = yukiApi.getDatasetDownloadUrl({
        symbol: dsSymbol,
        timeframe: dsTimeframe,
        limit: dsLimit,
        source: dsSource,
        exchange: dsSource === 'cex' ? dsExchange : undefined,
        chain: dsSource === 'dex' ? dsChain : undefined,
        format: dsFormat,
      });
      const resp = await fetch(url, { credentials: 'include' });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err?.error || `Dataset download failed (${resp.status})`);
      }
      const blob = await resp.blob();
      const dlUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = dlUrl;
      const safeSym = dsSymbol.replace(/[^a-zA-Z0-9_-]/g, '_');
      a.download = `${safeSym}_${dsSource === 'dex' ? dsChain : dsExchange}_${dsTimeframe}.${dsFormat === 'csv' ? 'csv' : 'freqtrade.json'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(dlUrl);
      setStatusMsg(`Downloaded ${dsLimit} ${dsTimeframe} candles for ${dsSymbol} (${dsFormat.toUpperCase()}).`);
    } catch (err: any) {
      setStatusMsg(`Dataset download error: ${err?.message || 'Unknown error'}`);
    } finally {
      setDownloadingDs(false);
    }
  };

  return (
    <div className="space-y-4 text-white">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="flex gap-2">
          {[
            { id: 'bots' as const, label: 'My Strategies & Bots', icon: Bot },
            { id: 'builder' as const, label: 'Visual Strategy Builder', icon: Wrench },
            { id: 'marketplace' as const, label: 'Marketplace (Copy / Publish)', icon: Store },
            { id: 'datasets' as const, label: 'Datasets (Backtest Data)', icon: Download },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => {
                  setSubTab(t.id);
                  if (t.id === 'bots') void loadAll();
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 ${
                  subTab === t.id ? 'bg-blue-600 text-white' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                <Icon className="h-3.5 w-3.5" /> {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <Shield className="h-3.5 w-3.5 text-emerald-400" />
          <span>Allowed: CEX Bots (API-key + Risk Gate) • Freqtrade Backtests • Non-Custodial DEX Rebalance</span>
        </div>
      </div>

      {statusMsg && (
        <div className="text-xs px-3 py-2 rounded-lg bg-slate-800 border border-blue-500/40 text-blue-200">
          {statusMsg}
        </div>
      )}

      {subTab === 'bots' && (
        <div className="space-y-5">
          {/* Strategy Execution Rules Banner */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-3">
              <strong className="text-emerald-300">CEX Automated Bots</strong>
              <p className="text-slate-400 mt-1">
                RSI, Momentum, Mean-Reversion, Grid & DCA bots run via <code>YukiStrategyRunner</code> on your connected CEX credentials.
              </p>
            </div>
            <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-3">
              <strong className="text-blue-300">Freqtrade Backtesting</strong>
              <p className="text-slate-400 mt-1">
                Run historical backtests via <code>StrategyJobWorker</code> before enabling live capital.
              </p>
            </div>
            <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-3 flex flex-col justify-between">
              <div>
                <strong className="text-amber-300">DEX Non-Custodial Strategies</strong>
                <p className="text-slate-400 mt-1">
                  DEX allocations prepare unsigned wallet-signed intents instead of unattended server signing.
                </p>
              </div>
              {onSwitchToRebalance && (
                <button onClick={onSwitchToRebalance} className="text-left text-blue-400 underline mt-1">
                  Open Non-Custodial Rebalance →
                </button>
              )}
            </div>
          </div>

          {/* Backtest Job Status */}
          {backtestStatus && (
            <div className="bg-slate-800 border border-blue-500/40 rounded-xl p-3 text-xs flex flex-wrap justify-between items-center gap-2">
              <div>
                <strong>Freqtrade Backtest ({backtestStatus.jobId.slice(0, 8)}):</strong>{' '}
                <span className="uppercase text-blue-300">{backtestStatus.status}</span>
              </div>
              {backtestStatus.metrics && (
                <div className="text-slate-300">
                  Return: {Number(backtestStatus.metrics.totalReturn ?? 0).toFixed(2)}% • Win Rate:{' '}
                  {Number(backtestStatus.metrics.winRate ?? 0).toFixed(1)}%
                </div>
              )}
            </div>
          )}

          {/* Active & Paused Bot Executions */}
          <div className="bg-slate-800/60 border border-slate-700 rounded-xl p-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Active & Recent Bot Executions ({executions.length})
            </h3>
            {executions.length === 0 ? (
              <p className="text-xs text-slate-400">No bots deployed yet. Deploy one of your strategies below.</p>
            ) : (
              <div className="space-y-2">
                {executions.map((ex) => (
                  <div key={ex.id} className="bg-slate-900 border border-slate-800 rounded-lg p-3 flex flex-wrap justify-between items-center gap-2 text-xs">
                    <div>
                      <span className="font-bold text-white">{ex.strategyName}</span>
                      <span className="ml-2 px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                        {ex.deploymentConfig?.tradingPair || 'CELO/USDC'}
                      </span>
                      <span
                        className={`ml-2 px-2 py-0.5 rounded uppercase text-[10px] font-semibold ${
                          ex.status === 'active'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : ex.status === 'paused'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-700 text-slate-300'
                        }`}
                      >
                        {ex.status}
                      </span>
                      <span className="ml-2 text-slate-400">
                        {ex.realTradingEnabled ? 'LIVE CEX' : 'DRY-RUN'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleViewSignals(ex.strategyId, ex.strategyName)}
                        className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
                      >
                        <Activity className="h-3 w-3" /> Signals
                      </button>
                      {ex.status === 'active' && (
                        <button
                          onClick={() => handlePause(ex.strategyId, ex.id)}
                          className="px-2 py-1 rounded bg-amber-600/20 text-amber-300 hover:bg-amber-600/30 flex items-center gap-1"
                        >
                          <Pause className="h-3 w-3" /> Pause
                        </button>
                      )}
                      {(ex.status === 'active' || ex.status === 'paused') && (
                        <button
                          onClick={() => handleStop(ex.strategyId, ex.id)}
                          className="px-2 py-1 rounded bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 flex items-center gap-1"
                        >
                          <Square className="h-3 w-3" /> Stop
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Signals Preview */}
          {signalsPreview && (
            <div className="bg-slate-800 border border-slate-700 rounded-xl p-4 space-y-2 text-xs">
              <div className="flex justify-between items-center">
                <strong>Recent Signals — {signalsPreview.strategyName}</strong>
                <button onClick={() => setSignalsPreview(null)} className="text-slate-400 hover:text-white">Close</button>
              </div>
              {signalsPreview.signals.length === 0 ? (
                <p className="text-slate-400">No signals emitted yet.</p>
              ) : (
                signalsPreview.signals.slice(0, 8).map((sig: any, idx: number) => (
                  <div key={idx} className="bg-slate-900 p-2 rounded flex justify-between">
                    <span>{sig.message || sig.event_type || 'Signal'}</span>
                    <span className="text-slate-400">{sig.created_at ? new Date(sig.created_at).toLocaleTimeString() : ''}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {/* User's Saved & Copied Strategies */}
          <div className="bg-slate-800/60 border border-slate-700 rounded-xl p-4 space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              My Saved & Copied Strategies ({strategies.length})
            </h3>
            {loading ? (
              <p className="text-xs text-slate-400">Loading strategies...</p>
            ) : strategies.length === 0 ? (
              <p className="text-xs text-slate-400">
                No strategies yet. Create one in the Visual Strategy Builder or copy one from the Marketplace.
              </p>
            ) : (
              <div className="space-y-2">
                {strategies.map((s) => (
                  <div key={s.id} className="bg-slate-900 border border-slate-800 rounded-lg p-3 space-y-2">
                    <div className="flex flex-wrap justify-between items-center gap-2">
                      <div>
                        <div className="font-semibold text-sm text-white">{s.name}</div>
                        <div className="text-xs text-slate-400">{s.description || 'Custom YUKI strategy'}</div>
                      </div>
                      <div className="flex items-center gap-2 text-xs">
                        <button
                          onClick={() => handleBacktest(s.id)}
                          className="px-3 py-1.5 rounded bg-slate-800 hover:bg-slate-700 flex items-center gap-1"
                        >
                          <FlaskConical className="h-3.5 w-3.5 text-blue-400" /> Backtest (Freqtrade)
                        </button>
                        <button
                          onClick={() => setDeployTargetId(deployTargetId === s.id ? null : s.id)}
                          className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 font-semibold flex items-center gap-1"
                        >
                          <Play className="h-3.5 w-3.5" /> Deploy Bot
                        </button>
                      </div>
                    </div>

                    {deployTargetId === s.id && (
                      <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 grid grid-cols-1 md:grid-cols-5 gap-2 text-xs items-end">
                        <div>
                          <label className="block text-slate-400 mb-1">CEX Account</label>
                          <select
                            value={deployCredId}
                            onChange={(e) => setDeployCredId(e.target.value)}
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5"
                          >
                            {exchanges.length === 0 && <option value="">No CEX account</option>}
                            {exchanges.map((ex) => (
                              <option key={ex.id} value={ex.id}>{ex.name || ex.exchange}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-slate-400 mb-1">Trading Pair</label>
                          <input
                            value={deployPair}
                            onChange={(e) => setDeployPair(e.target.value)}
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5"
                          />
                        </div>
                        <div>
                          <label className="block text-slate-400 mb-1">Max Order (USD)</label>
                          <input
                            type="number"
                            value={deployMaxOrder}
                            onChange={(e) => setDeployMaxOrder(e.target.value)}
                            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5"
                          />
                        </div>
                        <label className="flex items-center gap-2 py-1.5 text-slate-300">
                          <input
                            type="checkbox"
                            checked={deployLive}
                            onChange={(e) => setDeployLive(e.target.checked)}
                          />
                          Live CEX Trading
                        </label>
                        <button
                          onClick={handleDeploy}
                          disabled={deploying || !deployCredId}
                          className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 font-semibold disabled:opacity-50"
                        >
                          {deploying ? 'Deploying...' : 'Launch Bot'}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'builder' && <VisualStrategyBuilder />}
      {subTab === 'marketplace' && <StrategyMarketplace />}
      {subTab === 'datasets' && (
        <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-5 space-y-4 text-xs">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Download className="h-4 w-4 text-blue-400" /> Historical Price Dataset Downloader
            </h3>
            <p className="text-slate-400 mt-1">
              Export OHLCV datasets from CEXs or multi-chain DEXs (including Base, Celo, Ethereum, Arbitrum, and upcoming chains like Robinhood Chain) in Freqtrade JSON or CSV format for backtesting.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block text-slate-400 mb-1">Trading Pair / Symbol</label>
              <input
                value={dsSymbol}
                onChange={(e) => setDsSymbol(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
                placeholder="CELO/USDC or BTC/USDT"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Data Venue</label>
              <select
                value={dsSource}
                onChange={(e) => setDsSource(e.target.value as 'cex' | 'dex')}
                className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
              >
                <option value="cex">CEX (CCXT)</option>
                <option value="dex">DEX (Multi-Chain)</option>
              </select>
            </div>

            {dsSource === 'cex' ? (
              <div>
                <label className="block text-slate-400 mb-1">Exchange</label>
                <select
                  value={dsExchange}
                  onChange={(e) => setDsExchange(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
                >
                  <option value="binance">Binance</option>
                  <option value="kraken">Kraken</option>
                  <option value="coinbase">Coinbase</option>
                  <option value="bybit">Bybit</option>
                  <option value="okx">OKX</option>
                </select>
              </div>
            ) : (
              <div>
                <label className="block text-slate-400 mb-1">DEX Chain (Extensible)</label>
                <select
                  value={dsChain}
                  onChange={(e) => setDsChain(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
                >
                  {DATASET_CHAINS.map((c) => (
                    <option key={c.id} value={c.id}>{c.label}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="block text-slate-400 mb-1">Timeframe</label>
              <select
                value={dsTimeframe}
                onChange={(e) => setDsTimeframe(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
              >
                {['1m', '5m', '15m', '1h', '4h', '1d'].map((tf) => (
                  <option key={tf} value={tf}>{tf}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Candles (1–1000)</label>
              <input
                type="number"
                min={1}
                max={1000}
                value={dsLimit}
                onChange={(e) => setDsLimit(Number(e.target.value) || 500)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
              />
            </div>

            <div>
              <label className="block text-slate-400 mb-1">Export Format</label>
              <select
                value={dsFormat}
                onChange={(e) => setDsFormat(e.target.value as 'json' | 'csv')}
                className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-white"
              >
                <option value="json">Freqtrade JSON</option>
                <option value="csv">CSV (OHLCV)</option>
              </select>
            </div>
          </div>

          <div className="flex justify-end pt-2">
            <button
              onClick={handleDownloadDataset}
              disabled={downloadingDs || !dsSymbol.trim()}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 font-semibold flex items-center gap-2 disabled:opacity-50"
            >
              <Download className="h-4 w-4" />
              {downloadingDs ? 'Exporting...' : `Download ${dsFormat.toUpperCase()} Dataset`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
