/**
 * Unified Savings & Vault Detail Page (/vaults/:vaultId)
 *
 * Wired end-to-end to:
 * - On-chain SavingsVault + SavingsVaultFactory via useSavingsVault
 * - GET   /api/v1/wallets/vaults/:vaultId
 * - GET   /api/v1/wallets/vaults/:vaultId/accounting
 * - GET   /api/v1/wallets/vaults/:vaultId/transactions
 * - PATCH /api/v1/wallets/vaults/:vaultId/schedule
 * - POST  /api/v1/wallets/vaults/:vaultId/sync
 * - POST  /api/v1/wallets/vaults/:vaultId/confirm-deployment
 * - POST  /api/v1/wallets/vaults/:vaultId/fail-deployment
 */

import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  Shield,
  AlertTriangle,
} from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { getVaultArchitectureMeta } from '@shared/vaultArchitecture';
import { useToast } from '@/hooks/use-toast';
import { normalizeWalletError, useSavingsVault } from '@/hooks/useSavingsVault';
import { YieldVaultDetailSection } from './YieldVaultDetailSection';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface VaultRecord {
  id: string;
  name: string;
  description?: string | null;
  vaultType?: string | null;
  currency?: string | null;
  address?: string | null;
  status?: string | null;
  isActive?: boolean | null;
  lockedUntil?: string | null;
  vaultConfig?: Record<string, any> | null;
}

interface AccountingPayload {
  currency: string;
  totalPrincipalDeposited: string;
  totalPrincipalWithdrawn: string;
  activePrincipal: string;
  lockedPrincipal: string;
  maturedPrincipal: string;
  withdrawablePrincipal: string;
  pendingWithdrawals: string;
  failedWithdrawals: string;
  currentNav: string;
  realizedYield: string;
  accruedYield: string;
}

interface Discrepancy {
  code: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  expected?: string;
  actual?: string;
}

interface VaultTx {
  id: string;
  type: string;
  amount: string;
  token: string;
  status: string;
  transactionHash?: string | null;
  metadata?: Record<string, any> | null;
  createdAt?: string;
}

const FRESHNESS_LABELS: Record<
  string,
  { label: string; variant: 'default' | 'secondary' | 'destructive' | 'outline' }
> = {
  verified: { label: 'Verified On-Chain', variant: 'default' },
  pending_confirmation: { label: 'Pending Confirmation', variant: 'secondary' },
  stale: { label: 'Stale — Sync Recommended', variant: 'outline' },
  reconciliation_required: { label: 'Reconciliation Required', variant: 'destructive' },
  unavailable: { label: 'Chain Unavailable', variant: 'outline' },
};

const POLICY_NAMES = ['Flexible', 'Vault-Level Maturity', 'Deposit-Level Maturity'];
const CADENCE_NAMES = ['Unrestricted', 'One-time', 'Weekly', 'Monthly', 'Quarterly', 'Custom'];

export default function VaultDetailPage({ vaultId }: { vaultId: string }) {
  const navigate = useNavigate();
  const { toast } = useToast();

  const [vault, setVault] = useState<VaultRecord | null>(null);
  const [accounting, setAccounting] = useState<AccountingPayload | null>(null);
  const [yieldAccounting, setYieldAccounting] = useState<any>(null);
  const [freshnessState, setFreshnessState] = useState<string>('unavailable');
  const [lastVerifiedBlock, setLastVerifiedBlock] = useState<number | null>(null);
  const [lastVerifiedAt, setLastVerifiedAt] = useState<string | null>(null);
  const [discrepancies, setDiscrepancies] = useState<Discrepancy[]>([]);
  const [transactions, setTransactions] = useState<VaultTx[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hideValues, setHideValues] = useState(false);

  // Action states
  const [syncing, setSyncing] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [confirmingDeploy, setConfirmingDeploy] = useState(false);
  const [contractAddressInput, setContractAddressInput] = useState('');
  const [txHashInput, setTxHashInput] = useState('');
  const [factoryAddressInput, setFactoryAddressInput] = useState('');

  const [depositAmount, setDepositAmount] = useState('');
  const [depositing, setDepositing] = useState(false);

  const [withdrawAmount, setWithdrawAmount] = useState('');
  const [withdrawDestination, setWithdrawDestination] = useState('');
  const [selectedTrancheId, setSelectedTrancheId] = useState<string>('fifo');
  const [withdrawing, setWithdrawing] = useState(false);

  const [extendDays, setExtendDays] = useState('30');
  const [extending, setExtending] = useState(false);

  const [editingSchedule, setEditingSchedule] = useState(false);
  const [schedCadence, setSchedCadence] = useState('monthly');
  const [schedTarget, setSchedTarget] = useState('');
  const [schedCustomDays, setSchedCustomDays] = useState('14');
  const [savingSchedule, setSavingSchedule] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detailRes, acctRes, txRes] = await Promise.all([
        authClient.get(`/api/v1/wallets/vaults/${vaultId}`).catch(() => null),
        authClient.get(`/api/v1/wallets/vaults/${vaultId}/accounting`).catch(() => null),
        authClient.get(`/api/v1/wallets/vaults/${vaultId}/transactions`).catch(() => null),
      ]);

      let found: VaultRecord | null = detailRes?.vault || null;
      if (!found) {
        const listRes = await authClient.get('/api/v1/wallets/vaults');
        const allVaults: VaultRecord[] = listRes?.data || listRes?.vaults || [];
        found = allVaults.find((v) => v.id === vaultId) || null;
      }
      setVault(found);

      if (found?.vaultConfig?.schedule) {
        setSchedCadence(found.vaultConfig.schedule.cadence || 'unrestricted');
        setSchedTarget(found.vaultConfig.schedule.targetAmount || '');
        if (found.vaultConfig.schedule.customIntervalSeconds) {
          setSchedCustomDays(String(Math.max(1, Math.round(found.vaultConfig.schedule.customIntervalSeconds / 86400))));
        }
      }

      if (acctRes?.success && acctRes.accounting) {
        setAccounting(acctRes.accounting);
        setYieldAccounting(acctRes.yieldAccounting || null);
        setFreshnessState(acctRes.freshnessState || 'unavailable');
        setLastVerifiedBlock(acctRes.lastVerifiedBlock ?? null);
        setLastVerifiedAt(acctRes.lastVerifiedAt ?? null);
        setDiscrepancies(Array.isArray(acctRes.discrepancies) ? acctRes.discrepancies : []);
      }

      if (txRes?.success && Array.isArray(txRes.transactions)) {
        setTransactions(txRes.transactions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load vault details');
    } finally {
      setLoading(false);
    }
  }, [vaultId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const chainId = typeof vault?.vaultConfig?.chainId === 'number' ? vault.vaultConfig.chainId : 42220;

  const {
    onChainState,
    txPhase,
    pendingTxHash,
    walletAddress,
    isConnected,
    deployCloneAndConfirm,
    deposit,
    withdraw,
    withdrawTranche,
    emergencyExit,
    extendMaturity,
    togglePause,
  } = useSavingsVault({
    vaultId,
    contractAddress: vault?.address,
    chainId,
    onSyncComplete: loadAll,
  });

  useEffect(() => {
    if (walletAddress && !withdrawDestination) {
      setWithdrawDestination(walletAddress);
    }
  }, [walletAddress, withdrawDestination]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const res = await authClient.post(`/api/v1/wallets/vaults/${vaultId}/sync`, {});
      toast({
        title: 'On-chain sync complete',
        description: `Processed ${res?.indexing?.processedEvents ?? 0} event(s), ${res?.indexing?.newlyInserted ?? 0} new.`,
      });
      await loadAll();
    } catch (err) {
      toast({
        title: 'Sync failed',
        description: err instanceof Error ? err.message : 'Unable to sync on-chain events',
        variant: 'destructive',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleOneClickDeploy = async () => {
    if (!vault?.vaultConfig) return;
    const cfg = vault.vaultConfig;
    if (!cfg.factoryAddress || !cfg.assetAddress || !cfg.deploymentRef) {
      toast({
        title: 'Factory configuration missing',
        description: 'Use manual verification below or configure factory address on the server.',
        variant: 'destructive',
      });
      return;
    }
    setDeploying(true);
    try {
      await deployCloneAndConfirm({
        factoryAddress: cfg.factoryAddress,
        deploymentRef: cfg.deploymentRef,
        assetAddress: cfg.assetAddress,
        name: vault.name,
        withdrawalPolicy: cfg.withdrawalPolicy || 'flexible',
        vaultMaturityAt: Number(cfg.vaultMaturityAt || 0),
        defaultLockDuration: Number(cfg.defaultLockDuration || 0),
        allowDepositsAfterLock: cfg.allowDepositsAfterLock !== false,
        cadence: cfg.schedule?.cadence || cfg.cadence || 'unrestricted',
        targetContributionAmount: cfg.schedule?.targetAmount || '0',
        customIntervalSeconds: Number(cfg.schedule?.customIntervalSeconds || 0),
      });
      toast({
        title: 'Vault deployed & verified',
        description: 'Your SavingsVault clone is now active on-chain.',
      });
    } catch (err) {
      toast({
        title: 'Deployment failed',
        description: normalizeWalletError(err),
        variant: 'destructive',
      });
    } finally {
      setDeploying(false);
    }
  };

  const handleConfirmDeployment = async (e: React.FormEvent) => {
    e.preventDefault();
    setConfirmingDeploy(true);
    try {
      await authClient.post(`/api/v1/wallets/vaults/${vaultId}/confirm-deployment`, {
        contractAddress: contractAddressInput.trim(),
        deploymentTxHash: txHashInput.trim(),
        chainId,
        ...(factoryAddressInput.trim() ? { factoryAddress: factoryAddressInput.trim() } : {}),
      });
      toast({
        title: 'Deployment verified',
        description: 'Your vault contract has been independently verified on-chain and activated.',
      });
      await loadAll();
    } catch (err) {
      toast({
        title: 'Verification failed',
        description: err instanceof Error ? err.message : 'Could not verify on-chain deployment',
        variant: 'destructive',
      });
    } finally {
      setConfirmingDeploy(false);
    }
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setDepositing(true);
    try {
      await deposit(depositAmount.trim());
      toast({
        title: 'Deposit confirmed',
        description: `${depositAmount} ${vault?.currency || 'cUSD'} deposited and indexed.`,
      });
      setDepositAmount('');
    } catch (err) {
      toast({
        title: 'Deposit failed',
        description: normalizeWalletError(err),
        variant: 'destructive',
      });
    } finally {
      setDepositing(false);
    }
  };

  const handleWithdraw = async (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawing(true);
    try {
      const dest = (withdrawDestination || walletAddress || '').trim();
      if (!/^0x[a-fA-F0-9]{40}$/.test(dest)) {
        throw new Error('Enter a valid 0x destination address.');
      }

      if (vault?.address && onChainState) {
        if (selectedTrancheId !== 'fifo') {
          await withdrawTranche(Number(selectedTrancheId), withdrawAmount.trim(), dest);
        } else {
          await withdraw(withdrawAmount.trim(), dest);
        }
        toast({
          title: 'Withdrawal confirmed',
          description: `${withdrawAmount} ${vault?.currency || 'cUSD'} withdrawn and synced.`,
        });
      } else {
        await authClient.post(`/api/v1/wallets/vaults/${vaultId}/withdraw`, {
          amount: withdrawAmount.trim(),
          destination: dest,
        });
        toast({
          title: 'Withdrawal submitted',
          description: `${withdrawAmount} ${vault?.currency || 'cUSD'} processed.`,
        });
        await loadAll();
      }
      setWithdrawAmount('');
    } catch (err) {
      toast({
        title: 'Withdrawal rejected',
        description: normalizeWalletError(err),
        variant: 'destructive',
      });
    } finally {
      setWithdrawing(false);
    }
  };

  const handleEmergencyExit = async () => {
    const dest = (withdrawDestination || walletAddress || '').trim();
    if (!/^0x[a-fA-F0-9]{40}$/.test(dest)) {
      toast({ title: 'Valid destination address required', variant: 'destructive' });
      return;
    }
    setWithdrawing(true);
    try {
      await emergencyExit(dest);
      toast({ title: 'Emergency exit confirmed' });
    } catch (err) {
      toast({ title: 'Emergency exit failed', description: normalizeWalletError(err), variant: 'destructive' });
    } finally {
      setWithdrawing(false);
    }
  };

  const handleExtendMaturity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onChainState) return;
    const days = Number(extendDays);
    if (!Number.isFinite(days) || days <= 0) {
      toast({ title: 'Enter a positive number of days', variant: 'destructive' });
      return;
    }
    setExtending(true);
    try {
      const base = Math.max(onChainState.vaultMaturityAt, Math.floor(Date.now() / 1000));
      await extendMaturity(base + Math.floor(days * 86400));
      toast({ title: 'Maturity extended on-chain' });
    } catch (err) {
      toast({ title: 'Extension failed', description: normalizeWalletError(err), variant: 'destructive' });
    } finally {
      setExtending(false);
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSchedule(true);
    try {
      await authClient.patch(`/api/v1/wallets/vaults/${vaultId}/schedule`, {
        cadence: schedCadence,
        targetAmount: schedTarget.trim() || null,
        customIntervalSeconds: schedCadence === 'custom' ? Math.floor(Number(schedCustomDays) * 86400) : 0,
      });
      toast({ title: 'Contribution schedule updated' });
      setEditingSchedule(false);
      await loadAll();
    } catch (err) {
      toast({
        title: 'Schedule update failed',
        description: err instanceof Error ? err.message : 'Unable to save schedule',
        variant: 'destructive',
      });
    } finally {
      setSavingSchedule(false);
    }
  };

  const formatAmt = (val: string | undefined) => {
    if (hideValues) return '••••••';
    if (val === undefined || val === null || val === '') return '—';
    const num = parseFloat(val);
    if (!Number.isFinite(num)) return '—';
    return `${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${vault?.currency || 'cUSD'}`;
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
        <p className="text-muted-foreground text-sm">Loading vault details...</p>
      </div>
    );
  }

  if (error || !vault) {
    return (
      <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle>Vault Unavailable</CardTitle>
            <CardDescription>{error || 'This vault could not be found.'}</CardDescription>
          </CardHeader>
          <CardContent className="flex gap-2">
            <Button variant="outline" onClick={() => navigate('/vaults')}>
              <ArrowLeft className="h-4 w-4 mr-2" aria-hidden="true" />
              Back to Vaults
            </Button>
            <Button onClick={() => void loadAll()}>Retry</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const archMeta = getVaultArchitectureMeta(vault.vaultType, vault.address);
  const freshnessMeta = FRESHNESS_LABELS[freshnessState] || FRESHNESS_LABELS.unavailable;
  const needsDeployment = vault.status === 'DEPLOYMENT_PENDING' || vault.status === 'DEPLOYMENT_FAILED';
  const isSavingsOnChain = Boolean(vault.address && ['savings', 'locked_savings'].includes(vault.vaultType || ''));
  const isPaused = onChainState?.paused ?? vault.status === 'PAUSED';
  const isClosed = onChainState?.isClosed ?? false;

  const activePrincipalDisplay = onChainState?.activePrincipal ?? accounting?.activePrincipal;
  const withdrawableDisplay = onChainState?.withdrawableAmount ?? accounting?.withdrawablePrincipal;
  const withdrawableNum = parseFloat(withdrawableDisplay || '0');
  const emergencyNum = parseFloat(onChainState?.emergencyWithdrawableAmount || '0');
  const scheduleMeta = vault.vaultConfig?.schedule;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5 min-w-0">
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2 text-muted-foreground hover:text-foreground"
              onClick={() => navigate('/vaults')}
            >
              <ArrowLeft className="h-4 w-4 mr-1" aria-hidden="true" />
              All Vaults
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight truncate">{vault.name}</h1>
              <Badge variant="outline">{archMeta.badgeLabel}</Badge>
              <Badge variant={freshnessMeta.variant}>{freshnessMeta.label}</Badge>
              {isPaused && <Badge variant="destructive">Paused</Badge>}
              {isClosed && <Badge variant="outline">Closed</Badge>}
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground">{archMeta.disclosure}</p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground pt-1">
              <span>Asset: {vault.currency || 'cUSD'} · Chain {chainId}</span>
              {onChainState && <span>Policy: {POLICY_NAMES[onChainState.withdrawalPolicy] || 'Flexible'}</span>}
              {vault.address && <span className="font-mono break-all">Contract: {vault.address}</span>}
              {lastVerifiedBlock !== null && <span>Last verified block: #{lastVerifiedBlock}</span>}
              {lastVerifiedAt && <span>Checked: {new Date(lastVerifiedAt).toLocaleString()}</span>}
            </div>
          </div>

          <div className="flex flex-wrap gap-2 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setHideValues((p) => !p)}
              aria-label={hideValues ? 'Show financial values' : 'Hide financial values'}
            >
              {hideValues ? <Eye className="h-4 w-4 mr-2" /> : <EyeOff className="h-4 w-4 mr-2" />}
              {hideValues ? 'Show' : 'Hide'}
            </Button>
            {isSavingsOnChain && onChainState && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => void togglePause(!onChainState.paused)}
                disabled={txPhase !== 'idle'}
              >
                {onChainState.paused ? <Play className="h-4 w-4 mr-2" /> : <Pause className="h-4 w-4 mr-2" />}
                {onChainState.paused ? 'Unpause' : 'Pause'}
              </Button>
            )}
            {vault.address && (
              <Button variant="outline" size="sm" onClick={() => void handleSync()} disabled={syncing}>
                <RefreshCw className={`h-4 w-4 mr-2 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync On-Chain'}
              </Button>
            )}
          </div>
        </div>

        {/* Pending tx banner */}
        {txPhase !== 'idle' && (
          <Alert>
            <Clock className="h-4 w-4" aria-hidden="true" />
            <AlertDescription className="text-xs">
              Transaction in progress: <strong className="capitalize">{txPhase.replace(/_/g, ' ')}</strong>
              {pendingTxHash ? ` (${pendingTxHash.slice(0, 10)}...)` : ''} — balances update only after authoritative confirmation.
            </AlertDescription>
          </Alert>
        )}

        {/* Discrepancy warnings */}
        {discrepancies.length > 0 && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>
              <p className="font-medium mb-1">Reconciliation Discrepancies Detected</p>
              <ul className="list-disc pl-5 space-y-1 text-xs">
                {discrepancies.map((d, idx) => (
                  <li key={`${d.code}-${idx}`}>
                    <span className="font-semibold">{d.code}:</span> {d.message}
                    {d.expected !== undefined && d.actual !== undefined ? ` (Expected ${d.expected}, Actual ${d.actual})` : ''}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        {/* Yield Vault (ERC-4626 MaonoVault) dedicated experience */}
        {vault.vaultType === 'yield' ? (
          <YieldVaultDetailSection
            vault={vault}
            yieldAccounting={yieldAccounting}
            hideValues={hideValues}
            onRefresh={loadAll}
          />
        ) : (
        <>
        {/* Deployment Panel */}
        {needsDeployment && (
          <Card className="border-primary/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-lg">
                <Rocket className="h-5 w-5 text-primary" aria-hidden="true" />
                Deploy &amp; Verify On-Chain Vault
              </CardTitle>
              <CardDescription>
                Deploy your SavingsVault clone from your connected wallet, or submit an existing deployment transaction for independent verification.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {vault.vaultConfig?.factoryAddress && vault.vaultConfig?.deploymentRef && (
                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={() => void handleOneClickDeploy()} disabled={deploying || !isConnected}>
                    <Rocket className="h-4 w-4 mr-2" aria-hidden="true" />
                    {deploying ? `Deploying (${txPhase})...` : 'Deploy from Connected Wallet'}
                  </Button>
                  {!isConnected && (
                    <span className="text-xs text-muted-foreground">Connect your wallet to deploy directly.</span>
                  )}
                </div>
              )}

              <form onSubmit={handleConfirmDeployment} className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-border">
                <div className="space-y-1.5">
                  <Label htmlFor="deploy-contract">Deployed Vault Address</Label>
                  <Input id="deploy-contract" placeholder="0x..." value={contractAddressInput} onChange={(e) => setContractAddressInput(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deploy-tx">Deployment Tx Hash</Label>
                  <Input id="deploy-tx" placeholder="0x..." value={txHashInput} onChange={(e) => setTxHashInput(e.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="deploy-factory">Factory Address (optional)</Label>
                  <Input id="deploy-factory" placeholder="0x..." value={factoryAddressInput} onChange={(e) => setFactoryAddressInput(e.target.value)} />
                </div>
                <div className="md:col-span-3">
                  <Button type="submit" variant="outline" disabled={confirmingDeploy}>
                    <CheckCircle2 className="h-4 w-4 mr-2" aria-hidden="true" />
                    {confirmingDeploy ? 'Verifying on-chain...' : 'Verify Existing Deployment'}
                  </Button>
                </div>
              </form>
            </CardContent>
          </Card>
        )}

        {/* Canonical Accounting Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Active Principal</CardDescription>
              <CardTitle className="text-xl">{formatAmt(activePrincipalDisplay)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Total Deposited: {formatAmt(onChainState?.totalPrincipalDeposited ?? accounting?.totalPrincipalDeposited)}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Withdrawable Now</CardDescription>
              <CardTitle className="text-xl">{formatAmt(withdrawableDisplay)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground flex items-center gap-1">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Locked: {formatAmt(accounting?.lockedPrincipal)}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Withdrawn / Pending</CardDescription>
              <CardTitle className="text-xl">{formatAmt(onChainState?.totalPrincipalWithdrawn ?? accounting?.totalPrincipalWithdrawn)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Pending: {formatAmt(accounting?.pendingWithdrawals)} · Failed: {formatAmt(accounting?.failedWithdrawals)}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardDescription>Current NAV / Yield</CardDescription>
              <CardTitle className="text-xl">{formatAmt(accounting?.currentNav ?? activePrincipalDisplay)}</CardTitle>
            </CardHeader>
            <CardContent className="text-xs text-muted-foreground">
              Realized Yield: {formatAmt(accounting?.realizedYield)}
            </CardContent>
          </Card>
        </div>

        {/* Deposit & Withdraw Actions */}
        {!needsDeployment && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Deposit */}
            <Card>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <ArrowDownLeft className="h-4 w-4 text-primary" aria-hidden="true" />
                  Deposit {vault.currency || 'cUSD'}
                </CardTitle>
                <CardDescription>
                  {onChainState
                    ? `Wallet balance: ${hideValues ? '••••' : `${onChainState.walletBalance} ${vault.currency || 'cUSD'}`}`
                    : 'Connect your wallet on the vault network to deposit.'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleDeposit} className="space-y-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="deposit-amount">Amount ({vault.currency || 'cUSD'})</Label>
                    <Input
                      id="deposit-amount"
                      type="number"
                      step="any"
                      min="0"
                      placeholder="0.00"
                      value={depositAmount}
                      onChange={(e) => setDepositAmount(e.target.value)}
                      disabled={!isSavingsOnChain || isPaused || isClosed || depositing || !isConnected}
                      required
                    />
                  </div>
                  <Button
                    type="submit"
                    className="w-full"
                    disabled={!isSavingsOnChain || isPaused || isClosed || depositing || !isConnected}
                  >
                    <ArrowDownLeft className="h-4 w-4 mr-2" aria-hidden="true" />
                    {depositing ? `Processing (${txPhase})...` : 'Deposit to Vault'}
                  </Button>
                </form>
              </CardContent>
            </Card>

            {/* Withdraw */}
            <Card>
              <CardHeader>
                <CardTitle className="text-lg flex items-center gap-2">
                  <ArrowUpRight className="h-4 w-4 text-primary" aria-hidden="true" />
                  Withdraw Principal
                </CardTitle>
                <CardDescription>
                  {isPaused
                    ? 'Vault is paused. Normal withdrawals are disabled; eligible principal may use Emergency Exit.'
                    : `Withdrawable: ${formatAmt(withdrawableDisplay)}`}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <form onSubmit={handleWithdraw} className="space-y-3">
                  {onChainState?.withdrawalPolicy === 2 && onChainState.tranches.length > 0 && (
                    <div className="space-y-1.5">
                      <Label htmlFor="withdraw-tranche">Tranche</Label>
                      <Select value={selectedTrancheId} onValueChange={setSelectedTrancheId}>
                        <SelectTrigger id="withdraw-tranche">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="fifo">Auto (FIFO matured tranches)</SelectItem>
                          {onChainState.tranches.map((t) => (
                            <SelectItem key={t.trancheId} value={String(t.trancheId)} disabled={!t.isMatured || parseFloat(t.remaining) <= 0}>
                              Tranche #{t.trancheId} — {t.remaining} {vault.currency} ({t.isMatured ? 'Matured' : `Unlocks ${new Date(t.unlockAt * 1000).toLocaleDateString()}`})
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Label htmlFor="withdraw-amount">Amount ({vault.currency || 'cUSD'})</Label>
                    <Input
                      id="withdraw-amount"
                      type="number"
                      step="any"
                      min="0"
                      placeholder="0.00"
                      value={withdrawAmount}
                      onChange={(e) => setWithdrawAmount(e.target.value)}
                      disabled={isPaused || withdrawableNum <= 0 || withdrawing}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="withdraw-dest">Destination Address</Label>
                    <Input
                      id="withdraw-dest"
                      placeholder="0x..."
                      value={withdrawDestination}
                      onChange={(e) => setWithdrawDestination(e.target.value)}
                      disabled={withdrawing}
                      required
                    />
                  </div>
                  <Button type="submit" className="w-full" disabled={isPaused || withdrawing || withdrawableNum <= 0}>
                    <ArrowUpRight className="h-4 w-4 mr-2" aria-hidden="true" />
                    {withdrawing ? 'Processing...' : 'Withdraw'}
                  </Button>
                </form>

                {isPaused && isSavingsOnChain && emergencyNum > 0 && (
                  <Button variant="destructive" className="w-full" onClick={() => void handleEmergencyExit()} disabled={withdrawing}>
                    Emergency Exit Eligible Principal ({formatAmt(onChainState?.emergencyWithdrawableAmount)})
                  </Button>
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {/* Maturity Management & Contribution Schedule */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Lock className="h-4 w-4 text-primary" aria-hidden="true" />
                Maturity &amp; Tranches
              </CardTitle>
              <CardDescription>
                {onChainState
                  ? `Policy: ${POLICY_NAMES[onChainState.withdrawalPolicy]}`
                  : `Configured policy: ${String(vault.vaultConfig?.withdrawalPolicy || 'flexible').replace(/_/g, ' ')}`}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {onChainState?.withdrawalPolicy === 1 && (
                <div className="space-y-3">
                  <p className="text-sm">
                    Unlocks:{' '}
                    <strong>{new Date(onChainState.vaultMaturityAt * 1000).toLocaleString()}</strong>
                  </p>
                  {!isClosed && (
                    <form onSubmit={handleExtendMaturity} className="flex flex-wrap items-end gap-2">
                      <div className="space-y-1 flex-1 min-w-[140px]">
                        <Label htmlFor="extend-days" className="text-xs">Extend Maturity (days)</Label>
                        <Input id="extend-days" type="number" min="1" value={extendDays} onChange={(e) => setExtendDays(e.target.value)} />
                      </div>
                      <Button type="submit" variant="outline" size="sm" disabled={extending}>
                        {extending ? 'Extending...' : 'Extend Lock'}
                      </Button>
                    </form>
                  )}
                </div>
              )}

              {onChainState?.withdrawalPolicy === 2 && (
                <div className="space-y-2">
                  {onChainState.tranches.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No deposit tranches recorded yet.</p>
                  ) : (
                    onChainState.tranches.map((t) => (
                      <div key={t.trancheId} className="flex items-center justify-between text-xs border border-border rounded p-2.5">
                        <div>
                          <span className="font-semibold">Tranche #{t.trancheId}</span>
                          <p className="text-muted-foreground">Unlocks {new Date(t.unlockAt * 1000).toLocaleDateString()}</p>
                        </div>
                        <div className="text-right">
                          <span className="font-semibold">{hideValues ? '••••' : `${t.remaining} ${vault.currency}`}</span>
                          <div>
                            <Badge variant={t.isMatured ? 'default' : 'outline'} className="text-[10px]">
                              {t.isMatured ? 'Matured' : 'Locked'}
                            </Badge>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {(!onChainState || onChainState.withdrawalPolicy === 0) && (
                <p className="text-xs text-muted-foreground">
                  Flexible savings has no maturity lock. Principal can be withdrawn at any time while unpaused.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-start justify-between gap-2">
              <div>
                <CardTitle className="text-lg flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
                  Contribution Schedule
                </CardTitle>
                <CardDescription>
                  Manual reminder metadata only — MtaaDAO never auto-debits external wallets.
                </CardDescription>
              </div>
              <Button variant="outline" size="sm" onClick={() => setEditingSchedule((v) => !v)}>
                {editingSchedule ? 'Cancel' : 'Edit'}
              </Button>
            </CardHeader>
            <CardContent>
              {editingSchedule ? (
                <form onSubmit={handleSaveSchedule} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label htmlFor="edit-cadence" className="text-xs">Cadence</Label>
                      <Select value={schedCadence} onValueChange={setSchedCadence}>
                        <SelectTrigger id="edit-cadence"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="unrestricted">No schedule</SelectItem>
                          <SelectItem value="weekly">Weekly</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                          <SelectItem value="quarterly">Quarterly</SelectItem>
                          <SelectItem value="custom">Custom</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="edit-target" className="text-xs">Target ({vault.currency})</Label>
                      <Input id="edit-target" type="number" step="any" min="0" value={schedTarget} onChange={(e) => setSchedTarget(e.target.value)} />
                    </div>
                  </div>
                  {schedCadence === 'custom' && (
                    <div className="space-y-1">
                      <Label htmlFor="edit-custom-days" className="text-xs">Every (days)</Label>
                      <Input id="edit-custom-days" type="number" min="1" value={schedCustomDays} onChange={(e) => setSchedCustomDays(e.target.value)} />
                    </div>
                  )}
                  <Button type="submit" size="sm" disabled={savingSchedule}>
                    {savingSchedule ? 'Saving...' : 'Save Schedule'}
                  </Button>
                </form>
              ) : (
                <div className="space-y-2 text-sm">
                  <p>
                    Cadence:{' '}
                    <strong className="capitalize">
                      {scheduleMeta?.cadence || (onChainState ? CADENCE_NAMES[onChainState.schedule.cadence] : 'Unrestricted')}
                    </strong>
                  </p>
                  {scheduleMeta?.targetAmount && (
                    <p className="text-muted-foreground text-xs">
                      Expected contribution: {scheduleMeta.targetAmount} {vault.currency}
                    </p>
                  )}
                  {onChainState && (
                    <p className="text-muted-foreground text-xs">
                      On-chain contributions recorded: {onChainState.schedule.recordedContributions}
                    </p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        </>
        )}

        {/* Indexed Transaction History */}
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Vault Activity</CardTitle>
            <CardDescription>
              Indexed on-chain events with confirmation and canonicality states.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {transactions.length === 0 ? (
              <div className="py-10 text-center text-sm text-muted-foreground">
                <Shield className="h-8 w-8 mx-auto mb-2 text-muted-foreground/60" aria-hidden="true" />
                No vault transactions recorded yet.
              </div>
            ) : (
              <div className="divide-y divide-border">
                {transactions.map((tx) => (
                  <div
                    key={tx.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium capitalize">
                        {tx.metadata?.eventName || tx.type}
                        {tx.metadata?.trancheId !== undefined ? ` (Tranche #${tx.metadata.trancheId})` : ''}
                      </p>
                      <p className="text-xs text-muted-foreground truncate">
                        {tx.createdAt ? new Date(tx.createdAt).toLocaleString() : 'Recorded'}
                        {tx.transactionHash ? ` · ${tx.transactionHash.slice(0, 10)}...${tx.transactionHash.slice(-6)}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <Badge
                        variant={
                          tx.status === 'completed'
                            ? 'default'
                            : tx.status === 'orphaned' || tx.status === 'failed'
                            ? 'destructive'
                            : 'secondary'
                        }
                      >
                        {tx.status.replace(/_/g, ' ')}
                      </Badge>
                      <span className="text-sm font-semibold">
                        {hideValues ? '••••' : `${tx.amount} ${tx.token}`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
