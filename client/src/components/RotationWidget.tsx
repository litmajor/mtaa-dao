import React, { useState, useEffect } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { RotateCw, Clock, Wallet } from 'lucide-react';
import { authClient } from '../utils/authClient';
import { initiateMpesaContribution } from '../api/contributionsApi';

interface RotationStatus {
  daoId: string;
  daoType: string;
  durationModel: string;
  rotationFrequency: string;
  rotationContributionAmountKes?: number;
  expectedPoolKes?: number | null;
  recommendedPayoutRail?: 'mpesa' | 'on_chain';
  hasCurrentCycleKesContributions?: boolean;
  onChainPaidMembers?: number;
  stableInflowTrackingEnabled?: boolean;
  stableOutflowTrackingEnabled?: boolean;
  b2cEnabled?: boolean;
  selectionMethod: string;
  currentCycle: number;
  totalCycles?: number;
  nextRotationDate: string | null;
  treasuryBalance: string;
  treasuryCurrency?: string;
  onChainRotationStatus?: 'not_configured' | 'not_initialized' | 'initialized' | 'unknown';
  onChainRotationDetails?: {
    monthlyContribution: string;
    currency: string;
    totalMembers: number;
    chamaTreasuryAddress?: string;
    stablecoinAddress?: string;
    decimals?: number;
    chainId?: number;
  } | null;
  pendingManualPayout?: {
    cycleId: string;
    cycleNumber: number;
    recipientUserId: string;
    amount: string;
    cycleStatus: 'pending_manual_payout' | 'pending_b2c_payout';
    confirmationsReceived?: number;
    payoutStatus?: 'queued' | 'initiating' | 'accepted' | 'succeeded' | 'failed' | 'unknown' | null;
    payoutAttempt?: number | null;
    payoutMessage?: string | null;
  } | null;
  pendingOnChainPayout?: {
    cycleId: string;
    cycleNumber: number;
    recipientUserId: string;
    transactionHash?: string | null;
  } | null;
  totalMembers: number;
  cycleHistory: {
    cycleNumber: number;
    recipient: string;
    amountDistributed: string;
    currency?: string;
    status: string;
    distributedAt?: string;
  }[];
}

interface RotationWidgetProps {
  daoId: string;
}

export function RotationWidget({ daoId }: RotationWidgetProps) {
  const { isConnected: walletConnected, chainId: walletChainId } = useAccount();
  const { switchChainAsync, isPending: switchingChain } = useSwitchChain();
  const [status, setStatus] = useState<RotationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [monthlyContribution, setMonthlyContribution] = useState('');
  const [minimumParticipationBps, setMinimumParticipationBps] = useState('10000');
  const [contributionTransactionHash, setContributionTransactionHash] = useState('');
  const [showManualTxInput, setShowManualTxInput] = useState(false);
  const [paymentReference, setPaymentReference] = useState('');
  const [contributionMessage, setContributionMessage] = useState<string | null>(null);

  useEffect(() => {
    fetchRotationStatus();
    // Poll every minute for updates
    const interval = setInterval(fetchRotationStatus, 60000);
    return () => clearInterval(interval);
  }, [daoId]);

  const fetchRotationStatus = async () => {
    try {
      setLoading(true);
      const response = await authClient.fetch(`/api/dao/${daoId}/rotation/status`);
      if (!response.ok) throw new Error('Failed to fetch rotation status');
      
      const data = await response.json();
      setStatus(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load rotation status');
    } finally {
      setLoading(false);
    }
  };

  if (loading && !status) {
    return (
      <Card>
        <CardContent className="pt-6 flex items-center justify-center">
          <div className="animate-spin w-6 h-6 border-2 border-teal-500 border-t-transparent rounded-full"></div>
        </CardContent>
      </Card>
    );
  }
  if (!status || status.durationModel !== 'rotation') return null;

  const nextRotationDate = status.nextRotationDate ? new Date(status.nextRotationDate) : null;
  const daysUntilRotation = nextRotationDate && !Number.isNaN(nextRotationDate.getTime())
    ? Math.ceil((nextRotationDate.getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;
  const currency = status.treasuryCurrency || 'cUSD';
  const highValueOnChain = status.recommendedPayoutRail === 'on_chain';
  const startRotation = async () => {
    setProcessing(true);
    setError(null);
    setContributionMessage(null);
    try {
      const result = await authClient.post(`/api/dao/${daoId}/rotation/process`, {});
      if (result?.reason || result?.message) {
        setContributionMessage(result.reason || result.message);
      }
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start rotation');
    } finally {
      setProcessing(false);
    }
  };
  const completeManualPayout = async () => {
    if (!status.pendingManualPayout) return;
    setProcessing(true);
    setError(null);
    try {
      await authClient.post(
        `/api/dao/${daoId}/rotation/cycles/${status.pendingManualPayout.cycleId}/mark-paid`,
        { reference: paymentReference.trim() }
      );
      setPaymentReference('');
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm manual payout');
    } finally {
      setProcessing(false);
    }
  };
  const confirmB2cPayout = async () => {
    if (!status.pendingManualPayout) return;
    setProcessing(true);
    setError(null);
    try {
      await authClient.post(
        `/api/dao/${daoId}/rotation/cycles/${status.pendingManualPayout.cycleId}/complete`,
        {}
      );
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm M-Pesa payout');
    } finally {
      setProcessing(false);
    }
  };
  const initializeOnChainRotation = async () => {
    setProcessing(true);
    setError(null);
    try {
      await authClient.post(`/api/dao/${daoId}/rotation/initialize`, {
        monthlyContribution,
        minimumParticipationBps: Number(minimumParticipationBps),
      });
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize on-chain rotation');
    } finally {
      setProcessing(false);
    }
  };
  const recordOnChainContribution = async (txHashOverride?: string) => {
    const txHash = (txHashOverride ?? contributionTransactionHash).trim();
    if (!/^0x[0-9a-fA-F]{64}$/.test(txHash)) return;
    setProcessing(true);
    setError(null);
    try {
      await authClient.post(`/api/dao/${daoId}/rotation/contributions`, {
        transactionHash: txHash,
      });
      setContributionTransactionHash('');
      setContributionMessage('Stablecoin contribution verified and recorded on-chain.');
      await fetchRotationStatus();
    } catch (err) {
      setContributionTransactionHash(txHash);
      setShowManualTxInput(true);
      setError(err instanceof Error ? err.message : 'Failed to record stablecoin contribution');
    } finally {
      setProcessing(false);
    }
  };
  const sendAndRecordOnChainContribution = async () => {
    const details = status?.onChainRotationDetails;
    if (!details?.stablecoinAddress || !details?.chamaTreasuryAddress || !details.monthlyContribution) {
      setShowManualTxInput(true);
      setError('On-chain treasury or token details are unavailable. Submit a transaction hash manually if you already paid.');
      return;
    }
    if (!window.ethereum) {
      setShowManualTxInput(true);
      setError('No browser wallet detected. Connect MetaMask/Celo wallet or submit an existing transaction hash below.');
      return;
    }
    const targetChainId = details.chainId ?? 42220;
    setProcessing(true);
    setError(null);
    setContributionMessage(null);
    try {
      if (walletChainId && walletChainId !== targetChainId && switchChainAsync) {
        await switchChainAsync({ chainId: targetChainId });
      }
      const [{ getBrowserSignerClient }, { parseAbi, parseUnits }] = await Promise.all([
        import('@/utils/viemBrowser'),
        import('viem'),
      ]);
      const { publicClient, walletClient, accountAddress } = await getBrowserSignerClient(targetChainId);
      const amountUnits = parseUnits(details.monthlyContribution, details.decimals ?? 18);
      const hash = await walletClient.writeContract({
        account: accountAddress,
        chain: null,
        address: details.stablecoinAddress as `0x${string}`,
        abi: parseAbi(['function transfer(address to, uint256 amount) returns (bool)']),
        functionName: 'transfer',
        args: [details.chamaTreasuryAddress as `0x${string}`, amountUnits],
      });
      setContributionTransactionHash(hash);
      setContributionMessage(`Transfer submitted (${hash.slice(0, 10)}...). Waiting for on-chain confirmation...`);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (!receipt || receipt.status !== 'success') {
        throw new Error(`Stablecoin transfer ${hash} reverted on-chain.`);
      }
      await authClient.post(`/api/dao/${daoId}/rotation/contributions`, {
        transactionHash: hash,
      });
      setContributionTransactionHash('');
      setContributionMessage(`Contribution confirmed and recorded (${hash.slice(0, 10)}...).`);
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send stablecoin contribution');
    } finally {
      setProcessing(false);
    }
  };
  const submitRotationContribution = async () => {
    if (!status.rotationContributionAmountKes) return;
    setProcessing(true);
    setError(null);
    setContributionMessage(null);
    try {
      const result = await initiateMpesaContribution(daoId, {
        amountKES: status.rotationContributionAmountKes,
        currency: 'KES',
        purpose: 'monthly',
        cycle: String(status.currentCycle + 1),
        note: `Rotation cycle ${status.currentCycle + 1}`,
      });
      setContributionMessage(result.message || 'M-Pesa payment prompt sent. Waiting for payment confirmation.');
      await fetchRotationStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start M-Pesa contribution');
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Card className="border-teal-200 bg-gradient-to-br from-teal-50 to-green-50 dark:from-teal-950/30 dark:to-green-950/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-teal-700 dark:text-teal-300">
          <RotateCw className="w-5 h-5" />
          Rotation Status
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Current Cycle */}
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-xs text-muted-foreground">Current Cycle</p>
            <p className="text-2xl font-bold tabular-nums text-[#FF7F3F]">
              {status.currentCycle}/{status.totalCycles || '∞'}
            </p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">Treasury Balance</p>
            <p className="text-2xl font-bold tabular-nums text-emerald-500">
              {parseFloat(status.treasuryBalance || '0').toLocaleString()}
            </p>
            <p className="text-xs text-muted-foreground">{currency}</p>
          </div>
        </div>

        {/* Next Rotation */}
        <div className="bg-white dark:bg-gray-900 p-3 rounded-lg space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Next Rotation</span>
            <Badge variant="outline">
              {daysUntilRotation === null ? 'Not scheduled' : `${daysUntilRotation} days`}
            </Badge>
          </div>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            {nextRotationDate && !Number.isNaN(nextRotationDate.getTime())
              ? nextRotationDate.toLocaleDateString()
              : 'Set a rotation schedule to continue'}
          </p>
          <p className="text-xs text-gray-500">
            Method: <strong>{status.selectionMethod}</strong>
          </p>
        </div>

        {/* Recent Cycles */}
        {status.cycleHistory.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">Recent Cycles</p>
            <div className="space-y-1 max-h-32 overflow-y-auto">
              {status.cycleHistory.slice(-3).reverse().map(cycle => (
                <div
                  key={cycle.cycleNumber}
                  className="flex items-center justify-between text-xs p-2 bg-white dark:bg-gray-900 rounded"
                >
                  <span>
                    Cycle {cycle.cycleNumber}:{' '}
                    <Badge variant="secondary" className="text-xs">
                      {cycle.status}
                    </Badge>
                  </span>
                  <span className="font-mono">
                    {parseFloat(cycle.amountDistributed).toLocaleString()} {cycle.currency || currency}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Actions */}
        <Button size="sm" variant="outline" className="w-full" onClick={fetchRotationStatus}>
          <Clock className="w-4 h-4 mr-2" />
          Refresh Status
        </Button>

        {highValueOnChain && (
          <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
            <p className="text-sm font-medium">
              High-value cycle: estimated pool {Number(status.expectedPoolKes || 0).toLocaleString()} KES
            </p>
            <p className="text-xs text-amber-800 dark:text-amber-200">
              This exceeds the app's KES 150,000 M-Pesa B2C request ceiling. KES contributions are disabled for this cycle. MtaaDAO does not convert or custody those KES funds for the on-chain route: each member must send the configured stablecoin directly to the ChamaTreasury.
            </p>
            <p className="text-xs text-amber-800 dark:text-amber-200">
              Stable flow ledgers: inflow {status.stableInflowTrackingEnabled ? 'enabled' : 'disabled'}; outflow {status.stableOutflowTrackingEnabled ? 'enabled' : 'disabled'}.
            </p>
            {status.hasCurrentCycleKesContributions && (
              <p className="text-xs font-medium text-red-700 dark:text-red-300">
                KES payments already exist for this cycle. Reconcile or refund them before initializing or using the stablecoin rail; the app will not mix or convert them.
              </p>
            )}
          </div>
        )}

        {!highValueOnChain && !status.pendingManualPayout && !status.pendingOnChainPayout && status.rotationContributionAmountKes && (
          <div className="space-y-2 rounded-lg border border-teal-300 bg-white p-3 dark:border-teal-800 dark:bg-gray-900">
            <p className="text-sm font-medium">
              Your contribution this cycle: {status.rotationContributionAmountKes.toLocaleString()} KES
            </p>
            <p className="text-xs text-gray-600 dark:text-gray-400">
              Pay from your verified M-Pesa number. The payment is counted only after Safaricom confirms it and the DAO approval requirements are met.
            </p>
            <Button size="sm" className="w-full" onClick={submitRotationContribution} disabled={processing}>
              {processing ? 'Sending payment prompt...' : 'Pay contribution with M-Pesa'}
            </Button>
          </div>
        )}

        {!status.pendingManualPayout && !status.pendingOnChainPayout &&
          daysUntilRotation !== null && daysUntilRotation <= 0 &&
          (highValueOnChain && !status.hasCurrentCycleKesContributions
            ? (status.onChainPaidMembers || 0) >= status.totalMembers
            : !highValueOnChain && parseFloat(status.treasuryBalance || '0') > 0) && (
          <Button size="sm" className="w-full" onClick={startRotation} disabled={processing}>
            {processing ? 'Preparing payout...' : 'Prepare cycle payout'}
          </Button>
        )}

        {status.pendingOnChainPayout && (
          <div className="space-y-1 rounded-lg border border-blue-300 bg-blue-50 p-3 text-sm dark:border-blue-800 dark:bg-blue-950/30">
            <p>
              Cycle {status.pendingOnChainPayout.cycleNumber}: payout proposal sent to the DAO treasury.
              The cycle will complete after the treasury executes it.
            </p>
            {status.pendingOnChainPayout.transactionHash && (
              <p className="break-all font-mono text-xs">
                Transaction: {status.pendingOnChainPayout.transactionHash}
              </p>
            )}
          </div>
        )}

        {(highValueOnChain || !status.rotationContributionAmountKes) &&
          !status.hasCurrentCycleKesContributions &&
          status.onChainRotationStatus === 'not_initialized' && (
          <div className="space-y-2 rounded-lg border border-blue-300 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950/30">
            <p className="text-sm font-medium">Set up direct stablecoin rotation</p>
            <p className="text-xs text-gray-600 dark:text-gray-400">
              Set the exact stablecoin amount each member will contribute per cycle. This is not an FX conversion of the KES estimate. The approved members and their registered wallets will be fixed in the contract roster; later membership changes require resolving the on-chain rotation.
            </p>
            <p className="text-xs text-gray-600 dark:text-gray-400">
              M-Pesa-sized KES estimate: {Number(status.expectedPoolKes || 0).toLocaleString()} KES.
              Confirm the stablecoin amount and fees with members before initialization.
            </p>
            <label className="block text-xs" htmlFor={`rotation-contribution-${daoId}`}>
              Fixed per-member contribution (stablecoin)
            </label>
            <input
              id={`rotation-contribution-${daoId}`}
              type="number"
              min="0"
              step="any"
              value={monthlyContribution}
              onChange={(event) => setMonthlyContribution(event.target.value)}
              className="w-full rounded border px-2 py-1 text-sm dark:bg-gray-900"
            />
            <label className="block text-xs" htmlFor={`rotation-participation-${daoId}`}>
              Minimum participation (basis points)
            </label>
            <input
              id={`rotation-participation-${daoId}`}
              type="number"
              min="1"
              max="10000"
              step="1"
              value={minimumParticipationBps}
              onChange={(event) => setMinimumParticipationBps(event.target.value)}
              className="w-full rounded border px-2 py-1 text-sm dark:bg-gray-900"
            />
            <Button
              size="sm"
              className="w-full"
              onClick={initializeOnChainRotation}
              disabled={processing || !monthlyContribution || Number(monthlyContribution) <= 0}
            >
              {processing ? 'Initializing...' : 'Initialize rotation'}
            </Button>
          </div>
        )}

        {highValueOnChain &&
          (status.onChainRotationStatus === 'not_configured' || status.onChainRotationStatus === 'unknown') && (
          <p className="rounded-lg border border-red-300 bg-red-50 p-3 text-xs text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300">
            A deployed ChamaTreasury, configured RotationModule, stablecoin token, and server signer are required before this high-value cycle can accept or pay out stablecoin.
          </p>
        )}

        {(highValueOnChain || !status.rotationContributionAmountKes) &&
          !status.hasCurrentCycleKesContributions &&
          status.onChainRotationStatus === 'initialized' && (
          <div className="space-y-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
            <p className="text-xs text-foreground">
              On-chain rotation is initialized for{' '}
              <span className="tabular-nums font-semibold">
                {status.onChainRotationDetails?.totalMembers ?? 'the'}
              </span>{' '}
              members. Pay{' '}
              <strong className="tabular-nums">
                {status.onChainRotationDetails?.monthlyContribution ?? ''}{' '}
                {status.onChainRotationDetails?.currency ?? 'stablecoin'}
              </strong>{' '}
              from your registered wallet directly to the ChamaTreasury for cycle{' '}
              <span className="tabular-nums">{status.currentCycle + 1}</span>.
            </p>
            <p className="text-xs text-muted-foreground tabular-nums">
              Verified contributions: {status.onChainPaidMembers || 0}/{status.totalMembers}.
            </p>

            {status.onChainRotationDetails?.chainId &&
              walletConnected &&
              walletChainId !== status.onChainRotationDetails.chainId && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  disabled={switchingChain}
                  onClick={() =>
                    void switchChainAsync?.({
                      chainId: status.onChainRotationDetails!.chainId!,
                    })
                  }
                >
                  {switchingChain
                    ? 'Switching network...'
                    : `Switch Wallet to Chain ${status.onChainRotationDetails.chainId}`}
                </Button>
              )}

            {status.onChainRotationDetails?.stablecoinAddress &&
              status.onChainRotationDetails?.chamaTreasuryAddress && (
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  className="w-full"
                  onClick={sendAndRecordOnChainContribution}
                  disabled={processing}
                >
                  <Wallet className="w-4 h-4 mr-2" />
                  {processing
                    ? 'Signing & verifying...'
                    : `Pay ${status.onChainRotationDetails.monthlyContribution} ${status.onChainRotationDetails.currency} from Wallet`}
                </Button>
              )}

            <button
              type="button"
              onClick={() => setShowManualTxInput((prev) => !prev)}
              className="text-xs text-[#FF7F3F] hover:underline font-medium"
            >
              {showManualTxInput
                ? 'Hide manual transaction hash input'
                : 'Already transferred from another wallet? Submit transaction hash'}
            </button>

            {(showManualTxInput ||
              !status.onChainRotationDetails?.stablecoinAddress ||
              !status.onChainRotationDetails?.chamaTreasuryAddress) && (
              <div className="space-y-2 pt-1 border-t border-border/50">
                <label className="block text-xs" htmlFor={`rotation-contribution-tx-${daoId}`}>
                  Confirmed stablecoin transfer transaction hash
                </label>
                <input
                  id={`rotation-contribution-tx-${daoId}`}
                  value={contributionTransactionHash}
                  onChange={(event) => setContributionTransactionHash(event.target.value)}
                  className="w-full rounded border border-border bg-background px-2 py-1 font-mono text-xs text-foreground"
                  placeholder="0x..."
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => void recordOnChainContribution()}
                  disabled={
                    processing ||
                    !/^0x[0-9a-fA-F]{64}$/.test(contributionTransactionHash.trim())
                  }
                >
                  {processing ? 'Verifying deposit...' : 'Verify and record contribution'}
                </Button>
              </div>
            )}
          </div>
        )}

        {status.pendingManualPayout && (
          <div className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
            <p className="text-sm font-medium">
              Cycle {status.pendingManualPayout.cycleNumber}: {Number(status.pendingManualPayout.amount).toLocaleString()} KES to the recipient.
            </p>
            {status.pendingManualPayout.cycleStatus === 'pending_manual_payout' &&
            !status.b2cEnabled &&
            !status.rotationContributionAmountKes ? (
              <>
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  Send the payout manually (for example, through M-Pesa), then record its payment reference.
                </p>
                <label className="block text-xs" htmlFor={`rotation-payment-reference-${daoId}`}>
                  M-Pesa or payment reference
                </label>
                <input
                  id={`rotation-payment-reference-${daoId}`}
                  value={paymentReference}
                  onChange={(event) => setPaymentReference(event.target.value)}
                  maxLength={200}
                  className="w-full rounded border px-2 py-1 font-mono text-xs dark:bg-gray-900"
                  placeholder="e.g. QWE123ABC"
                />
                <Button
                  size="sm"
                  className="w-full"
                  onClick={completeManualPayout}
                  disabled={processing || paymentReference.trim().length < 3}
                >
                  {processing ? 'Recording payout...' : 'Mark payout as paid'}
                </Button>
              </>
            ) : (
              <>
                {!status.b2cEnabled && status.rotationContributionAmountKes && (
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    Verified M-Pesa B2C payouts are not enabled. Configure the payout service before authorizing this rotation; this cycle cannot be completed by manually entering a payment reference.
                  </p>
                )}
                {status.pendingManualPayout.payoutStatus ? (
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    {status.pendingManualPayout.payoutStatus === 'accepted' || status.pendingManualPayout.payoutStatus === 'initiating' || status.pendingManualPayout.payoutStatus === 'queued'
                      ? `Safaricom payout ${status.pendingManualPayout.payoutStatus}. The cycle will complete only after a successful result callback.`
                      : status.pendingManualPayout.payoutStatus === 'unknown'
                        ? 'Safaricom request outcome is unknown. Do not retry; reconcile this payout before taking further action.'
                        : status.pendingManualPayout.payoutMessage || `Payout status: ${status.pendingManualPayout.payoutStatus}.`}
                  </p>
                ) : status.pendingManualPayout.confirmationsReceived ? (
                  <p className="text-xs text-amber-800 dark:text-amber-200">
                    First confirmation recorded. An active member with the other required role must confirm this payout.
                  </p>
                ) : null}
                {status.b2cEnabled &&
                  (!status.pendingManualPayout.payoutStatus || status.pendingManualPayout.payoutStatus === 'failed') && (
                  <Button
                    size="sm"
                    className="w-full"
                    onClick={confirmB2cPayout}
                    disabled={processing}
                  >
                    {processing ? 'Confirming payout...' : status.pendingManualPayout.confirmationsReceived
                      ? 'Confirm as second role'
                      : status.pendingManualPayout.payoutStatus === 'failed'
                        ? 'Retry with fresh confirmations'
                        : 'Record first confirmation'}
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {contributionMessage && (
          <div className="text-xs text-green-700 bg-green-50 dark:bg-green-900/20 p-2 rounded">
            {contributionMessage}
          </div>
        )}

        {error && (
          <div className="text-xs text-red-600 bg-red-50 dark:bg-red-900/20 p-2 rounded">
            {error}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default RotationWidget;
