//This component is a @ssa-v2-violation, in that new stateful ui, i plan to have zero business logic in ui rendering, and state drives features, so this component is purely presentational, and all logic for fetching/managing pools will be in the store and hooks. This is a temporary exception to the pattern to get the v1 pool listing page up, but the goal is to move all logic out of this file and into the store/hooks as we build out features.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader2, TrendingUp, Wallet, PieChart, Plus, ArrowUpRight, Crown, AlertTriangle, RefreshCw, Lock, Users, Zap } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { useWallet } from '@/hooks/useWallet';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { authClient } from '@/utils/authClient';
import Shell from '../components/ui/shell';
import { Grid } from '../components/ui/grid';

interface InvestmentPool {
  id: string;
  name: string;
  symbol: string;
  description: string;
  totalValueLocked: string;
  shareTokenSupply: string;
  sharePrice: string;
  performanceFee: number;
  minimumInvestment: string;
  createdAt: string;
  // Web3 fields
  poolAddress?: string;
  tokenAddress?: string;
  chainId?: number;
  members?: number;
  apy?: string;
}

export default function InvestmentPools() {
  const { address: wagmiAddress, isConnected: wagmiConnected, chainId: wagmiChainId } = useAccount();
  const {
    address: walletAddress,
    isConnected: walletConnected,
    chainId: walletChainId,
    connectMetaMask,
    connectValora,
    connectMiniPay,
    connectInternalWallet,
    isLoading: isConnecting,
  } = useWallet();
  const address = wagmiAddress || walletAddress || '';
  const isConnected = Boolean(wagmiConnected || walletConnected);
  const chainId = wagmiChainId || walletChainId || 42220;
  const [filter, setFilter] = useState<'all' | 'my' | 'joined'>('all');
  const [showWalletConnect, setShowWalletConnect] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['/api/investment-pools', { chainId, userAddress: address }],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (chainId) params.append('chainId', chainId.toString());
      if (address) params.append('userAddress', address);
      return authClient.get(`/api/investment-pools?${params.toString()}`);
    },
    enabled: true,
  });

  return (
    <Shell
      brand={<h1 className="text-3xl sm:text-4xl font-bold text-white mb-1">💰 Investment Pools</h1>}
    >
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-4 sm:p-8">
        <div className="max-w-7xl mx-auto">
        {/* Header with Wallet Status */}
        <div className="mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl sm:text-4xl font-bold text-white mb-2">💰 Investment Pools</h1>
            <p className="text-slate-300 text-base sm:text-lg">
              Pool assets with your community on-chain. Transparent, non-custodial, and DAO-ready.
            </p>
          </div>
          {isConnected ? (
            <div className="text-left sm:text-right">
              <Badge className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 mb-2 inline-flex items-center gap-2">
                <Lock className="w-3 h-3" />
                Wallet Connected
              </Badge>
              <p className="text-slate-300 text-sm font-mono mb-1">{address.slice(0, 6)}...{address.slice(-4)}</p>
              <Badge className="bg-slate-800 text-slate-200 border border-slate-700">Chain ID: {chainId}</Badge>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                onClick={() => void connectInternalWallet()}
                disabled={isConnecting}
                className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
              >
                🔐 Use Mtaa Wallet
              </Button>
              <Button
                variant="outline"
                onClick={connectMetaMask}
                disabled={isConnecting}
                className="border-slate-700 text-slate-200 hover:bg-slate-800"
              >
                🦊 MetaMask
              </Button>
              <Link to="/wallet-setup">
                <Button variant="outline" className="border-orange-500/40 text-orange-300 hover:bg-orange-500/10">
                  + Create Wallet
                </Button>
              </Link>
            </div>
          )}
        </div>

        {/* Info Banner - Web3 Features */}
        <Card className="mb-8 bg-gradient-to-r from-purple-500/20 to-blue-500/20 border-purple-500/50">
          <CardContent className="pt-6">
            <div className="flex items-start gap-4">
              <Zap className="w-12 h-12 text-purple-400 flex-shrink-0" />
              <div>
                <h3 className="text-xl font-bold text-white mb-3">
                  On-Chain Investment Pools
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="bg-white/10 rounded-lg p-3 flex items-center gap-2">
                    <Lock className="w-5 h-5 text-emerald-400" />
                    <div>
                      <div className="text-sm text-white/70">Smart Contracts</div>
                      <div className="font-bold text-white">Self-Custody</div>
                    </div>
                  </div>
                  <div className="bg-white/10 rounded-lg p-3 flex items-center gap-2">
                    <Users className="w-5 h-5 text-blue-400" />
                    <div>
                      <div className="text-sm text-white/70">Pooled Capital</div>
                      <div className="font-bold text-white">Group Investments</div>
                    </div>
                  </div>
                  <div className="bg-white/10 rounded-lg p-3 flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-yellow-400" />
                    <div>
                      <div className="text-sm text-white/70">Share Tokens</div>
                      <div className="font-bold text-white">Transparent Returns</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Filter Tabs */}
        <div className="flex gap-2 mb-8">
          {[
            { value: 'all' as const, label: 'All Pools', icon: PieChart },
            { value: 'joined' as const, label: 'Joined Pools', icon: Users },
            { value: 'my' as const, label: 'My Pools', icon: Lock },
          ].map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              onClick={() => setFilter(value)}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg font-medium transition-all ${
                filter === value
                  ? 'bg-purple-600 text-white'
                  : 'bg-white/10 text-white/70 hover:bg-white/20'
              }`}
            >
              <Icon className="w-4 h-4" />
              {label}
            </button>
          ))}
        </div>

        {/* Pools Grid */}
        {isLoading ? (
          <div className="flex justify-center items-center py-20">
            <Loader2 className="w-8 h-8 animate-spin text-purple-400" />
          </div>
        ) : error ? (
          <Card className="bg-red-500/20 border-red-500/50">
            <CardContent className="py-12 text-center">
              <AlertTriangle className="w-16 h-16 text-red-400 mx-auto mb-4" />
              <h3 className="text-xl font-bold text-white mb-2">Error Loading Pools</h3>
              <p className="text-white/70 mb-6">{(error as Error).message}</p>
              <Button variant="outline" className="border-white/30">
                <RefreshCw className="w-4 h-4 mr-2" />
                Try Again
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {data?.pools?.map((pool: InvestmentPool) => (
              <PoolCard key={pool.id} pool={pool} />
            ))}
          </div>
        )}

        {/* Empty State */}
        {!isLoading && (!data?.pools || data.pools.length === 0) && (
          <Card className="bg-white/10 border-white/20">
            <CardContent className="py-12 text-center max-w-2xl mx-auto">
              <Lock className="w-16 h-16 text-purple-400 mx-auto mb-4" />
              <h3 className="text-2xl font-bold text-white mb-3">No On-Chain Pools Yet</h3>
              <p className="text-white/70 mb-2">
                You haven't joined or created any investment pools yet. 
              </p>
              <p className="text-white/60 text-sm mb-6 font-mono">
                Connected: {address?.slice(0, 6)}...{address?.slice(-4)}
              </p>
              <div className="bg-white/5 rounded-lg p-6 mb-6 border border-white/10">
                <p className="text-white/80 mb-4">
                  Investment pools allow you and your friends to pool capital on-chain. Each participant receives share tokens representing their stake.
                </p>
                <ul className="text-white/70 text-sm space-y-2 text-left">
                  <li>✓ Pool assets are held in audited smart contracts</li>
                  <li>✓ You control your share tokens directly from your wallet</li>
                  <li>✓ Transparent, immutable transaction history on-chain</li>
                  <li>✓ Decentralized governance for pool management</li>
                </ul>
              </div>
              <div className="flex gap-3 justify-center">
                <Button className="bg-purple-600 hover:bg-purple-700">
                  <Plus className="w-4 h-4 mr-2" />
                  Create Pool
                </Button>
                <Button variant="outline" className="border-white/30">
                  Browse Pools
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
    </Shell>
  );
}

function PoolCard({ pool }: { pool: InvestmentPool }) {
  const tvl = Number(pool.totalValueLocked);
  const sharePrice = Number(pool.sharePrice);
  const minInvestment = Number(pool.minimumInvestment);
  const apy = pool.apy ? parseFloat(pool.apy) : 8.5;
  const members = pool.members || 0;

  return (
    <Link to={`/investment-pools/${pool.id}`}>
      <Card className="bg-white/10 border-white/20 hover:bg-white/15 transition-all hover:scale-105 cursor-pointer h-full">
        <CardHeader>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <CardTitle className="text-white text-xl flex items-center gap-2">
                {pool.name}
                {pool.poolAddress && (
                  <Lock className="w-4 h-4 text-emerald-400" aria-label="On-Chain Pool" />
                )}
              </CardTitle>
              <CardDescription className="text-white/60 font-mono text-xs">
                {pool.poolAddress ? `${pool.poolAddress.slice(0, 6)}...${pool.poolAddress.slice(-4)}` : pool.symbol}
              </CardDescription>
            </div>
            <Badge className="bg-gradient-to-r from-purple-600 to-blue-600">Active</Badge>
          </div>
        </CardHeader>
        <CardContent>
          <p className="text-white/70 text-sm mb-4 line-clamp-2">
            {pool.description}
          </p>

          <div className="space-y-3 mb-4">
            <div className="flex justify-between items-center">
              <span className="text-white/70 text-sm">Total Value Locked</span>
              <span className="text-white font-bold">${tvl.toLocaleString()}</span>
            </div>

            <div className="flex justify-between items-center">
              <span className="text-white/70 text-sm">Share Price</span>
              <span className="text-white font-bold">${sharePrice.toFixed(4)}</span>
            </div>

            <div className="flex justify-between items-center">
              <span className="text-white/70 text-sm">Annual Yield (APY)</span>
              <span className="text-emerald-400 flex items-center gap-1 font-bold">
                <TrendingUp className="w-4 h-4" />
                {apy}%
              </span>
            </div>

            <div className="flex justify-between items-center">
              <span className="text-white/70 text-sm">Pool Members</span>
              <span className="text-white font-semibold flex items-center gap-1">
                <Users className="w-3 h-3" />
                {members}
              </span>
            </div>

            <div className="flex justify-between items-center pt-2 border-t border-white/10">
              <span className="text-white/70 text-sm">Min. Investment</span>
              <span className="text-purple-300 font-semibold">${minInvestment.toFixed(2)}</span>
            </div>
          </div>

          <Button variant="primary" className="w-full">
            <ArrowUpRight className="w-4 h-4 mr-2" />
            Participate in Pool
          </Button>
        </CardContent>
      </Card>
    </Link>
  );
}

