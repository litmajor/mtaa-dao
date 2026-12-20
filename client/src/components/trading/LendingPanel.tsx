import React, { useEffect, useState } from 'react';
import { Landmark, ShieldCheck, RefreshCw } from 'lucide-react';
import * as yukiApi from '@/api/yukiApi';

export default function LendingPanel() {
  const [chain, setChain] = useState('all');
  const [protocol, setProtocol] = useState('all');
  const [markets, setMarkets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedMarket, setSelectedMarket] = useState<any>(null);
  const [action, setAction] = useState<'supply' | 'withdraw' | 'borrow' | 'repay'>('supply');
  const [amount, setAmount] = useState('100');
  const [userAddress, setUserAddress] = useState('');
  const [preparedTx, setPreparedTx] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const loadMarkets = async () => {
    setLoading(true);
    try {
      const res: any = await yukiApi.getLendingMarkets(chain, protocol);
      const list = res?.data?.markets ?? res?.markets ?? [];
      setMarkets(Array.isArray(list) ? list : []);
    } catch {
      setMarkets([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMarkets();
  }, [chain, protocol]);

  const handlePrepare = async () => {
    if (!selectedMarket) return;
    setError(null);
    setPreparedTx(null);
    try {
      const res: any = await yukiApi.prepareLendingAction({
        protocol: selectedMarket.protocol,
        chain: selectedMarket.chain,
        action,
        assetAddress: selectedMarket.tokenAddress,
        poolOrVaultAddress: selectedMarket.vaultOrPoolAddress,
        amount,
        decimals: selectedMarket.decimals ?? 6,
        userAddress,
      });
      setPreparedTx(res?.data ?? res);
    } catch (err: any) {
      setError(err?.message || 'Failed to prepare lending transaction');
    }
  };

  return (
    <div className="space-y-4 text-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
        <div>
          <h3 className="text-base font-bold flex items-center gap-2">
            <Landmark className="h-4 w-4 text-emerald-400" />
            Explore Multi-Chain Lending & Yield Vaults
          </h3>
          <p className="text-xs text-slate-400">
            Non-custodial Aave V3, Moola (Celo), Morpho Blue & Euler V2 markets across Base, Celo, Ethereum, Arbitrum, Optimism & Polygon
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <select value={chain} onChange={(e) => setChain(e.target.value)} className="bg-slate-800 border border-slate-700 rounded px-2.5 py-1.5">
            <option value="all">All Chains</option>
            <option value="base">Base</option>
            <option value="celo">Celo</option>
            <option value="ethereum">Ethereum</option>
            <option value="arbitrum">Arbitrum</option>
            <option value="optimism">Optimism</option>
            <option value="polygon">Polygon</option>
            <option value="tron">TRON</option>
          </select>
          <select value={protocol} onChange={(e) => setProtocol(e.target.value)} className="bg-slate-800 border border-slate-700 rounded px-2.5 py-1.5">
            <option value="all">All Protocols</option>
            <option value="aave_v3">Aave V3</option>
            <option value="morpho_blue">Morpho Blue</option>
            <option value="euler_v2">Euler V2</option>
            <option value="moola">Moola (Celo)</option>
            <option value="justlend">JustLend (TRON)</option>
          </select>
          <button onClick={loadMarkets} className="px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 flex items-center gap-1">
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-slate-400">Loading lending markets...</p>
      ) : markets.length === 0 ? (
        <p className="text-xs text-slate-400">No lending markets matched your filter.</p>
      ) : (
        <div className="space-y-2 max-h-80 overflow-y-auto">
          {markets.map((m) => (
            <div
              key={m.id}
              className="bg-slate-800/70 border border-slate-700 rounded-lg p-3 flex flex-wrap justify-between items-center gap-2 text-xs"
            >
              <div>
                <div className="font-bold text-white">
                  {m.asset} <span className="ml-1.5 px-1.5 py-0.5 rounded bg-slate-900 text-blue-300 uppercase text-[10px]">{m.chain}</span>
                </div>
                <div className="text-slate-400">{m.protocolName}</div>
              </div>
              <div className="flex items-center gap-4">
                <div className="text-right">
                  <div className="text-emerald-400 font-semibold">Supply: {m.supplyApyPct}%</div>
                  <div className="text-amber-300">Borrow: {m.borrowApyPct}%</div>
                </div>
                <button
                  onClick={() => {
                    setSelectedMarket(m);
                    setPreparedTx(null);
                    setError(null);
                  }}
                  className="px-3 py-1.5 rounded bg-blue-600 hover:bg-blue-500 font-semibold"
                >
                  Prepare Tx
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {selectedMarket && (
        <div className="bg-slate-800 border border-blue-500/40 rounded-xl p-4 space-y-3 text-xs">
          <div className="flex justify-between items-center">
            <strong className="text-white flex items-center gap-1.5">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              Prepare {selectedMarket.protocolName} — {selectedMarket.asset} ({selectedMarket.chain})
            </strong>
            <button onClick={() => setSelectedMarket(null)} className="text-slate-400 hover:text-white">Close</button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
            <select value={action} onChange={(e) => setAction(e.target.value as any)} className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5">
              <option value="supply">Supply / Deposit</option>
              <option value="withdraw">Withdraw</option>
              <option value="borrow">Borrow</option>
              <option value="repay">Repay</option>
            </select>
            <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5" />
            <input value={userAddress} onChange={(e) => setUserAddress(e.target.value)} placeholder="Your EVM Wallet 0x..." className="bg-slate-900 border border-slate-700 rounded px-2.5 py-1.5 md:col-span-2" />
          </div>
          <button onClick={handlePrepare} className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 font-semibold">
            Build Unsigned Approve + {action.toUpperCase()} Tx
          </button>
          {error && <p className="text-rose-400">{error}</p>}
          {preparedTx?.transactions && (
            <pre className="bg-slate-950 border border-slate-800 rounded p-2 text-[11px] text-emerald-300 overflow-x-auto">
              {JSON.stringify(preparedTx, null, 2)}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
