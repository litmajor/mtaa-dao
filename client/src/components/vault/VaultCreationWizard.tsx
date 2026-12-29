import React, { useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Info,
  Lock,
  Shield,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { useAccount } from 'wagmi';
import { authClient } from '@/utils/authClient';
import { getVaultArchitectureMeta } from '@shared/vaultArchitecture';
import { normalizeWalletError, useSavingsVault } from '@/hooks/useSavingsVault';
import { useMaonoVault } from '@/hooks/useMaonoVault';

interface NetworkAssetOption {
  symbol: string;
  name: string;
  address: string;
  decimals: number;
}

interface NetworkConfigOption {
  chainId: number;
  name: string;
  networkType: 'mainnet' | 'testnet';
  savingsFactoryAddress: string | null;
  yieldFactoryAddress: string | null;
  isSavingsSupported: boolean;
  assets: NetworkAssetOption[];
}

type VaultPurposeType = 'savings' | 'locked_savings' | 'regular' | 'yield' | 'dao_treasury';
type WithdrawalPolicySlug = 'flexible' | 'vault_maturity' | 'deposit_maturity';
type CadenceSlug = 'unrestricted' | 'weekly' | 'monthly' | 'quarterly' | 'custom';

const VAULT_TYPES: Array<{
  id: VaultPurposeType;
  name: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  features: string[];
}> = [
  {
    id: 'savings',
    name: 'Savings Vault',
    description: 'Non-custodial single-asset on-chain savings with flexible or scheduled saving.',
    icon: Shield,
    features: ['On-chain custody', 'Withdraw anytime (flexible)', 'Manual schedule reminders'],
  },
  {
    id: 'locked_savings',
    name: 'Locked Savings',
    description: 'On-chain time-locked savings with enforceable vault or per-deposit maturity.',
    icon: Lock,
    features: ['On-chain lock rules', 'Vault or tranche maturity', 'No early admin penalty'],
  },
  {
    id: 'regular',
    name: 'Personal Container',
    description: 'Off-chain wallet-linked savings goal tracker. MtaaDAO never holds funds.',
    icon: Wallet,
    features: ['No contract deploy', 'Instant setup', 'Self-custody wallet'],
  },
  {
    id: 'yield',
    name: 'Yield Vault',
    description: 'Strategy vault (MaonoVault) with ERC-4626 shares.',
    icon: TrendingUp,
    features: ['ERC-4626 shares', 'Strategy allocation', 'On-chain deployment'],
  },
  {
    id: 'dao_treasury',
    name: 'DAO Treasury',
    description: 'Community-governed multisig treasury vault (ChamaTreasury).',
    icon: Users,
    features: ['Governance proposals', 'Multisig signers', 'Transparent ledger'],
  },
];

export function VaultCreationWizard({
  onClose,
  onSuccess,
  daoId,
}: {
  onClose: () => void;
  onSuccess: (vaultId: string) => void;
  daoId?: string;
}) {
  const { address, isConnected } = useAccount();

  const [step, setStep] = useState(1);
  const [networks, setNetworks] = useState<NetworkConfigOption[]>([]);
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Form state
  const [vaultType, setVaultType] = useState<VaultPurposeType>(daoId ? 'dao_treasury' : 'savings');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [chainId, setChainId] = useState<number>(42220);
  const [primaryCurrency, setPrimaryCurrency] = useState<string>('cUSD');
  const [withdrawalPolicy, setWithdrawalPolicy] = useState<WithdrawalPolicySlug>('flexible');
  const [lockDays, setLockDays] = useState<string>('30');
  const [depositLockDays, setDepositLockDays] = useState<string>('30');
  const [allowDepositsAfterLock, setAllowDepositsAfterLock] = useState(true);
  const [cadence, setCadence] = useState<CadenceSlug>('monthly');
  const [customDays, setCustomDays] = useState<string>('14');
  const [targetAmount, setTargetAmount] = useState<string>('');
  const [riskLevel, setRiskLevel] = useState<'low' | 'medium' | 'high'>('low');

  const [createdVaultId, setCreatedVaultId] = useState<string>('');

  const { deployCloneAndConfirm, txPhase } = useSavingsVault({
    vaultId: createdVaultId || 'pending',
    chainId,
  });
  const { deployMaonoAndConfirm, txPhase: maonoTxPhase } = useMaonoVault({
    vaultId: createdVaultId || 'pending',
    chainId,
  });

  useEffect(() => {
    let active = true;
    (async () => {
      setLoadingConfig(true);
      try {
        const res = await authClient.get('/api/v1/wallets/vaults/config');
        if (!active) return;
        const list: NetworkConfigOption[] = Array.isArray(res?.networks) ? res.networks : [];
        setNetworks(list);
        const preferred = list.find((n) => n.isSavingsSupported) || list[0];
        if (preferred) {
          setChainId(preferred.chainId);
          if (preferred.assets[0]) {
            setPrimaryCurrency(preferred.assets[0].symbol);
          }
        }
      } catch {
        // Fallback minimal network list if config fails
        setNetworks([]);
      } finally {
        if (active) setLoadingConfig(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const selectedNetwork = useMemo(
    () => networks.find((n) => n.chainId === chainId) || networks[0],
    [networks, chainId],
  );

  const availableAssets = useMemo(
    () => selectedNetwork?.assets || [],
    [selectedNetwork],
  );

  const selectedAssetMeta = useMemo(
    () => availableAssets.find((a) => a.symbol === primaryCurrency) || availableAssets[0],
    [availableAssets, primaryCurrency],
  );

  // Enforce locked_savings cannot use flexible policy
  useEffect(() => {
    if (vaultType === 'locked_savings' && withdrawalPolicy === 'flexible') {
      setWithdrawalPolicy('vault_maturity');
    }
  }, [vaultType, withdrawalPolicy]);

  const validateStep = (s: number): boolean => {
    setError('');
    if (s === 1) {
      if (!name.trim() || name.trim().length < 3) {
        setError('Vault name must be at least 3 characters.');
        return false;
      }
      return true;
    }
    if (s === 2) {
      if (!selectedNetwork || !selectedAssetMeta) {
        setError('Please select a supported network and asset.');
        return false;
      }
      return true;
    }
    if (s === 3) {
      if (withdrawalPolicy === 'vault_maturity') {
        const d = Number(lockDays);
        if (!Number.isFinite(d) || d <= 0 || d > 3650) {
          setError('Vault maturity lock must be between 1 and 3,650 days (10 years).');
          return false;
        }
      }
      if (withdrawalPolicy === 'deposit_maturity') {
        const d = Number(depositLockDays);
        if (!Number.isFinite(d) || d <= 0 || d > 3650) {
          setError('Per-deposit lock duration must be between 1 and 3,650 days (10 years).');
          return false;
        }
      }
      if (cadence === 'custom') {
        const cd = Number(customDays);
        if (!Number.isFinite(cd) || cd <= 0) {
          setError('Custom contribution schedule requires at least 1 day interval.');
          return false;
        }
      }
      return true;
    }
    return true;
  };

  const handleNext = () => {
    if (validateStep(step)) setStep((p) => p + 1);
  };

  const handleCreateAndDeploy = async () => {
    if (!validateStep(3)) return;
    setSubmitting(true);
    setError('');
    setStatusMessage('Saving vault configuration...');

    try {
      const vaultMaturityAt =
        withdrawalPolicy === 'vault_maturity'
          ? Math.floor(Date.now() / 1000) + Math.floor(Number(lockDays) * 86400)
          : 0;
      const defaultLockDuration =
        withdrawalPolicy === 'deposit_maturity'
          ? Math.floor(Number(depositLockDays) * 86400)
          : 0;
      const customIntervalSeconds =
        cadence === 'custom' ? Math.floor(Number(customDays) * 86400) : 0;

      const createRes = await authClient.post('/api/v1/wallets/vaults', {
        name: name.trim(),
        description: description.trim() || undefined,
        vaultType,
        primaryCurrency,
        chainId,
        riskLevel,
        daoId: daoId || undefined,
        withdrawalPolicy,
        vaultMaturityAt,
        defaultLockDuration,
        allowDepositsAfterLock,
        cadence,
        targetAmount: targetAmount.trim() || undefined,
        customIntervalSeconds,
      });

      const vaultId = String(createRes.vaultId || '');
      setCreatedVaultId(vaultId);

      // Off-chain personal container or DAO treasury is ready immediately
      if (!createRes.deploymentParams || !['savings', 'locked_savings', 'yield'].includes(vaultType)) {
        onSuccess(vaultId);
        return;
      }

      const dp = createRes.deploymentParams;
      if (!dp.factoryAddress || !isConnected || !address) {
        setStatusMessage(
          'Vault saved in DEPLOYMENT_PENDING. Connect your wallet on the vault page to deploy and verify on-chain.',
        );
        onSuccess(vaultId);
        return;
      }

      setStatusMessage('Confirm vault deployment in your wallet...');
      try {
        if (vaultType === 'yield') {
          await deployMaonoAndConfirm({
            factoryAddress: dp.factoryAddress,
            assetAddress: dp.assetAddress,
            name: name.trim(),
            symbol: dp.symbol || `mv${primaryCurrency}`,
            vaultTypeIndex: dp.vaultTypeIndex ?? 3,
          });
        } else {
          await deployCloneAndConfirm({
            factoryAddress: dp.factoryAddress,
            deploymentRef: dp.deploymentRef,
            assetAddress: dp.assetAddress,
            name: name.trim(),
            withdrawalPolicy: dp.withdrawalPolicy,
            vaultMaturityAt: dp.vaultMaturityAt,
            defaultLockDuration: dp.defaultLockDuration,
            allowDepositsAfterLock: dp.allowDepositsAfterLock,
            cadence: dp.cadence,
            targetContributionAmount: dp.targetContributionAmount,
            customIntervalSeconds: dp.customIntervalSeconds,
            decimals: selectedAssetMeta?.decimals ?? 18,
          });
        }
        onSuccess(vaultId);
      } catch (deployErr) {
        // Keep the created DEPLOYMENT_PENDING record intact and navigate to detail page for retry
        setError(
          `${normalizeWalletError(deployErr)} Your vault is saved as Pending Deployment so you can retry safely.`,
        );
        onSuccess(vaultId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create vault');
    } finally {
      setSubmitting(false);
      setStatusMessage(null);
    }
  };

  const archMeta = getVaultArchitectureMeta(vaultType);
  const visibleTypes = daoId ? VAULT_TYPES : VAULT_TYPES.filter((t) => t.id !== 'dao_treasury');

  return (
    <div className="w-full max-w-3xl mx-auto">
      <Card className="border-border bg-card text-card-foreground">
        <CardHeader>
          <CardTitle className="text-xl sm:text-2xl flex items-center gap-2">
            <Shield className="h-5 w-5 text-primary" aria-hidden="true" />
            Create Savings Vault
          </CardTitle>
          <CardDescription>
            Step {step} of 4:{' '}
            {step === 1 && 'Purpose & Name'}
            {step === 2 && 'Asset & Network'}
            {step === 3 && 'Withdrawal Policy & Schedule'}
            {step === 4 && 'Review & Deploy'}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-6">
          {/* Step Indicator */}
          <div className="flex items-center justify-between gap-2" aria-label="Creation steps">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="flex items-center flex-1 last:flex-none">
                <div
                  className={`h-8 w-8 rounded-full flex items-center justify-center text-xs font-semibold border ${
                    n <= step
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-muted text-muted-foreground border-border'
                  }`}
                >
                  {n < step ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : n}
                </div>
                {n < 4 && (
                  <div className={`h-0.5 flex-1 mx-2 ${n < step ? 'bg-primary' : 'bg-border'}`} />
                )}
              </div>
            ))}
          </div>

          {/* Step 1: Purpose & Details */}
          {step === 1 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <Label>Vault Purpose</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {visibleTypes.map((t) => {
                    const Icon = t.icon;
                    const selected = vaultType === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setVaultType(t.id)}
                        className={`text-left rounded-lg border p-3.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                          selected
                            ? 'border-primary bg-primary/10'
                            : 'border-border bg-card hover:bg-muted/40'
                        }`}
                        aria-pressed={selected}
                      >
                        <div className="flex items-start gap-2.5">
                          <Icon className="h-5 w-5 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                          <div className="min-w-0">
                            <p className="font-semibold text-sm">{t.name}</p>
                            <p className="text-xs text-muted-foreground mt-0.5">{t.description}</p>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sv-name">Vault Name *</Label>
                <Input
                  id="sv-name"
                  placeholder="e.g., School Fees 2027"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sv-desc">Description (optional)</Label>
                <Textarea
                  id="sv-desc"
                  placeholder="What are you saving toward?"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                />
              </div>
            </div>
          )}

          {/* Step 2: Single Asset & Single Network */}
          {step === 2 && (
            <div className="space-y-5">
              <Alert>
                <Info className="h-4 w-4" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  Each Savings Vault holds one supported asset on one network so custody, maturity, and reconciliation remain exact.
                </AlertDescription>
              </Alert>

              {loadingConfig ? (
                <p className="text-sm text-muted-foreground">Loading supported networks and assets...</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label htmlFor="sv-network">Network</Label>
                    <Select
                      value={String(chainId)}
                      onValueChange={(val) => {
                        const cid = Number(val);
                        setChainId(cid);
                        const net = networks.find((n) => n.chainId === cid);
                        if (net?.assets[0]) setPrimaryCurrency(net.assets[0].symbol);
                      }}
                    >
                      <SelectTrigger id="sv-network">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {networks.map((net) => (
                          <SelectItem key={net.chainId} value={String(net.chainId)}>
                            {net.name} {net.savingsFactoryAddress ? '' : '(Config pending)'}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {selectedNetwork && !selectedNetwork.savingsFactoryAddress && ['savings', 'locked_savings'].includes(vaultType) && (
                      <p className="text-xs text-muted-foreground">
                        Factory address is not yet configured in server env for {selectedNetwork.name}; vault will be saved in Pending Deployment.
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="sv-asset">Asset</Label>
                    <Select value={primaryCurrency} onValueChange={setPrimaryCurrency}>
                      <SelectTrigger id="sv-asset">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {availableAssets.map((asset) => (
                          <SelectItem key={asset.symbol} value={asset.symbol}>
                            {asset.symbol} — {asset.name} ({asset.decimals} dec)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 3: Withdrawal Policy & Contribution Schedule */}
          {step === 3 && (
            <div className="space-y-5">
              <div className="space-y-2">
                <Label>Withdrawal Policy</Label>
                <div className="grid grid-cols-1 gap-3">
                  {[
                    {
                      id: 'flexible' as const,
                      title: 'Flexible Savings',
                      desc: 'Deposit and withdraw principal at any time with no maturity lock.',
                      disabled: vaultType === 'locked_savings',
                    },
                    {
                      id: 'vault_maturity' as const,
                      title: 'Vault-Level Maturity',
                      desc: 'One shared unlock date applies to all principal in this vault. Can only be extended, never shortened.',
                      disabled: false,
                    },
                    {
                      id: 'deposit_maturity' as const,
                      title: 'Deposit-Level Maturity (Tranches)',
                      desc: 'Each deposit gets its own independent lock period and unlocks separately as a tranche.',
                      disabled: false,
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={opt.disabled}
                      onClick={() => setWithdrawalPolicy(opt.id)}
                      className={`text-left rounded-lg border p-3 transition-colors disabled:opacity-50 ${
                        withdrawalPolicy === opt.id
                          ? 'border-primary bg-primary/10'
                          : 'border-border bg-card hover:bg-muted/40'
                      }`}
                    >
                      <p className="font-semibold text-sm">{opt.title}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{opt.desc}</p>
                    </button>
                  ))}
                </div>
              </div>

              {withdrawalPolicy === 'vault_maturity' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-lg border border-border p-3.5 bg-muted/20">
                  <div className="space-y-1.5">
                    <Label htmlFor="sv-lock-days">Vault Lock Duration (days)</Label>
                    <Input
                      id="sv-lock-days"
                      type="number"
                      min="1"
                      max="3650"
                      value={lockDays}
                      onChange={(e) => setLockDays(e.target.value)}
                    />
                  </div>
                  <div className="flex items-center space-x-2 pt-5">
                    <Checkbox
                      id="sv-allow-after"
                      checked={allowDepositsAfterLock}
                      onCheckedChange={(v) => setAllowDepositsAfterLock(Boolean(v))}
                    />
                    <Label htmlFor="sv-allow-after" className="text-xs font-normal">
                      Allow additional deposits after first deposit
                    </Label>
                  </div>
                </div>
              )}

              {withdrawalPolicy === 'deposit_maturity' && (
                <div className="space-y-1.5 rounded-lg border border-border p-3.5 bg-muted/20">
                  <Label htmlFor="sv-tranche-days">Each Deposit Locks For (days)</Label>
                  <Input
                    id="sv-tranche-days"
                    type="number"
                    min="1"
                    max="3650"
                    value={depositLockDays}
                    onChange={(e) => setDepositLockDays(e.target.value)}
                  />
                </div>
              )}

              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-primary" aria-hidden="true" />
                  <Label>Contribution Schedule (Manual Reminders Only)</Label>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="sv-cadence" className="text-xs">Cadence</Label>
                    <Select value={cadence} onValueChange={(v) => setCadence(v as CadenceSlug)}>
                      <SelectTrigger id="sv-cadence">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="unrestricted">No fixed schedule</SelectItem>
                        <SelectItem value="weekly">Weekly</SelectItem>
                        <SelectItem value="monthly">Monthly</SelectItem>
                        <SelectItem value="quarterly">Quarterly</SelectItem>
                        <SelectItem value="custom">Custom interval</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {cadence === 'custom' && (
                    <div className="space-y-1.5">
                      <Label htmlFor="sv-custom-days" className="text-xs">Every (days)</Label>
                      <Input
                        id="sv-custom-days"
                        type="number"
                        min="1"
                        value={customDays}
                        onChange={(e) => setCustomDays(e.target.value)}
                      />
                    </div>
                  )}

                  <div className="space-y-1.5">
                    <Label htmlFor="sv-target" className="text-xs">Target Amount ({primaryCurrency})</Label>
                    <Input
                      id="sv-target"
                      type="number"
                      min="0"
                      step="any"
                      placeholder="Optional"
                      value={targetAmount}
                      onChange={(e) => setTargetAmount(e.target.value)}
                    />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Schedules are tracking metadata and reminders only. MtaaDAO never auto-debits your external wallet.
                </p>
              </div>
            </div>
          )}

          {/* Step 4: Review & Deploy */}
          {step === 4 && (
            <div className="space-y-4">
              <Alert>
                <Info className="h-4 w-4" aria-hidden="true" />
                <AlertDescription className="text-xs">
                  {archMeta.disclosure}
                </AlertDescription>
              </Alert>

              <div className="rounded-lg border border-border p-4 space-y-3 text-sm">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Name</span>
                  <span className="font-semibold">{name}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Type</span>
                  <Badge variant="outline">{archMeta.badgeLabel}</Badge>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Asset &amp; Network</span>
                  <span className="font-medium">
                    {primaryCurrency} on {selectedNetwork?.name || `Chain ${chainId}`}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Withdrawal Policy</span>
                  <span className="font-medium capitalize">{withdrawalPolicy.replace(/_/g, ' ')}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Schedule</span>
                  <span className="font-medium capitalize">
                    {cadence} (manual reminder{targetAmount ? ` · ${targetAmount} ${primaryCurrency}` : ''})
                  </span>
                </div>
              </div>

              {statusMessage && (
                <Alert>
                  <AlertDescription className="text-xs">{statusMessage}</AlertDescription>
                </Alert>
              )}
            </div>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertDescription className="text-xs">{error}</AlertDescription>
            </Alert>
          )}

          {/* Footer Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-4 border-t border-border">
            <div>
              {step > 1 && (
                <Button variant="outline" onClick={() => setStep((s) => s - 1)} disabled={submitting}>
                  <ArrowDownLeft className="h-4 w-4 mr-1.5" aria-hidden="true" />
                  Back
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={onClose} disabled={submitting}>
                Cancel
              </Button>
              {step < 4 ? (
                <Button onClick={handleNext}>
                  Next
                  <ArrowUpRight className="h-4 w-4 ml-1.5" aria-hidden="true" />
                </Button>
              ) : (
                <Button onClick={() => void handleCreateAndDeploy()} disabled={submitting}>
                  <CheckCircle2 className="h-4 w-4 mr-1.5" aria-hidden="true" />
                  {submitting
                    ? (txPhase !== 'idle' ? `Deploying (${txPhase})...` : maonoTxPhase !== 'idle' ? `Deploying (${maonoTxPhase})...` : 'Saving...')
                    : ['savings', 'locked_savings', 'yield'].includes(vaultType)
                    ? 'Create & Deploy Vault'
                    : 'Create Vault'}
                </Button>
              )}
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

export default VaultCreationWizard;
