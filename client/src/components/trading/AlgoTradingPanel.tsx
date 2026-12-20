import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { Play, TrendingUp, Clock, Settings2, Trash2 } from 'lucide-react';
import {
  createTwapOrder,
  listAlgoOrders,
  cancelAlgoOrder,
  getConnectedExchanges,
} from '@/api/yukiApi';

export default function AlgoTradingPanel() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [asset, setAsset] = useState('BTC/USDT');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('1.5');
  const [duration, setDuration] = useState('60');
  const [chunks, setChunks] = useState('6');
  const [credentialId, setCredentialId] = useState<string>('auto');

  const { data: exchanges = [] } = useQuery({
    queryKey: ['yukiConnectedExchanges'],
    queryFn: async () => {
      const res: any = await getConnectedExchanges();
      return Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
    },
  });

  const { data: activeOrders = [], isLoading: loadingOrders } = useQuery({
    queryKey: ['yukiAlgoOrders'],
    queryFn: async () => {
      const res: any = await listAlgoOrders();
      return Array.isArray(res?.orders) ? res.orders : Array.isArray(res?.data) ? res.data : [];
    },
    refetchInterval: 15_000,
  });

  const startAlgoMutation = useMutation({
    mutationFn: async () => {
      const selectedCred = exchanges.find((ex: any) => ex.id === credentialId);
      return createTwapOrder({
        symbol: asset,
        side,
        amount: parseFloat(amount),
        durationMinutes: parseFloat(duration),
        chunks: parseInt(chunks, 10),
        credentialId: credentialId !== 'auto' ? credentialId : undefined,
        exchange: selectedCred?.name?.toLowerCase() || selectedCred?.exchange?.toLowerCase(),
      });
    },
    onSuccess: (data: any) => {
      toast({
        title: 'TWAP Order Scheduled',
        description: `Scheduled ${chunks} slices (${data?.parentId?.slice(0, 8) || 'active'}). Worker executes chunks automatically.`,
      });
      queryClient.invalidateQueries({ queryKey: ['yukiAlgoOrders'] });
    },
    onError: (err: any) => {
      toast({
        title: 'Algo Placement Failed',
        description: err?.message || 'Failed to schedule TWAP order',
        variant: 'destructive',
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: async (orderId: string) => cancelAlgoOrder(orderId),
    onSuccess: () => {
      toast({ title: 'Algo Slice Canceled' });
      queryClient.invalidateQueries({ queryKey: ['yukiAlgoOrders'] });
    },
    onError: (err: any) => {
      toast({
        title: 'Cancel Failed',
        description: err?.message || 'Could not cancel scheduled algo job',
        variant: 'destructive',
      });
    },
  });

  const handleStart = () => {
    if (!amount || parseFloat(amount) <= 0) return;
    startAlgoMutation.mutate();
  };

  return (
    <div className="space-y-6 bg-slate-900 border border-slate-800 p-6 rounded-xl text-white">
      <div className="flex items-center justify-between border-b border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-blue-500" />
            Algorithmic Trading (TWAP)
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Split block orders across time windows; executed by YukiAlgoWorker via your CEX credentials & risk policy
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Target Asset Pair</label>
            <Select value={asset} onValueChange={setAsset}>
              <SelectTrigger className="bg-slate-950 border-slate-800 text-white">
                <SelectValue placeholder="Select asset pair" />
              </SelectTrigger>
              <SelectContent className="bg-slate-950 border-slate-800 text-white">
                <SelectItem value="BTC/USDT">BTC/USDT</SelectItem>
                <SelectItem value="ETH/USDT">ETH/USDT</SelectItem>
                <SelectItem value="CELO/USDC">CELO/USDC</SelectItem>
                <SelectItem value="SOL/USDT">SOL/USDT</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Connected Exchange Account</label>
            <Select value={credentialId} onValueChange={setCredentialId}>
              <SelectTrigger className="bg-slate-950 border-slate-800 text-white">
                <SelectValue placeholder="Default active credential" />
              </SelectTrigger>
              <SelectContent className="bg-slate-950 border-slate-800 text-white">
                <SelectItem value="auto">Auto (Latest Active Credential)</SelectItem>
                {exchanges.map((ex: any) => (
                  <SelectItem key={ex.id} value={ex.id}>
                    {ex.name || ex.exchange} ({ex.label || ex.id.slice(0, 8)})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Side</label>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant={side === 'buy' ? 'default' : 'outline'}
                  onClick={() => setSide('buy')}
                  className={`py-5 font-semibold ${side === 'buy' ? 'bg-emerald-600 hover:bg-emerald-500' : 'border-slate-800 hover:bg-slate-800/40 text-slate-300'}`}
                >
                  BUY
                </Button>
                <Button
                  variant={side === 'sell' ? 'default' : 'outline'}
                  onClick={() => setSide('sell')}
                  className={`py-5 font-semibold ${side === 'sell' ? 'bg-rose-600 hover:bg-rose-500' : 'border-slate-800 hover:bg-slate-800/40 text-slate-300'}`}
                >
                  SELL
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Total Amount</label>
              <Input
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="bg-slate-950 border-slate-800 text-white py-5"
                placeholder="0.0"
              />
            </div>
          </div>
        </div>

        <div className="space-y-4 bg-slate-800/40 p-5 rounded-xl border border-slate-800">
          <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider flex items-center gap-2 mb-2">
            <Settings2 className="h-4 w-4 text-slate-400" />
            Execution Slicing Settings
          </h3>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Duration (Minutes)</label>
              <Input
                type="number"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                className="bg-slate-950 border-slate-800 text-white"
              />
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider">Slices/Chunks</label>
              <Input
                type="number"
                value={chunks}
                onChange={(e) => setChunks(e.target.value)}
                className="bg-slate-950 border-slate-800 text-white"
              />
            </div>
          </div>

          <div className="bg-slate-900/60 p-4 rounded-lg flex items-start gap-3 text-xs text-slate-400 mt-2">
            <Clock className="h-4 w-4 text-blue-400 shrink-0 mt-0.5" />
            <div>
              <span className="font-semibold text-slate-300">Slice Execution Estimate:</span>
              <p className="mt-1">
                Executing {amount ? (parseFloat(amount) / Math.max(1, parseInt(chunks || '1', 10))).toFixed(4) : '0.0'} {asset.split('/')[0]} every{' '}
                {duration ? (parseFloat(duration) / Math.max(1, parseInt(chunks || '1', 10))).toFixed(1) : '0.0'} minutes.
              </p>
            </div>
          </div>
        </div>
      </div>

      <div className="flex justify-end pt-4 border-t border-slate-800">
        <Button
          onClick={handleStart}
          disabled={startAlgoMutation.isPending}
          className="bg-blue-600 hover:bg-blue-500 font-bold px-8 py-6 rounded-lg text-base flex items-center gap-2"
        >
          <Play className="h-5 w-5 fill-current" />
          {startAlgoMutation.isPending ? 'Scheduling TWAP...' : 'Launch TWAP Execution'}
        </Button>
      </div>

      {/* Scheduled TWAP Jobs */}
      <div className="pt-4 border-t border-slate-800 space-y-3">
        <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
          Scheduled & Running Algo Slices ({activeOrders.length})
        </h3>
        {loadingOrders ? (
          <p className="text-xs text-slate-400">Loading scheduled jobs...</p>
        ) : activeOrders.length === 0 ? (
          <p className="text-xs text-slate-500">No active TWAP slices scheduled.</p>
        ) : (
          <div className="space-y-2 max-h-60 overflow-y-auto">
            {activeOrders.map((job: any) => (
              <div key={job.id} className="bg-slate-800/70 border border-slate-700 rounded-lg p-3 flex items-center justify-between text-xs">
                <div>
                  <span className={`font-bold mr-2 ${job.side === 'buy' ? 'text-emerald-400' : 'text-rose-400'}`}>
                    {String(job.side).toUpperCase()}
                  </span>
                  <span className="font-semibold text-white">{job.amount} {job.symbol}</span>
                  <span className="text-slate-400 ml-2">
                    ({job.status}) • Run at {new Date(job.executeAt).toLocaleTimeString()}
                  </span>
                </div>
                {job.status === 'scheduled' && (
                  <button
                    onClick={() => cancelMutation.mutate(job.id)}
                    disabled={cancelMutation.isPending}
                    className="text-rose-400 hover:text-rose-300 flex items-center gap-1 px-2 py-1 rounded bg-rose-500/10"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Cancel
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
