import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Coins,
  Info,
  Rocket,
  TrendingUp,
} from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useToast } from '@/hooks/use-toast';
import { normalizeWalletError } from '@/hooks/useSavingsVault';
import { useMaonoVault } from '@/hooks/useMaonoVault';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';

export function YieldVaultDetailSection({
  vault,
  yieldAccounting,
  hideValues,
  onRefresh,
}: {
  vault: {
    id: string;
    name: string;
    currency?: string | null;
    address?: string | null;
    status?: string | null;
    vaultConfig?: Record<string, any> | null;
  };
  yieldAccounting: any;
  hideValues: boolean;
  onRefresh: () => Promise<void>;
}) {
  const { toast } = useToast();
  const chainId = typeof vault.vaultConfig?.chainId === 'number' ? vault.vaultConfig.chainId : 42220;
  const assetSymbol = vault.currency || 'cUSD';

  const {
    state,
    txPhase,
    pendingTxHash,
    walletAddress,
    isConnected,
    previewDeposit,
    previewRedeem,
    deployMaonoAndConfirm,
    depositAssets,
    redeemShares,
  } = useMaonoVault({
    vaultId: vault.id,
    contractAddress: vault.address,
    chainId,
    assetDecimals: yieldAccounting?.assetDecimals ?? 18,
    onSyncComplete: onRefresh,
  });

  const [depositAmt, setDepositAmt] = useState('');
  const [previewedShares, setPreviewedShares] = useState('0');
  const [redeemShareAmt, setRedeemShareAmt] = useState('');
  const [previewedAssets, setPreviewedAssets] = useState('0');
  const [redeemRecipient, setRedeemRecipient] = useState('');
  const [busy, setBusy] = useState(false);

  const [manualAddr, setManualAddr] = useState('');
  const [manualTx, setManualTx] = useState('');

  useEffect(() => {
    if (walletAddress && !redeemRecipient) setRedeemRecipient(walletAddress);
  }, [walletAddress, redeemRecipient]);

  useEffect(() => {
    let active = true;
    if (!depositAmt || parseFloat(depositAmt) <= 0) {
      setPreviewedShares('0');
      return;
    }
    previewDeposit(depositAmt)
      .then((s) => {
        if (active) setPreviewedShares(s);
      })
      .catch(() => {
        if (active) setPreviewedShares('0');
      });
    return () => {
      active = false;
    };
  }, [depositAmt, previewDeposit]);

  useEffect(() => {
    let active = true;
    if (!redeemShareAmt || parseFloat(redeemShareAmt) <= 0) {
      setPreviewedAssets('0');
      return;
    }
    previewRedeem(redeemShareAmt)
      .then((a) => {
        if (active) setPreviewedAssets(a);
      })
      .catch(() => {
        if (active) setPreviewedAssets('0');
      });
    return () => {
      active = false;
    };
  }, [redeemShareAmt, previewRedeem]);

  const needsDeployment =
    vault.status === 'DEPLOYMENT_PENDING' || vault.status === 'DEPLOYMENT_FAILED' || !vault.address;

  const fmt = (val: string | undefined, unit = assetSymbol) => {
    if (hideValues) return '••••••';
    if (val === undefined || val === null || val === '') return '—';
    const n = parseFloat(val);
    if (!Number.isFinite(n)) return '—';
    return `${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${unit}`;
  };

  const handleDeploy = async () => {
    const cfg = vault.vaultConfig || {};
    if (!cfg.factoryAddress || !cfg.assetAddress) {
      toast({
        title: 'MaonoVaultFactory not configured',
        description: 'Set MAONO_VAULT_FACTORY_ADDRESS on the server or verify manually below.',
        variant: 'destructive',
      });
      return;
    }
    setBusy(true);
    try {
      await deployMaonoAndConfirm({
        factoryAddress: cfg.factoryAddress,
        assetAddress: cfg.assetAddress,
        name: vault.name,
        symbol: cfg.symbol || `mv${assetSymbol}`,
        vaultTypeIndex: 3,
      });
      toast({ title: 'MaonoVault deployed and verified on-chain' });
    } catch (err) {
      toast({ title: 'Deployment failed', description: normalizeWalletError(err), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const handleManualConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await authClient.post(`/api/v1/wallets/vaults/${vault.id}/confirm-deployment`, {
        contractAddress: manualAddr.trim(),
        deploymentTxHash: manualTx.trim(),
        chainId,
      });
      toast({ title: 'MaonoVault deployment verified' });
      await onRefresh();
    } catch (err) {
      toast({
        title: 'Verification failed',
        description: err instanceof Error ? err.message : 'Unable to verify MaonoVault deployment',
        variant: 'destructive',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await depositAssets(depositAmt.trim());
      toast({ title: 'ERC-4626 deposit confirmed', description: `${depositAmt} ${assetSymbol} deposited.` });
      setDepositAmt('');
    } catch (err) {
      toast({ title: 'Deposit failed', description: normalizeWalletError(err), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await redeemShares(redeemShareAmt.trim(), redeemRecipient.trim() || undefined);
      toast({ title: 'Shares redeemed', description: `${redeemShareAmt} shares redeemed.` });
      setRedeemShareAmt('');
    } catch (err) {
      toast({ title: 'Redemption failed', description: normalizeWalletError(err), variant: 'destructive' });
    } finally {
      setBusy(false);
    }
  };

  const fees = yieldAccounting?.fees;
  const restrictions = state
    ? { vaultStatus: state.vaultStatus, paused: state.paused, exitsOpen: state.exitsOpen }
    : yieldAccounting?.restrictions;

  return (
    <div className="space-y-6">
      {txPhase !== 'idle' && (
        <Alert>
          <AlertDescription className="text-xs">
            ERC-4626 transaction in progress: <strong className="capitalize">{txPhase.replace(/_/g, ' ')}</strong>
            {pendingTxHash ? ` (${pendingTxHash.slice(0, 10)}...)` : ''}.
          </AlertDescription>
        </Alert>
      )}

      {/* Deployment panel if pending */}
      {needsDeployment && (
        <Card className="border-primary/40">
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Rocket className="h-5 w-5 text-primary" aria-hidden="true" />
              Deploy MaonoVault (ERC-4626)
            </CardTitle>
            <CardDescription>
              Deploy your ERC-4626 yield vault clone via MaonoVaultFactory or submit an existing deployment transaction for verification.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {vault.vaultConfig?.factoryAddress && (
              <Button onClick={() => void handleDeploy()} disabled={busy || !isConnected}>
                <Rocket className="h-4 w-4 mr-2" aria-hidden="true" />
                {busy ? 'Deploying...' : 'Deploy MaonoVault Clone'}
              </Button>
            )}
            <form onSubmit={handleManualConfirm} className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-border">
              <div className="space-y-1.5">
                <Label htmlFor="mv-addr">MaonoVault Contract Address</Label>
                <Input id="mv-addr" placeholder="0x..." value={manualAddr} onChange={(e) => setManualAddr(e.target.value)} required />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="mv-tx">Deployment Tx Hash</Label>
                <Input id="mv-tx" placeholder="0x..." value={manualTx} onChange={(e) => setManualTx(e.target.value)} required />
              </div>
              <div className="md:col-span-2">
                <Button type="submit" variant="outline" disabled={busy}>
                  <CheckCircle2 className="h-4 w-4 mr-2" aria-hidden="true" />
                  Verify &amp; Activate
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* ERC-4626 Share & NAV Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Your ERC-4626 Shares</CardDescription>
            <CardTitle className="text-xl">{fmt(state?.shareBalance ?? yieldAccounting?.shareBalance, 'Shares')}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Share Price: {fmt(state?.sharePrice ?? yieldAccounting?.sharePrice)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Your Position Value</CardDescription>
            <CardTitle className="text-xl">
              {fmt(state?.underlyingValue ?? yieldAccounting?.userPositionNav ?? yieldAccounting?.currentNav)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-0.5 text-xs text-muted-foreground">
            <div>Total Vault NAV: {fmt(state?.totalAssets ?? yieldAccounting?.totalVaultNav ?? yieldAccounting?.totalVaultAssets)}</div>
            <div>Net Contributed: {fmt(yieldAccounting?.netContributedCapital)}</div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Unrealized NAV Change</CardDescription>
            <CardTitle className="text-xl">{fmt(yieldAccounting?.unrealizedNavChange)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Realized Yield: {fmt(yieldAccounting?.realizedYield)}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Redeemable Liquidity</CardDescription>
            <CardTitle className="text-xl">{fmt(yieldAccounting?.redeemableAssets)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {restrictions?.exitsOpen === false ? 'Exits frozen (grace period active)' : 'Exits open'}
          </CardContent>
        </Card>
      </div>

      {/* Investment & Redemption */}
      {!needsDeployment && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <ArrowDownLeft className="h-4 w-4 text-primary" aria-hidden="true" />
                Deposit {assetSymbol} (Mint Shares)
              </CardTitle>
              <CardDescription>
                {state ? `Wallet balance: ${fmt(state.walletBalance)} · Max deposit: ${fmt(state.maxDeposit)}` : 'Connect wallet to preview shares and deposit.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleDeposit} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="mv-dep-amt">Amount ({assetSymbol})</Label>
                  <Input
                    id="mv-dep-amt"
                    type="number"
                    step="any"
                    min="0"
                    placeholder="0.00"
                    value={depositAmt}
                    onChange={(e) => setDepositAmt(e.target.value)}
                    disabled={!isConnected || busy || Boolean(restrictions?.paused)}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Estimated shares (previewDeposit): <strong>{previewedShares}</strong>
                  </p>
                </div>
                <Button type="submit" className="w-full" disabled={!isConnected || busy || Boolean(restrictions?.paused)}>
                  <ArrowDownLeft className="h-4 w-4 mr-2" aria-hidden="true" />
                  Deposit &amp; Mint Shares
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <ArrowUpRight className="h-4 w-4 text-primary" aria-hidden="true" />
                Redeem Shares
              </CardTitle>
              <CardDescription>
                {state ? `Max redeemable: ${fmt(state.maxRedeem, 'Shares')}` : 'Redeem ERC-4626 shares for underlying assets.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleRedeem} className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="mv-redeem-shares">Shares to Redeem</Label>
                  <Input
                    id="mv-redeem-shares"
                    type="number"
                    step="any"
                    min="0"
                    placeholder="0.00"
                    value={redeemShareAmt}
                    onChange={(e) => setRedeemShareAmt(e.target.value)}
                    disabled={!isConnected || busy || restrictions?.exitsOpen === false}
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Estimated assets (previewRedeem): <strong>{fmt(previewedAssets)}</strong>
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="mv-redeem-dest">Recipient Address</Label>
                  <Input id="mv-redeem-dest" placeholder="0x..." value={redeemRecipient} onChange={(e) => setRedeemRecipient(e.target.value)} required />
                </div>
                <Button type="submit" className="w-full" disabled={!isConnected || busy || restrictions?.exitsOpen === false}>
                  <ArrowUpRight className="h-4 w-4 mr-2" aria-hidden="true" />
                  Redeem Underlying Assets
                </Button>
              </form>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Strategy & Fee Accounting */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
              Strategy &amp; Liquidity Status
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Protocol</span>
              <span className="font-medium">{yieldAccounting?.strategy?.protocol || 'MaonoVault'}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Status</span>
              <Badge variant="outline">{restrictions?.vaultStatus || 'ACTIVE'}</Badge>
            </div>
            <Alert>
              <Info className="h-4 w-4" aria-hidden="true" />
              <AlertDescription className="text-xs">
                {yieldAccounting?.strategy?.disclosure ||
                  'External DeFi lending/LP strategy adapters are not yet attached on-chain; assets remain inside the ERC-4626 vault.'}
              </AlertDescription>
            </Alert>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg flex items-center gap-2">
              <Coins className="h-4 w-4 text-primary" aria-hidden="true" />
              Upkeep &amp; Fee Accounting (MTAA)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Monthly Upkeep</span>
              <span className="font-medium">
                {state?.monthlyUpkeepMtaa ?? fees?.monthlyUpkeepMtaa ?? '0'} MTAA ({state?.upkeepDiscountPct ?? fees?.upkeepDiscountPct ?? 0}% discount)
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Total Paid / Burned</span>
              <span className="font-medium">
                {fees?.totalUpkeepPaidMtaa ?? '0'} MTAA / {fees?.totalBurnedMtaa ?? '0'} MTAA
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Staked MTAA (Discount)</span>
              <span className="font-medium">{fees?.mtaaStaked ?? '0'} MTAA</span>
            </div>
            {fees?.nextUpkeepDueAt && (
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span>Next Upkeep Due</span>
                <span>{new Date(fees.nextUpkeepDueAt).toLocaleDateString()}</span>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
