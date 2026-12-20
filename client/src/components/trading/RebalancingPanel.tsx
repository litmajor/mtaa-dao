import React, { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { prepareRebalance } from '@/api/yukiApi';
import { useToast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Slider } from '@/components/ui/slider';
import { AlertCircle, RefreshCw, Shield, CheckCircle2 } from 'lucide-react';

interface AssetAllocation {
  asset: string;
  weight: number;
}

const DEFAULT_ALLOCATIONS: AssetAllocation[] = [
  { asset: 'BTC', weight: 40 },
  { asset: 'XAUT', weight: 30 },
  { asset: 'ETH', weight: 10 },
  { asset: 'SOL', weight: 10 },
  { asset: 'AAVE', weight: 5 },
  { asset: 'LINK', weight: 5 },
];

export default function RebalancingPanel() {
  const { toast } = useToast();
  const [strategyId, setStrategyId] = useState<string>('');
  const [chain, setChain] = useState<string>('celo');
  const [portfolioUsd, setPortfolioUsd] = useState<number>(1000);
  const [allocations, setAllocations] = useState<AssetAllocation[]>(DEFAULT_ALLOCATIONS);
  const [maxSlippage, setMaxSlippage] = useState<number>(1.0);
  const [preparedIntents, setPreparedIntents] = useState<any[]>([]);

  const totalWeight = allocations.reduce((sum, item) => sum + item.weight, 0);

  const rebalanceMutation = useMutation({
    mutationFn: async () => {
      if (!strategyId.trim()) {
        throw new Error('Enter a valid Strategy ID you own to prepare a rebalance');
      }
      const orders = allocations
        .filter((a) => a.weight > 0)
        .map((a) => {
          const amountUsd = Number(((portfolioUsd * a.weight) / 100).toFixed(2));
          return {
            asset: a.asset,
            action: 'buy' as const,
            amount: amountUsd,
            amountUsd,
            maxSlippagePercent: maxSlippage,
          };
        });
      return prepareRebalance(strategyId.trim(), orders, chain, maxSlippage);
    },
    onSuccess: (data: any) => {
      const intents = Array.isArray(data?.preparedIntents) ? data.preparedIntents : [];
      setPreparedIntents(intents);
      toast({
        title: 'Rebalance Intents Prepared',
        description: `Prepared ${intents.length} risk-gated non-custodial swap intent(s).`,
      });
    },
    onError: (err: any) => {
      toast({
        title: 'Rebalance Preparation Failed',
        description: err?.message || 'Failed to prepare portfolio rebalance',
        variant: 'destructive',
      });
    },
  });

  const handleWeightChange = (index: number, val: number) => {
    const updated = [...allocations];
    updated[index].weight = val;
    setAllocations(updated);
  };

  const handleTrigger = () => {
    if (totalWeight !== 100) {
      toast({
        title: 'Invalid Allocations',
        description: `Total allocation must equal 100%. Currently: ${totalWeight}%`,
        variant: 'destructive',
      });
      return;
    }
    rebalanceMutation.mutate();
  };

  return (
    <div className="space-y-6 bg-slate-900 border border-slate-800 p-6 rounded-xl text-white">
      <div className="flex items-center justify-between border-b border-slate-800 pb-4 flex-wrap gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <RefreshCw className="h-5 w-5 text-blue-500" />
            Portfolio Rebalancing (Non-Custodial)
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Risk-gate target allocations against live microstructure & oracle valuations, then sign in your wallet
          </p>
        </div>
        <div className="flex items-center gap-2 bg-slate-800/80 px-3 py-1.5 rounded-lg border border-slate-700">
          <Shield className="h-4 w-4 text-emerald-400" />
          <span className="text-xs text-slate-300">Fail-Closed Risk Gate Active</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-4 bg-slate-800/40 p-5 rounded-xl border border-slate-800">
          <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider mb-2">Target Asset Allocation</h3>

          <div className="space-y-4">
            {allocations.map((item, idx) => (
              <div key={item.asset} className="space-y-1">
                <div className="flex justify-between text-sm">
                  <span className="font-semibold text-slate-200">{item.asset}</span>
                  <span className="text-slate-400">
                    {item.weight}% (${((portfolioUsd * item.weight) / 100).toFixed(0)})
                  </span>
                </div>
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={[item.weight]}
                  onValueChange={(val) => handleWeightChange(idx, val[0])}
                  className="flex-1"
                />
              </div>
            ))}
          </div>

          <div className="pt-4 border-t border-slate-800 flex justify-between items-center">
            <span className="text-sm font-medium text-slate-400">Total Allocation:</span>
            <span className={`text-lg font-bold ${totalWeight === 100 ? 'text-emerald-400' : 'text-rose-400'}`}>
              {totalWeight}% / 100%
            </span>
          </div>
        </div>

        <div className="space-y-4 flex flex-col justify-between">
          <div className="bg-slate-800/40 p-5 rounded-xl border border-slate-800 space-y-4">
            <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">Preparation Settings</h3>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Strategy ID</label>
              <Input
                type="text"
                placeholder="UUID of strategy you own"
                value={strategyId}
                onChange={(e) => setStrategyId(e.target.value)}
                className="bg-slate-950 border-slate-800 text-white"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Target Chain</label>
                <select
                  value={chain}
                  onChange={(e) => setChain(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-md px-3 py-2 text-sm text-white"
                >
                  <option value="celo">Celo</option>
                  <option value="ethereum">Ethereum</option>
                  <option value="polygon">Polygon</option>
                  <option value="arbitrum">Arbitrum</option>
                  <option value="optimism">Optimism</option>
                  <option value="bsc">BSC</option>
                </select>
              </div>
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Rebalance Size (USD)</label>
                <Input
                  type="number"
                  min="10"
                  value={portfolioUsd}
                  onChange={(e) => setPortfolioUsd(Number(e.target.value) || 0)}
                  className="bg-slate-950 border-slate-800 text-white"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Max Price Slippage (%)</label>
              <Input
                type="number"
                step="0.1"
                min="0.1"
                max="10"
                value={maxSlippage}
                onChange={(e) => setMaxSlippage(parseFloat(e.target.value) || 0.5)}
                className="bg-slate-950 border-slate-800 text-white"
              />
            </div>

            <div className="bg-slate-900/50 p-3 rounded-lg border border-slate-800/80 flex gap-3 text-xs text-slate-400">
              <AlertCircle className="h-5 w-5 text-amber-500 shrink-0" />
              <p>
                Simulated custodial rebalancing is disabled. This prepares verified, risk-checked swap intents for non-custodial wallet execution.
              </p>
            </div>
          </div>

          <Button
            onClick={handleTrigger}
            disabled={totalWeight !== 100 || rebalanceMutation.isPending}
            className="w-full bg-blue-600 hover:bg-blue-500 py-6 text-base font-bold shadow-lg shadow-blue-900/20"
          >
            {rebalanceMutation.isPending ? 'Preparing Intents...' : 'Prepare Non-Custodial Rebalance'}
          </Button>
        </div>
      </div>

      {preparedIntents.length > 0 && (
        <div className="bg-slate-800/60 border border-emerald-500/30 rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-emerald-400 font-semibold text-sm">
            <CheckCircle2 className="h-4 w-4" />
            Prepared Rebalance Swap Intents ({preparedIntents.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {preparedIntents.map((intent) => (
              <div key={intent.step} className="bg-slate-900 border border-slate-700 rounded-lg p-3 text-xs flex justify-between items-center">
                <div>
                  <span className="font-bold text-white">#{intent.step} {intent.action.toUpperCase()} {intent.asset}</span>
                  <div className="text-slate-400">Ref Price: ${Number(intent.referencePriceUsd).toFixed(2)} • Max Slippage: {intent.maxSlippagePercent}%</div>
                </div>
                <span className="font-semibold text-blue-400">${intent.amountUsd}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
