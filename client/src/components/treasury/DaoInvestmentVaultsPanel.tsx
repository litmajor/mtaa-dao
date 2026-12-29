import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  CheckCircle2,
  Clock,
  Landmark,
  Plus,
  RefreshCw,
  Rocket,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';

export interface DaoInvestmentVaultItem {
  id: string;
  name: string;
  description?: string | null;
  vaultType: string;
  ownershipType: 'DAO';
  currency: string;
  chainId: number;
  address: string | null;
  status: string;
  isActive: boolean;
  deploymentVerified: boolean;
  vaultOwnerAddress: string | null;
  beneficiaryTreasuryAddress: string | null;
  deploymentRef: string | null;
  factoryAddress: string | null;
  assetAddress: string | null;
  lastDeploymentError: string | null;
  nav: string | null;
  investedCapital: string | null;
  availableToRedeem: string | null;
  freshnessState: string;
}

export interface DaoInvestmentHistoryItem {
  id: string;
  vaultId: string;
  vaultName: string;
  type: string;
  amount: string;
  token: string;
  status: string;
  transactionHash: string | null;
  createdAt: string | null;
}

interface NetworkOption {
  chainId: number;
  name: string;
  yieldFactoryAddress: string | null;
  assets: Array<{ symbol: string; name: string; address: string; decimals: number }>;
}

const CHAIN_NAMES: Record<number, string> = {
  42220: 'Celo Mainnet',
  44787: 'Celo Alfajores',
  8453: 'Base Mainnet',
  137: 'Polygon Mainnet',
  31337: 'Local Hardhat EVM',
};

export function formatVerifiedAmount(value: string | null | undefined, currency: string): string {
  if (value === null || value === undefined || value === '') return '—';
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return `${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })} ${currency}`;
}

export function DaoInvestmentVaultsPanel({
  daoId,
  canManage = false,
  onJumpToTreasury,
}: {
  daoId: string;
  canManage?: boolean;
  onJumpToTreasury?: () => void;
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<{ code: 'unauthorized' | 'backend_unavailable' | 'generic'; message: string } | null>(null);
  const [canonicalTreasuryAddress, setCanonicalTreasuryAddress] = useState<string | null>(null);
  const [investmentVaults, setInvestmentVaults] = useState<DaoInvestmentVaultItem[]>([]);
  const [history, setHistory] = useState<DaoInvestmentHistoryItem[]>([]);
  const [networks, setNetworks] = useState<NetworkOption[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedChainId, setSelectedChainId] = useState<string>('');
  const [selectedCurrency, setSelectedCurrency] = useState<string>('');
  const [daoOwnerAddress, setDaoOwnerAddress] = useState<string>('');

  const [confirmTarget, setConfirmTarget] = useState<DaoInvestmentVaultItem | null>(null);
  const [confirmContractAddr, setConfirmContractAddr] = useState('');
  const [confirmTxHash, setConfirmTxHash] = useState('');
  const [confirming, setConfirming] = useState(false);

  const loadData = useCallback(
    async (signal?: AbortSignal) => {
      if (!daoId) return;
      setLoading(true);
      setError(null);
      try {
        const [vaultsRes, historyRes, configRes] = await Promise.all([
          authClient.get(`/api/v1/daos/${encodeURIComponent(daoId)}/treasury/vaults`, { signal }),
          authClient.get(`/api/v1/daos/${encodeURIComponent(daoId)}/treasury/vaults/investments/history`, { signal }),
          authClient.get('/api/v1/wallets/vaults/config', { signal }),
        ]);

        if (signal?.aborted) return;

        const allVaults: DaoInvestmentVaultItem[] = Array.isArray(vaultsRes?.vaults) ? vaultsRes.vaults : [];
        setCanonicalTreasuryAddress(vaultsRes?.canonicalTreasuryAddress || null);
        setInvestmentVaults(allVaults.filter((v) => v.vaultType === 'yield'));
        setHistory(Array.isArray(historyRes?.transactions) ? historyRes.transactions : []);

        const cfgNetworks: NetworkOption[] = Array.isArray(configRes?.networks) ? configRes.networks : [];
        setNetworks(cfgNetworks);

        const supported = cfgNetworks.filter((n) => Boolean(n.yieldFactoryAddress) && n.assets.length > 0);
        if (supported.length > 0) {
          setSelectedChainId((prev) => prev || String(supported[0].chainId));
          setSelectedCurrency((prev) => prev || supported[0].assets[0]?.symbol || '');
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || signal?.aborted) return;
        const status = err?.status || err?.response?.status;
        if (status === 401 || status === 403) {
          setError({
            code: 'unauthorized',
            message: 'You do not have permission to view investment vaults for this community.',
          });
        } else {
          setError({
            code: 'backend_unavailable',
            message: err?.message || 'Unable to reach the community investment service right now.',
          });
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [daoId],
  );

  // Reset state immediately on DAO identity switch to prevent stale cross-DAO leakage
  useEffect(() => {
    setInvestmentVaults([]);
    setHistory([]);
    setCanonicalTreasuryAddress(null);
    setError(null);
    const controller = new AbortController();
    void loadData(controller.signal);
    return () => controller.abort();
  }, [daoId, loadData]);

  const supportedYieldNetworks = useMemo(
    () => networks.filter((n) => Boolean(n.yieldFactoryAddress) && n.assets.length > 0),
    [networks],
  );

  const activeNetwork = useMemo(
    () => supportedYieldNetworks.find((n) => String(n.chainId) === selectedChainId) || null,
    [supportedYieldNetworks, selectedChainId],
  );

  useEffect(() => {
    if (activeNetwork && !activeNetwork.assets.some((a) => a.symbol === selectedCurrency)) {
      setSelectedCurrency(activeNetwork.assets[0]?.symbol || '');
    }
  }, [activeNetwork, selectedCurrency]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !activeNetwork || !selectedCurrency) return;
    setCreating(true);
    try {
      const res = await authClient.post(`/api/v1/daos/${encodeURIComponent(daoId)}/treasury/vaults`, {
        name: name.trim(),
        description: description.trim() || undefined,
        vaultType: 'yield',
        currency: selectedCurrency,
        chainId: activeNetwork.chainId,
        daoOwnerAddress: daoOwnerAddress.trim() || undefined,
      });
      toast({
        title: 'Investment vault configured',
        description: `Created "${res?.vault?.name || name}" in pending deployment state.`,
      });
      setCreateOpen(false);
      setName('');
      setDescription('');
      setDaoOwnerAddress('');
      await loadData();
    } catch (err: any) {
      toast({
        title: 'Could not create investment vault',
        description: err?.message || 'Please check the community treasury and controller configuration.',
        variant: 'destructive',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmDeployment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmTarget) return;
    setConfirming(true);
    try {
      await authClient.post(
        `/api/v1/daos/${encodeURIComponent(daoId)}/treasury/vaults/${encodeURIComponent(confirmTarget.id)}/confirm-deployment`,
        {
          contractAddress: confirmContractAddr.trim(),
          deploymentTxHash: confirmTxHash.trim(),
          chainId: confirmTarget.chainId,
        },
      );
      toast({
        title: 'Investment vault verified',
        description: 'On-chain DAO ownership, factory legitimacy, and treasury binding confirmed.',
      });
      setConfirmTarget(null);
      setConfirmContractAddr('');
      setConfirmTxHash('');
      await loadData();
    } catch (err: any) {
      toast({
        title: 'Deployment verification failed',
        description: err?.message || 'On-chain verification rejected this transaction.',
        variant: 'destructive',
      });
    } finally {
      setConfirming(false);
    }
  };

  const handleRetryPending = async (vault: DaoInvestmentVaultItem) => {
    try {
      await authClient.post(
        `/api/v1/daos/${encodeURIComponent(daoId)}/treasury/vaults/${encodeURIComponent(vault.id)}/fail-deployment`,
        { retry: true, reason: 'Retrying deployment verification' },
      );
      setConfirmTarget(vault);
      await loadData();
    } catch (err: any) {
      toast({
        title: 'Retry failed',
        description: err?.message || 'Unable to reset deployment state.',
        variant: 'destructive',
      });
    }
  };

  const renderStatusBadge = (vault: DaoInvestmentVaultItem) => {
    if (vault.status === 'DEPLOYMENT_FAILED') {
      return <Badge variant="destructive">Deployment failed</Badge>;
    }
    if (!vault.deploymentVerified || vault.status === 'DEPLOYMENT_PENDING') {
      return <Badge variant="secondary">Pending deployment</Badge>;
    }
    if (vault.freshnessState === 'reconciliation_required') {
      return <Badge variant="destructive">Reconciliation required</Badge>;
    }
    if (vault.freshnessState === 'stale') {
      return <Badge variant="outline">Stale data</Badge>;
    }
    if (vault.freshnessState === 'verified') {
      return <Badge className="bg-emerald-600 text-white">Active</Badge>;
    }
    return <Badge variant="outline">Active (unverified NAV)</Badge>;
  };

  if (loading) {
    return (
      <div className="space-y-4" aria-label="Loading community investment vaults">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-44 w-full rounded-xl" />
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant={error.code === 'unauthorized' ? 'destructive' : 'default'}>
        <ShieldAlert className="h-4 w-4" />
        <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <span>{error.message}</span>
          {error.code !== 'unauthorized' && (
            <Button variant="outline" size="sm" onClick={() => void loadData()}>
              <RefreshCw className="mr-2 h-4 w-4" /> Retry
            </Button>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <div className="space-y-6">
      {/* Separation Banner: Operating Treasury vs Investment Vaults */}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Landmark className="h-4 w-4 text-primary" />
              Operating Treasury &amp; Investment Separation
            </CardTitle>
            <CardDescription>
              Operating funds remain in the community&apos;s canonical ChamaTreasury. Investment vaults hold separate DAO-owned investment shares and are never counted as treasury cash.
            </CardDescription>
          </div>
          {onJumpToTreasury && (
            <Button variant="outline" size="sm" onClick={onJumpToTreasury}>
              View Operating Treasury
            </Button>
          )}
        </CardHeader>
        <CardContent className="text-xs text-muted-foreground flex flex-wrap items-center gap-3">
          <span>
            Canonical Operating Treasury:{' '}
            <strong className="font-mono text-foreground">
              {canonicalTreasuryAddress || 'Not yet deployed'}
            </strong>
          </span>
        </CardContent>
      </Card>

      {/* Section Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <TrendingUp className="h-5 w-5 text-primary" />
            Investment Vaults
          </h2>
          <p className="text-sm text-muted-foreground">
            DAO-owned MaonoVault investment containers verified on-chain.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadData()}>
            <RefreshCw className="mr-2 h-4 w-4" /> Refresh
          </Button>
          {canManage && (
            <Button
              size="sm"
              disabled={!canonicalTreasuryAddress || supportedYieldNetworks.length === 0}
              onClick={() => setCreateOpen(true)}
            >
              <Plus className="mr-2 h-4 w-4" /> Create Investment Vault
            </Button>
          )}
        </div>
      </div>

      {!canonicalTreasuryAddress && (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            This community must deploy its canonical operating treasury before creating a DAO investment vault.
          </AlertDescription>
        </Alert>
      )}

      {canonicalTreasuryAddress && supportedYieldNetworks.length === 0 && (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            Network unsupported: no MaonoVault factory is currently configured for active networks.
          </AlertDescription>
        </Alert>
      )}

      {/* Vault List / Empty State */}
      {investmentVaults.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <Building2 className="h-8 w-8 mx-auto text-muted-foreground" />
            <div className="space-y-1">
              <p className="font-medium">No investment vaults yet</p>
              <p className="text-sm text-muted-foreground max-w-md mx-auto">
                Your community can create a dedicated investment vault alongside its operating treasury to manage approved long-term capital.
              </p>
            </div>
            {canManage && canonicalTreasuryAddress && supportedYieldNetworks.length > 0 && (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="mr-2 h-4 w-4" /> Create first investment vault
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {investmentVaults.map((vault) => (
            <Card key={vault.id} className="flex flex-col justify-between">
              <CardHeader className="space-y-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{vault.name}</CardTitle>
                    <CardDescription>
                      {vault.currency} · {CHAIN_NAMES[vault.chainId] || `Chain ${vault.chainId}`} · DAO-owned
                    </CardDescription>
                  </div>
                  {renderStatusBadge(vault)}
                </div>
                {vault.description && (
                  <p className="text-xs text-muted-foreground">{vault.description}</p>
                )}
              </CardHeader>

              <CardContent className="space-y-4">
                <div className="grid grid-cols-3 gap-2 rounded-lg border border-border p-3 text-xs">
                  <div>
                    <div className="text-muted-foreground">Investment value</div>
                    <div className="mt-1 font-semibold text-foreground">
                      {formatVerifiedAmount(vault.nav, vault.currency)}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Invested capital</div>
                    <div className="mt-1 font-semibold text-foreground">
                      {formatVerifiedAmount(vault.investedCapital, vault.currency)}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">Available to redeem</div>
                    <div className="mt-1 font-semibold text-foreground">
                      {formatVerifiedAmount(vault.availableToRedeem, vault.currency)}
                    </div>
                  </div>
                </div>

                {vault.status === 'DEPLOYMENT_FAILED' && vault.lastDeploymentError && (
                  <Alert variant="destructive">
                    <AlertDescription className="text-xs">{vault.lastDeploymentError}</AlertDescription>
                  </Alert>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate max-w-[220px]">
                    {vault.address ? `Vault: ${vault.address}` : 'Awaiting on-chain deployment verification'}
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    {!vault.deploymentVerified && canManage && (
                      <Button
                        size="sm"
                        variant={vault.status === 'DEPLOYMENT_FAILED' ? 'destructive' : 'outline'}
                        onClick={() =>
                          vault.status === 'DEPLOYMENT_FAILED'
                            ? void handleRetryPending(vault)
                            : setConfirmTarget(vault)
                        }
                      >
                        <Rocket className="mr-1.5 h-3.5 w-3.5" />
                        {vault.status === 'DEPLOYMENT_FAILED' ? 'Retry verification' : 'Verify deployment'}
                      </Button>
                    )}

                    {vault.deploymentVerified && (
                      <Link
                        to={`/vaults/${vault.id}`}
                        className="inline-flex h-[var(--size-btn-sm)] items-center rounded-md border border-[var(--semantic-border)] px-3 text-sm text-[var(--semantic-foreground)] hover:bg-[var(--semantic-muted)]"
                      >
                        Open vault <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
                      </Link>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Investment History */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-muted-foreground" />
            Investment History
          </CardTitle>
          <CardDescription>
            Verified on-chain investment deposits and redemptions for this community.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No verified investment transactions recorded yet.</p>
          ) : (
            <div className="divide-y divide-border text-sm">
              {history.map((tx) => (
                <div key={tx.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-medium capitalize">
                      {tx.type} · {tx.vaultName}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {tx.createdAt ? new Date(tx.createdAt).toLocaleString() : 'Pending timestamp'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold">
                      {formatVerifiedAmount(tx.amount, tx.token)}
                    </div>
                    <Badge variant="outline" className="text-[10px]">
                      {tx.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Create DAO Investment Vault Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Create Community Investment Vault</DialogTitle>
            <DialogDescription>
              Configure a DAO-owned MaonoVault linked to your community&apos;s canonical operating treasury.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreate} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="dao-vault-name">Investment vault name</Label>
              <Input
                id="dao-vault-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Chama Reserve Growth Vault"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dao-vault-desc">Investment purpose (optional)</Label>
              <Textarea
                id="dao-vault-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Long-term stablecoin reserve allocation approved by members"
                rows={2}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Network</Label>
                <Select value={selectedChainId} onValueChange={setSelectedChainId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select network" />
                  </SelectTrigger>
                  <SelectContent>
                    {supportedYieldNetworks.map((net) => (
                      <SelectItem key={net.chainId} value={String(net.chainId)}>
                        {net.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>Underlying asset</Label>
                <Select value={selectedCurrency} onValueChange={setSelectedCurrency}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select asset" />
                  </SelectTrigger>
                  <SelectContent>
                    {(activeNetwork?.assets || []).map((asset) => (
                      <SelectItem key={asset.symbol} value={asset.symbol}>
                        {asset.symbol} — {asset.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dao-controller-addr">DAO Vault Controller address</Label>
              <Input
                id="dao-controller-addr"
                value={daoOwnerAddress}
                onChange={(e) => setDaoOwnerAddress(e.target.value)}
                placeholder="0x... (DaoVaultController bound to ChamaTreasury)"
                required
              />
              <p className="text-xs text-muted-foreground">
                Verified on-chain against your canonical operating treasury ({canonicalTreasuryAddress || 'unset'}). Creator wallets are rejected.
              </p>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating}>
                {creating ? 'Configuring...' : 'Create Investment Vault'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirm On-Chain Deployment Dialog */}
      <Dialog open={Boolean(confirmTarget)} onOpenChange={(o) => !o && setConfirmTarget(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Verify On-Chain Deployment</DialogTitle>
            <DialogDescription>
              Submit the deployed MaonoVault address and factory transaction hash for independent server verification.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmDeployment} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="confirm-contract">Deployed MaonoVault address</Label>
              <Input
                id="confirm-contract"
                value={confirmContractAddr}
                onChange={(e) => setConfirmContractAddr(e.target.value)}
                placeholder="0x..."
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="confirm-tx">Deployment transaction hash</Label>
              <Input
                id="confirm-tx"
                value={confirmTxHash}
                onChange={(e) => setConfirmTxHash(e.target.value)}
                placeholder="0x..."
                required
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfirmTarget(null)}>
                Cancel
              </Button>
              <Button type="submit" disabled={confirming}>
                <CheckCircle2 className="mr-2 h-4 w-4" />
                {confirming ? 'Verifying...' : 'Verify & Activate'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
