import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck2,
  History,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { authClient } from '@/utils/authClient';
import { multisigTreasuryAPI } from '@/api/multisigTreasuryAPI';

export type TreasuryWithdrawalState =
  | 'authorized'
  | 'awaiting_chain'
  | 'proposed'
  | 'execution_submitted'
  | 'execution_included'
  | 'confirmed'
  | 'reconciled'
  | 'settled'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'reconciliation_required';

export interface WithdrawalAttemptHistory {
  attempt?: number;
  onchainProposalId?: string | null;
  proposalTxHash?: string | null;
  endedAs?: string;
  reason?: string | null;
  at?: string;
}

export interface WithdrawalRecord {
  id: string;
  daoId: string;
  proposalId: string;
  executionId?: string | null;
  operationId?: string | null;
  settlementMode: 'ledger' | 'onchain';
  state: TreasuryWithdrawalState;
  recipient: string;
  amount: string;
  currency: string;
  treasuryAddress?: string | null;
  chainId?: number | null;
  onchainProposalId?: string | null;
  proposalTxHash?: string | null;
  proposalBlock?: number | null;
  executionTxHash?: string | null;
  executionBlock?: number | null;
  confirmations: number;
  evidenceType?: string | null;
  evidenceReference?: string | null;
  settledBy?: string | null;
  attempt: number;
  history: WithdrawalAttemptHistory[];
  createdBy: string;
  failureReason?: string | null;
  settledAt?: string | null;
  reconciledAt?: string | null;
  accountedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface OnchainTreasuryState {
  status: string;
  controlType: string;
  address: string | null;
  chainId: number | null;
  requiredSignatures: number | null;
  verifiedAt: string | null;
  failureReason: string | null;
}

interface OnchainActionRow {
  id: string;
  action: string;
  proposalId: string | null;
  txHash: string;
  state: string;
  confirmations: number;
  failureReason: string | null;
  createdAt: string;
}

interface WithdrawalSettlementsPanelProps {
  daoId: string;
  onJumpToMultisig?: () => void;
  onSettlementChanged?: () => void;
}

const OFFICER_ROLES = new Set(['admin', 'creator', 'owner', 'elder', 'treasurer']);

const STATE_BADGE_MAP: Record<TreasuryWithdrawalState, { label: string; className: string }> = {
  authorized: {
    label: 'Authorized (Ledger)',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  awaiting_chain: {
    label: 'Awaiting On-Chain Proposal',
    className: 'bg-[#FF7F3F]/15 text-[#FF7F3F] border-[#FF7F3F]/35',
  },
  proposed: {
    label: 'Proposed On-Chain',
    className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  execution_submitted: {
    label: 'Execution Submitted',
    className: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  },
  execution_included: {
    label: 'Included (Confirming)',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  },
  confirmed: {
    label: 'Confirmed',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  reconciled: {
    label: 'Reconciled',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  settled: {
    label: 'Settled (Ledger)',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  failed: {
    label: 'Failed',
    className: 'bg-red-500/15 text-red-300 border-red-500/30',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-red-500/15 text-red-300 border-red-500/30',
  },
  expired: {
    label: 'Expired',
    className: 'bg-orange-500/15 text-orange-300 border-orange-500/30',
  },
  reconciliation_required: {
    label: 'Needs Reconciliation',
    className: 'bg-red-500/15 text-red-300 border-red-500/30',
  },
};

function explorerTxUrl(chainId: number | null | undefined, txHash: string): string {
  if (chainId === 44787) return `https://alfajores.celoscan.io/tx/${txHash}`;
  return `https://celoscan.io/tx/${txHash}`;
}

function formatAmount(amount: string, currency: string): string {
  const numeric = Number(amount);
  if (!Number.isFinite(numeric)) return `${amount} ${currency}`;
  const isKes = currency.toUpperCase() === 'KES';
  const formatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: isKes ? 0 : 2,
    maximumFractionDigits: isKes ? 2 : 4,
  }).format(numeric);
  return `${formatted} ${currency}`;
}

function truncateMiddle(value: string, lead = 8, tail = 6): string {
  if (value.length <= lead + tail + 3) return value;
  return `${value.slice(0, lead)}...${value.slice(-tail)}`;
}

export default function WithdrawalSettlementsPanel({
  daoId,
  onJumpToMultisig,
  onSettlementChanged,
}: WithdrawalSettlementsPanelProps) {
  const { toast } = useToast();
  const { address: connectedAddress, isConnected: walletConnected, chainId: walletChainId } = useAccount();
  const { switchChainAsync, isPending: switchingChain } = useSwitchChain();

  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [onchainState, setOnchainState] = useState<OnchainTreasuryState | null>(null);
  const [recentActions, setRecentActions] = useState<OnchainActionRow[]>([]);
  const [userRole, setUserRole] = useState<string>('member');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<'all' | 'actionable' | 'completed'>('all');

  // Settle ledger drawer/dialog
  const [settleTarget, setSettleTarget] = useState<WithdrawalRecord | null>(null);
  const [evidenceType, setEvidenceType] = useState<'provider' | 'manual'>('provider');
  const [evidenceReference, setEvidenceReference] = useState('');
  const [submittingLedger, setSubmittingLedger] = useState(false);

  // Inspect details dialog
  const [inspectTarget, setInspectTarget] = useState<WithdrawalRecord | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);

  // Per-item action busy states
  const [proposingId, setProposingId] = useState<string | null>(null);
  const [reopeningId, setReopeningId] = useState<string | null>(null);
  const [refreshingActionId, setRefreshingActionId] = useState<string | null>(null);

  const canOfficerAct = OFFICER_ROLES.has(userRole.toLowerCase());

  const loadSettlements = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const headers = authClient.getAuthHeaders();
      const [settlementsRes, stateRes, actionsRes, configRes] = await Promise.all([
        fetch(`/api/v1/daos/${daoId}/treasury/settlements`, {
          headers,
          credentials: 'include',
        }),
        fetch(`/api/v1/daos/${daoId}/treasury/onchain/state`, {
          headers,
          credentials: 'include',
        }).catch(() => null),
        fetch(`/api/v1/daos/${daoId}/treasury/onchain/actions?limit=25`, {
          headers,
          credentials: 'include',
        }).catch(() => null),
        multisigTreasuryAPI.getConfig(daoId).catch(() => null),
      ]);

      const settlementsJson = await settlementsRes.json();
      if (!settlementsRes.ok) {
        throw new Error(settlementsJson?.error || 'Failed to load treasury settlements');
      }
      setWithdrawals(Array.isArray(settlementsJson.withdrawals) ? settlementsJson.withdrawals : []);

      if (stateRes && stateRes.ok) {
        const stateJson = await stateRes.json();
        setOnchainState(stateJson?.data ?? null);
      }
      if (actionsRes && actionsRes.ok) {
        const actionsJson = await actionsRes.json();
        setRecentActions(Array.isArray(actionsJson?.data) ? actionsJson.data : []);
      }
      if (configRes?.userRole) {
        setUserRole(configRes.userRole);
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load withdrawal settlements');
    } finally {
      setLoading(false);
    }
  }, [daoId]);

  useEffect(() => {
    if (!daoId) return;
    void loadSettlements();
  }, [daoId, loadSettlements]);

  const filteredWithdrawals = useMemo(() => {
    if (filterMode === 'all') return withdrawals;
    if (filterMode === 'completed') {
      return withdrawals.filter((w) => w.state === 'settled' || w.state === 'reconciled');
    }
    return withdrawals.filter((w) => w.state !== 'settled' && w.state !== 'reconciled');
  }, [withdrawals, filterMode]);

  const counts = useMemo(() => {
    let actionable = 0;
    let completed = 0;
    let attention = 0;
    for (const w of withdrawals) {
      if (w.state === 'settled' || w.state === 'reconciled') completed++;
      else {
        actionable++;
        if (['failed', 'cancelled', 'expired', 'reconciliation_required'].includes(w.state)) {
          attention++;
        }
      }
    }
    return { total: withdrawals.length, actionable, completed, attention };
  }, [withdrawals]);

  async function handleInspect(withdrawal: WithdrawalRecord) {
    setInspectTarget(withdrawal);
    setInspectLoading(true);
    try {
      const res = await fetch(`/api/v1/daos/${daoId}/treasury/settlements/${withdrawal.id}`, {
        headers: authClient.getAuthHeaders(),
        credentials: 'include',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Failed to refresh withdrawal details');
      if (json.withdrawal) {
        setInspectTarget(json.withdrawal);
        setWithdrawals((prev) => prev.map((row) => (row.id === withdrawal.id ? json.withdrawal : row)));
      }
    } catch (err: any) {
      toast({
        title: 'Refresh failed',
        description: err?.message || 'Could not fetch latest withdrawal state',
        variant: 'destructive',
      });
    } finally {
      setInspectLoading(false);
    }
  }

  async function handleSettleLedger(e: React.FormEvent) {
    e.preventDefault();
    if (!settleTarget) return;
    const ref = evidenceReference.trim();
    if (!ref) {
      toast({
        title: 'Receipt reference required',
        description: 'Enter a unique M-Pesa transaction code, bank reference, or manual receipt id.',
        variant: 'destructive',
      });
      return;
    }
    setSubmittingLedger(true);
    try {
      const res = await fetch(`/api/v1/daos/${daoId}/treasury/settlements/${settleTarget.id}/settle-ledger`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authClient.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({
          evidenceType,
          evidenceReference: ref,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to record ledger settlement');
      }
      toast({
        title: 'Withdrawal settled',
        description: `Recorded ${formatAmount(settleTarget.amount, settleTarget.currency)} with evidence ${ref}.`,
      });
      setSettleTarget(null);
      setEvidenceReference('');
      await loadSettlements();
      onSettlementChanged?.();
    } catch (err: any) {
      toast({
        title: 'Could not settle withdrawal',
        description: err?.message || 'Ledger settlement failed',
        variant: 'destructive',
      });
    } finally {
      setSubmittingLedger(false);
    }
  }

  async function handleProposeOnchain(withdrawal: WithdrawalRecord) {
    if (!window.ethereum) {
      toast({
        title: 'Wallet required',
        description: 'Connect an authorized signer wallet (MetaMask / Celo wallet) to submit on-chain.',
        variant: 'destructive',
      });
      return;
    }
    setProposingId(withdrawal.id);
    try {
      const headers = {
        'Content-Type': 'application/json',
        ...authClient.getAuthHeaders(),
      };
      const prepareRes = await fetch(`/api/v1/daos/${daoId}/treasury/onchain/prepare`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({
          action: 'proposeWithdrawal',
          params: { withdrawalId: withdrawal.id },
        }),
      });
      const prepareJson = await prepareRes.json();
      if (!prepareRes.ok || !prepareJson?.data) {
        throw new Error(prepareJson?.error || 'Failed to prepare on-chain withdrawal transaction');
      }
      const prepared = prepareJson.data as {
        chainId: number;
        from: string;
        to: string;
        data: string;
        value: string;
      };

      if (walletChainId && walletChainId !== prepared.chainId && switchChainAsync) {
        await switchChainAsync({ chainId: prepared.chainId });
      }

      const { BrowserProvider } = await import('ethers');
      const provider = new BrowserProvider(window.ethereum);
      const network = await provider.getNetwork();
      if (Number(network.chainId) !== prepared.chainId) {
        throw new Error(`Switch your wallet to chain ${prepared.chainId} before signing.`);
      }
      const signer = await provider.getSigner();
      const signerAddress = await signer.getAddress();
      if (signerAddress.toLowerCase() !== prepared.from.toLowerCase()) {
        throw new Error(
          `Switch wallet to your verified signer address (${truncateMiddle(prepared.from)}) to propose this withdrawal.`
        );
      }

      const tx = await signer.sendTransaction({
        to: prepared.to,
        data: prepared.data,
        value: BigInt(prepared.value || '0x0'),
      });
      toast({
        title: 'Transaction submitted',
        description: `Waiting for on-chain confirmation (${truncateMiddle(tx.hash, 10, 8)})...`,
      });
      const receipt = await tx.wait();
      if (!receipt || receipt.status !== 1) {
        throw new Error(`On-chain transaction ${tx.hash} reverted before confirming.`);
      }

      const recordRes = await fetch(`/api/v1/daos/${daoId}/treasury/onchain/record`, {
        method: 'POST',
        headers,
        credentials: 'include',
        body: JSON.stringify({ txHash: tx.hash }),
      });
      const recordJson = await recordRes.json();
      if (!recordRes.ok) {
        throw new Error(
          recordJson?.error
            ? `${recordJson.error} (tx ${tx.hash} confirmed on-chain)`
            : `Failed to record confirmed tx ${tx.hash}`
        );
      }

      toast({
        title: 'Withdrawal proposed on-chain',
        description: 'Other signers can now confirm and execute this payout in Treasury Multisig.',
      });
      await loadSettlements();
      onSettlementChanged?.();
    } catch (err: any) {
      toast({
        title: 'On-chain proposal failed',
        description: err?.message || 'Unable to submit on-chain withdrawal proposal',
        variant: 'destructive',
      });
    } finally {
      setProposingId(null);
    }
  }

  async function handleReopen(withdrawal: WithdrawalRecord) {
    setReopeningId(withdrawal.id);
    try {
      const res = await fetch(`/api/v1/daos/${daoId}/treasury/settlements/${withdrawal.id}/reopen`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authClient.getAuthHeaders(),
        },
        credentials: 'include',
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json?.error || 'Failed to reopen withdrawal');
      }
      toast({
        title: 'Withdrawal reopened',
        description: `Attempt #${json.withdrawal?.attempt ?? withdrawal.attempt + 1} is ready for a fresh on-chain proposal.`,
      });
      await loadSettlements();
      onSettlementChanged?.();
    } catch (err: any) {
      toast({
        title: 'Could not reopen withdrawal',
        description: err?.message || 'Reopen failed',
        variant: 'destructive',
      });
    } finally {
      setReopeningId(null);
    }
  }

  async function handleRefreshAction(actionId: string) {
    setRefreshingActionId(actionId);
    try {
      const res = await fetch(`/api/v1/daos/${daoId}/treasury/onchain/actions/${actionId}/refresh`, {
        method: 'POST',
        headers: authClient.getAuthHeaders(),
        credentials: 'include',
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Failed to refresh action');
      await loadSettlements();
    } catch (err: any) {
      toast({
        title: 'Refresh failed',
        description: err?.message || 'Unable to check transaction confirmations',
        variant: 'destructive',
      });
    } finally {
      setRefreshingActionId(null);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <FileCheck2 className="h-5 w-5 text-[#FF7F3F]" />
              Withdrawal Settlements Lifecycle
            </CardTitle>
            <CardDescription>
              Track approved DAO payouts across off-chain ledger evidence and non-custodial on-chain vault reconciliation.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadSettlements()}
            disabled={loading}
          >
            <RefreshCw className={`h-4 w-4 mr-2 ${loading ? 'motion-safe:animate-spin' : ''}`} />
            Refresh
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Summary KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">Total Withdrawals</p>
              <p className="text-xl font-bold tabular-nums">{counts.total}</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">In Progress</p>
              <p className="text-xl font-bold tabular-nums text-[#FF7F3F]">{counts.actionable}</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">Settled / Reconciled</p>
              <p className="text-xl font-bold tabular-nums text-emerald-500">{counts.completed}</p>
            </div>
            <div className="rounded-lg border border-border bg-muted/40 p-3">
              <p className="text-xs text-muted-foreground">Treasury Control</p>
              <p className="text-sm font-semibold mt-1">
                {onchainState?.status === 'deployed'
                  ? `On-Chain (${onchainState.requiredSignatures ?? '?'}-sig)`
                  : 'Ledger / App Approval'}
              </p>
            </div>
          </div>

          {onchainState?.chainId && walletConnected && walletChainId !== onchainState.chainId && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  Connected wallet is on chain <strong>{walletChainId}</strong>; treasury actions require chain{' '}
                  <strong>{onchainState.chainId}</strong>.
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={switchingChain}
                  onClick={() => void switchChainAsync?.({ chainId: onchainState.chainId! })}
                >
                  {switchingChain ? 'Switching...' : 'Switch Network'}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Failed to load settlements</AlertTitle>
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{error}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => void loadSettlements()}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {/* Filter pills */}
          <div className="flex flex-wrap gap-2">
            {([
              { key: 'all', label: `All (${counts.total})` },
              { key: 'actionable', label: `Actionable (${counts.actionable})` },
              { key: 'completed', label: `Completed (${counts.completed})` },
            ] as const).map((tab) => (
              <Button
                key={tab.key}
                type="button"
                size="sm"
                variant={filterMode === tab.key ? 'primary' : 'outline'}
                onClick={() => setFilterMode(tab.key)}
              >
                {tab.label}
              </Button>
            ))}
          </div>

          {/* Settlements list */}
          {loading && withdrawals.length === 0 ? (
            <div className="py-10 text-center text-sm text-muted-foreground">Loading withdrawal settlements...</div>
          ) : filteredWithdrawals.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center">
              <p className="text-sm font-medium text-foreground">No withdrawal settlements in this view</p>
              <p className="text-xs text-muted-foreground mt-1">
                Approved DAO withdrawal proposals appear here automatically when they enter settlement.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredWithdrawals.map((w) => {
                const badge = STATE_BADGE_MAP[w.state] || {
                  label: w.state,
                  className: 'bg-muted text-muted-foreground',
                };
                const isReopenable =
                  w.settlementMode === 'onchain' &&
                  ['failed', 'cancelled', 'expired'].includes(w.state);
                const isLedgerSettleable =
                  w.settlementMode === 'ledger' && w.state === 'authorized';
                const isAwaitingChain =
                  w.settlementMode === 'onchain' && w.state === 'awaiting_chain';
                const isInChainPipeline =
                  w.settlementMode === 'onchain' &&
                  ['proposed', 'execution_submitted', 'execution_included', 'confirmed'].includes(w.state);

                return (
                  <div
                    key={w.id}
                    className="rounded-lg border border-border bg-card p-4 space-y-3"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base font-bold tabular-nums text-foreground">
                            {formatAmount(w.amount, w.currency)}
                          </span>
                          <Badge className={`border ${badge.className}`}>{badge.label}</Badge>
                          <Badge variant="outline" className="text-[11px] uppercase">
                            {w.settlementMode === 'onchain' ? 'Live Vault' : 'Ledger'}
                          </Badge>
                          {w.attempt > 1 && (
                            <Badge variant="secondary" className="text-[11px] tabular-nums">
                              Attempt #{w.attempt}
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground break-all font-mono">
                          Recipient: {w.recipient}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          Proposal: {truncateMiddle(w.proposalId, 8, 6)} · Created{' '}
                          {new Date(w.createdAt).toLocaleString()}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {isLedgerSettleable && canOfficerAct && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            onClick={() => {
                              setSettleTarget(w);
                              setEvidenceType('provider');
                              setEvidenceReference('');
                            }}
                          >
                            Record Payout Evidence
                          </Button>
                        )}

                        {isAwaitingChain && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            disabled={proposingId === w.id}
                            onClick={() => void handleProposeOnchain(w)}
                          >
                            <Wallet className="h-3.5 w-3.5 mr-1.5" />
                            {proposingId === w.id ? 'Submitting...' : 'Propose On-Chain'}
                          </Button>
                        )}

                        {isInChainPipeline && onJumpToMultisig && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            onClick={onJumpToMultisig}
                          >
                            Sign / Execute in Multisig
                          </Button>
                        )}

                        {isReopenable && canOfficerAct && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={reopeningId === w.id}
                            onClick={() => void handleReopen(w)}
                          >
                            <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                            {reopeningId === w.id ? 'Reopening...' : 'Reopen Attempt'}
                          </Button>
                        )}

                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void handleInspect(w)}
                        >
                          Details
                        </Button>
                      </div>
                    </div>

                    {/* Inline chain / evidence progress strip */}
                    {w.settlementMode === 'onchain' && (w.onchainProposalId || w.executionTxHash || w.failureReason) && (
                      <div className="rounded-md bg-muted/50 px-3 py-2 text-xs space-y-1">
                        {w.onchainProposalId && (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-muted-foreground tabular-nums">
                              On-Chain Proposal #{w.onchainProposalId} · Confirmations: {w.confirmations}
                            </span>
                            {w.proposalTxHash && (
                              <a
                                href={explorerTxUrl(w.chainId, w.proposalTxHash)}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[#FF7F3F] hover:underline font-mono"
                              >
                                Proposal Tx {truncateMiddle(w.proposalTxHash, 8, 6)}
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            )}
                          </div>
                        )}
                        {w.executionTxHash && (
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-emerald-400">Executed on-chain</span>
                            <a
                              href={explorerTxUrl(w.chainId, w.executionTxHash)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[#FF7F3F] hover:underline font-mono"
                            >
                              Execution Tx {truncateMiddle(w.executionTxHash, 8, 6)}
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        )}
                        {w.failureReason && (
                          <p className="text-red-400 flex items-center gap-1.5">
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                            <span>{w.failureReason}</span>
                          </p>
                        )}
                      </div>
                    )}

                    {w.settlementMode === 'ledger' && w.state === 'settled' && w.evidenceReference && (
                      <div className="rounded-md bg-emerald-500/10 border border-emerald-500/20 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                        <span className="text-emerald-300 flex items-center gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          Settled via <strong>{w.evidenceType || 'manual'}</strong> · Ref:{' '}
                          <code className="font-mono">{w.evidenceReference}</code>
                        </span>
                        {w.settledAt && (
                          <span className="text-muted-foreground tabular-nums">
                            {new Date(w.settledAt).toLocaleString()}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Recent signer actions audit strip */}
          {recentActions.length > 0 && (
            <div className="pt-2 border-t border-border space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" />
                  Recent Non-Custodial Signer Transactions
                </h4>
              </div>
              <div className="space-y-1.5">
                {recentActions.slice(0, 5).map((act) => (
                  <div
                    key={act.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/70 px-3 py-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {act.action}
                      </Badge>
                      <span className="text-muted-foreground tabular-nums">
                        {act.proposalId ? `Proposal #${act.proposalId}` : truncateMiddle(act.txHash)}
                      </span>
                      <Badge
                        variant={act.state === 'failed' ? 'destructive' : 'secondary'}
                        className="text-[11px]"
                      >
                        {act.state} ({act.confirmations})
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      {!['confirmed', 'reconciled', 'failed'].includes(act.state) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-xs"
                          disabled={refreshingActionId === act.id}
                          onClick={() => void handleRefreshAction(act.id)}
                        >
                          {refreshingActionId === act.id ? 'Checking...' : 'Check'}
                        </Button>
                      )}
                      <a
                        href={explorerTxUrl(onchainState?.chainId, act.txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#FF7F3F] hover:underline font-mono inline-flex items-center gap-1"
                      >
                        {truncateMiddle(act.txHash, 6, 4)}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Settle Ledger Dialog */}
      <Dialog open={Boolean(settleTarget)} onOpenChange={(open) => !open && setSettleTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Record Ledger Payout Evidence</DialogTitle>
            <DialogDescription>
              Submit proof of an off-chain payout made from M-Pesa, bank transfer, or cash custody.
            </DialogDescription>
          </DialogHeader>

          {settleTarget && (
            <form onSubmit={handleSettleLedger} className="space-y-4">
              <div className="rounded-md bg-muted/50 p-3 text-sm space-y-1">
                <p className="font-semibold tabular-nums">
                  {formatAmount(settleTarget.amount, settleTarget.currency)}
                </p>
                <p className="text-xs text-muted-foreground break-all font-mono">
                  Recipient: {settleTarget.recipient}
                </p>
              </div>

              <Alert>
                <ShieldAlert className="h-4 w-4 text-[#FF7F3F]" />
                <AlertDescription className="text-xs">
                  Governance policy: you cannot record a payout addressed to your own wallet or phone, and each receipt code can only settle one withdrawal.
                </AlertDescription>
              </Alert>

              <div className="space-y-2">
                <Label htmlFor="evidence-type">Evidence Channel</Label>
                <Select
                  value={evidenceType}
                  onValueChange={(v) => setEvidenceType(v === 'manual' ? 'manual' : 'provider')}
                >
                  <SelectTrigger id="evidence-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="provider">Payment Provider (M-Pesa / Bank ref)</SelectItem>
                    <SelectItem value="manual">Manual Officer Payout (Cash / Receipt)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="evidence-reference">Receipt / Transaction Reference</Label>
                <Input
                  id="evidence-reference"
                  value={evidenceReference}
                  onChange={(e) => setEvidenceReference(e.target.value)}
                  maxLength={200}
                  placeholder="e.g. QWE123ABC9 or BANK-REF-2026"
                  required
                />
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setSettleTarget(null)}
                  disabled={submittingLedger}
                >
                  Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={submittingLedger || !evidenceReference.trim()}>
                  {submittingLedger ? 'Recording...' : 'Confirm Settlement'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Inspect Withdrawal Details Dialog */}
      <Dialog open={Boolean(inspectTarget)} onOpenChange={(open) => !open && setInspectTarget(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Withdrawal Lifecycle Details</DialogTitle>
            <DialogDescription>
              Authoritative settlement state, chain references, and attempt history.
            </DialogDescription>
          </DialogHeader>

          {inspectTarget && (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 rounded-md border border-border p-3">
                <div>
                  <p className="text-xs text-muted-foreground">Amount</p>
                  <p className="font-semibold tabular-nums">
                    {formatAmount(inspectTarget.amount, inspectTarget.currency)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">State</p>
                  <p className="font-semibold">{STATE_BADGE_MAP[inspectTarget.state]?.label || inspectTarget.state}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Mode</p>
                  <p>{inspectTarget.settlementMode === 'onchain' ? 'Live Vault (On-Chain)' : 'Ledger Only'}</p>
                </div>
                <div>
                  <p className="text-xs text-muted-foreground">Confirmations / Attempt</p>
                  <p className="tabular-nums">
                    {inspectTarget.confirmations} confs · Attempt #{inspectTarget.attempt}
                  </p>
                </div>
              </div>

              <div className="space-y-1.5 text-xs">
                <p className="text-muted-foreground">
                  Withdrawal ID: <code className="font-mono">{inspectTarget.id}</code>
                </p>
                <p className="text-muted-foreground">
                  Proposal ID: <code className="font-mono">{inspectTarget.proposalId}</code>
                </p>
                {inspectTarget.operationId && (
                  <p className="text-muted-foreground">
                    Operation ID: <code className="font-mono">{inspectTarget.operationId}</code>
                  </p>
                )}
                <p className="text-muted-foreground break-all">
                  Recipient: <code className="font-mono">{inspectTarget.recipient}</code>
                </p>
                {inspectTarget.accountedAt && (
                  <p className="text-emerald-400">
                    Accounting finalized: {new Date(inspectTarget.accountedAt).toLocaleString()}
                  </p>
                )}
              </div>

              {inspectTarget.history && inspectTarget.history.length > 0 && (
                <div className="space-y-2 border-t border-border pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <History className="h-3.5 w-3.5" />
                    Previous Attempts
                  </p>
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {inspectTarget.history.map((h, idx) => (
                      <div key={idx} className="rounded border border-border p-2 text-xs space-y-0.5">
                        <div className="flex justify-between">
                          <span className="font-semibold tabular-nums">Attempt #{h.attempt ?? idx + 1}</span>
                          <span className="text-muted-foreground">{h.endedAs}</span>
                        </div>
                        {h.reason && <p className="text-red-400">{h.reason}</p>}
                        {h.at && <p className="text-muted-foreground">{new Date(h.at).toLocaleString()}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={inspectLoading}
                  onClick={() => void handleInspect(inspectTarget)}
                >
                  {inspectLoading ? 'Refreshing...' : 'Refresh State'}
                </Button>
                <Button type="button" variant="primary" size="sm" onClick={() => setInspectTarget(null)}>
                  Close
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
