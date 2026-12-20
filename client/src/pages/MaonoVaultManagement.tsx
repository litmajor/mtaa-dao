import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { authClient } from '@/utils/authClient';
import {
  TrendingUp,
  Shield,
  Users,
  Wallet,
  Plus,
  ArrowUpRight,
  ArrowDownLeft,
  Activity,
  DollarSign,
  Lock,
  PieChart,
} from 'lucide-react';
import { VaultCreationWizard } from '@/components/vault/VaultCreationWizard';
import { DepositModal } from '@/components/vault/DepositModal';
import { WithdrawalModal } from '@/components/vault/WithdrawalModal';
import { useToast } from '@/hooks/use-toast';

interface VaultData {
  id: string;
  name: string;
  vaultType: 'regular' | 'savings' | 'locked_savings' | 'yield' | 'dao_treasury';
  currency: string;
  balance: string;
  totalValueLocked: string;
  yieldGenerated: string;
  interestRate?: string;
  riskLevel: 'low' | 'medium' | 'high';
  isActive: boolean;
  lockedUntil?: string | null;
  yieldStrategy?: string | null;
  userId?: string;
  daoId?: string;
  tokenHoldings?: Array<{
    tokenSymbol: string;
    balance: string;
    valueUSD: string;
  }>;
}

export default function MaonoVaultManagement() {
  const { toast } = useToast();
  const [showCreateWizard, setShowCreateWizard] = useState(false);
  const [selectedVault, setSelectedVault] = useState<VaultData | null>(null);
  const [showDeposit, setShowDeposit] = useState(false);
  const [showWithdraw, setShowWithdraw] = useState(false);
  const [activeTab, setActiveTab] = useState('all');

  const { data: userVaults = [], isLoading, refetch } = useQuery<VaultData[]>({
    queryKey: ['/api/v1/wallets/vaults'],
    queryFn: async () => {
      const res = await authClient.get('/api/v1/wallets/vaults');
      return (res.data || res.vaults || []) as VaultData[];
    },
  });

  const { data: vaultStats } = useQuery({
    queryKey: ['/api/v1/wallets/vaults/stats'],
    queryFn: async () => authClient.get('/api/v1/wallets/vaults/stats'),
  });

  const getRiskColor = (level: string) => {
    switch (level) {
      case 'low':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'medium':
        return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
      case 'high':
        return 'bg-red-500/15 text-red-300 border-red-500/30';
      default:
        return 'bg-slate-700 text-slate-300 border-slate-600';
    }
  };

  const getVaultTypeIcon = (type: string) => {
    switch (type) {
      case 'yield':
        return <TrendingUp className="w-5 h-5 text-emerald-400" />;
      case 'dao_treasury':
        return <Users className="w-5 h-5 text-purple-400" />;
      case 'locked_savings':
        return <Lock className="w-5 h-5 text-amber-400" />;
      default:
        return <Wallet className="w-5 h-5 text-teal-400" />;
    }
  };

  const handleVaultCreated = (vaultId: string) => {
    toast({
      title: 'Vault Created!',
      description: `Your MaonoVault has been created. ID: ${vaultId}`,
    });
    setShowCreateWizard(false);
    refetch();
  };

  if (showCreateWizard) {
    return (
      <VaultCreationWizard
        onClose={() => setShowCreateWizard(false)}
        onSuccess={handleVaultCreated}
      />
    );
  }

  const filterVaults = (tab: string) => {
    switch (tab) {
      case 'personal':
        return userVaults.filter((v) => !v.daoId);
      case 'yield':
        return userVaults.filter((v) => v.vaultType === 'yield');
      case 'dao':
        return userVaults.filter((v) => Boolean(v.daoId) || v.vaultType === 'dao_treasury');
      case 'locked':
        return userVaults.filter((v) => v.vaultType === 'locked_savings' || Boolean(v.lockedUntil));
      default:
        return userVaults;
    }
  };

  const visibleVaults = filterVaults(activeTab);

  return (
    <div className="min-h-screen bg-slate-950 text-white p-6">
      <div className="max-w-7xl mx-auto space-y-8">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <Badge className="bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
                MaonoVault
              </Badge>
              <Link to="/investment-pools" className="text-xs text-slate-400 hover:text-emerald-300 flex items-center gap-1">
                <PieChart className="w-3.5 h-3.5" /> Multi-Asset Pools
              </Link>
            </div>
            <h1 className="text-3xl sm:text-4xl font-bold bg-gradient-to-r from-emerald-400 via-teal-300 to-purple-400 bg-clip-text text-transparent">
              MaonoVaults
            </h1>
            <p className="text-slate-400 mt-1 text-sm">
              Personal savings, locked yield vaults, and DAO treasury vaults
            </p>
          </div>
          <Button
            onClick={() => setShowCreateWizard(true)}
            className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white"
          >
            <Plus className="mr-2 h-4 w-4" />
            Create Vault
          </Button>
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="bg-slate-900 border-slate-800 text-white">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-slate-300">Total Value Locked</CardTitle>
              <DollarSign className="h-4 w-4 text-emerald-400" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">${vaultStats?.totalValue || '0.00'}</div>
              <p className="text-xs text-slate-400">Across all vaults</p>
            </CardContent>
          </Card>

          <Card className="bg-slate-900 border-slate-800 text-white">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-slate-300">Active Vaults</CardTitle>
              <Shield className="h-4 w-4 text-teal-400" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{vaultStats?.activeVaults ?? userVaults.length}</div>
              <p className="text-xs text-slate-400">Personal &amp; DAO vaults</p>
            </CardContent>
          </Card>

          <Card className="bg-slate-900 border-slate-800 text-white">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-slate-300">Total Yield</CardTitle>
              <TrendingUp className="h-4 w-4 text-purple-400" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold text-emerald-400">+${vaultStats?.totalYield || '0.00'}</div>
              <p className="text-xs text-slate-400">All-time earnings</p>
            </CardContent>
          </Card>

          <Card className="bg-slate-900 border-slate-800 text-white">
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm font-medium text-slate-300">Weighted Avg. APY</CardTitle>
              <Activity className="h-4 w-4 text-amber-400" />
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-bold">{vaultStats?.averageAPY || '0.00'}%</div>
              <p className="text-xs text-slate-400">Blended yield rate</p>
            </CardContent>
          </Card>
        </div>

        {/* Vaults List */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
          <TabsList className="grid w-full grid-cols-5 bg-slate-900 border border-slate-800">
            <TabsTrigger value="all">All Vaults</TabsTrigger>
            <TabsTrigger value="personal">Personal</TabsTrigger>
            <TabsTrigger value="yield">Yield</TabsTrigger>
            <TabsTrigger value="dao">DAO</TabsTrigger>
            <TabsTrigger value="locked">Locked</TabsTrigger>
          </TabsList>

          <TabsContent value={activeTab} className="space-y-4">
            {isLoading ? (
              <div className="text-center py-12">
                <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-emerald-500 mx-auto" />
                <p className="mt-4 text-slate-400 text-sm">Loading vaults...</p>
              </div>
            ) : visibleVaults.length === 0 ? (
              <Card className="bg-slate-900 border-slate-800 text-center py-12 text-white">
                <CardContent>
                  <Wallet className="w-14 h-14 mx-auto mb-4 text-slate-500" />
                  <h3 className="text-xl font-bold mb-2">No Vaults in This View</h3>
                  <p className="text-slate-400 mb-6 text-sm">
                    Create a MaonoVault to lock savings, automate yield, or manage DAO treasury funds.
                  </p>
                  <Button
                    onClick={() => setShowCreateWizard(true)}
                    className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500"
                  >
                    <Plus className="w-4 h-4 mr-2" />
                    Create Your First Vault
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {visibleVaults.map((vault) => {
                  const apyPct = (parseFloat(vault.interestRate || '0') * 100).toFixed(2);
                  return (
                    <Card
                      key={vault.id}
                      className="bg-slate-900 border-slate-800 hover:border-emerald-500/40 transition-all duration-200 cursor-pointer text-white"
                      onClick={() => setSelectedVault(vault)}
                    >
                      <CardHeader>
                        <div className="flex items-start justify-between">
                          <div className="flex items-center gap-3">
                            <div className="p-2.5 rounded-xl bg-slate-800 border border-slate-700">
                              {getVaultTypeIcon(vault.vaultType)}
                            </div>
                            <div>
                              <CardTitle className="text-lg text-white">{vault.name}</CardTitle>
                              <CardDescription className="capitalize text-slate-400">
                                {(vault.vaultType || 'regular').replace('_', ' ')} · {vault.currency}
                              </CardDescription>
                            </div>
                          </div>
                          <Badge variant="outline" className={getRiskColor(vault.riskLevel)}>
                            {vault.riskLevel}
                          </Badge>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <div className="space-y-2">
                          <div className="flex justify-between items-center">
                            <span className="text-sm text-slate-400">Total Value</span>
                            <span className="font-semibold text-white">
                              ${parseFloat(vault.totalValueLocked || vault.balance || '0').toLocaleString()}
                            </span>
                          </div>
                          <div className="flex justify-between items-center">
                            <span className="text-sm text-slate-400">Yield Generated</span>
                            <span className="font-semibold text-emerald-400">
                              +${parseFloat(vault.yieldGenerated || '0').toLocaleString()} ({apyPct}% APY)
                            </span>
                          </div>
                        </div>

                        {vault.tokenHoldings && vault.tokenHoldings.length > 0 && (
                          <div className="space-y-1.5 pt-3 border-t border-slate-800">
                            <span className="text-xs uppercase tracking-wider text-slate-400">Holdings</span>
                            {vault.tokenHoldings.map((holding) => (
                              <div
                                key={holding.tokenSymbol}
                                className="flex justify-between items-center text-sm"
                              >
                                <span className="font-medium text-slate-200">{holding.tokenSymbol}</span>
                                <span className="text-slate-300">
                                  {holding.balance} (${holding.valueUSD})
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="flex gap-2 pt-3 border-t border-slate-800">
                          <Button
                            size="sm"
                            variant="outline"
                            className="flex-1 border-slate-700 bg-slate-800 hover:bg-slate-700 text-white"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedVault(vault);
                              setShowDeposit(true);
                            }}
                          >
                            <ArrowUpRight className="w-4 h-4 mr-1 text-emerald-400" />
                            Deposit
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="flex-1 border-slate-700 bg-slate-800 hover:bg-slate-700 text-white"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedVault(vault);
                              setShowWithdraw(true);
                            }}
                          >
                            <ArrowDownLeft className="w-4 h-4 mr-1 text-amber-400" />
                            Withdraw
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            )}
          </TabsContent>
        </Tabs>

        {showDeposit && selectedVault && (
          <DepositModal
            open={showDeposit}
            onOpenChange={(open) => {
              if (!open) setShowDeposit(false);
            }}
          />
        )}

        {showWithdraw && selectedVault && (
          <WithdrawalModal
            open={showWithdraw}
            onOpenChange={(open) => {
              if (!open) setShowWithdraw(false);
            }}
            vaultAddress={selectedVault.id}
          />
        )}
      </div>
    </div>
  );
}
