/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Unified Multisig Treasury Flow (Frontend Orchestrator)
 * ═══════════════════════════════════════════════════════════════════════════════
 * 
 * Complete UI for multisig workflows:
 * - Create multisig (admin only)
 * - View pending approvals (all members)
 * - Sign proposals (signers)
 * - Execute after threshold (signers)
 * 
 * Uses: `/v1/daos/:daoId/treasury/multisig/*` API
 * 
 * Cartographer Pattern:
 *   STATE:   pending_approvals, multisig_config, signer_list
 *   SYSTEM:  MultisigTreasuryAPI → /v1/daos/:daoId/treasury/multisig/*
 *   SURFACE: Okedi Treasury Workspace
 */

'use client';

import React, { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { useToast } from '../ui/use-toast';
import { Badge } from '../ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import {
  Alert,
  AlertDescription,
} from '../ui/alert';
import {
  multisigTreasuryAPI,
  type MultisigApproval,
  type MultisigConfig,
  type MultisigSigner,
} from '../../api/multisigTreasuryAPI';
import { useFeatures } from '@/contexts/features-context';
import { useAccount, useSwitchChain } from 'wagmi';

// ────────────────────────────────────────────────────────────────────────────────
// COMPONENT STATE & TYPES
// ────────────────────────────────────────────────────────────────────────────────

type MultisigView = 'overview' | 'create' | 'approvals' | 'signers';

interface MultisigState {
  currentView: MultisigView;
  loading: boolean;
  error: string | null;
  approvals: MultisigApproval[];
  signers: MultisigSigner[];
  config: MultisigConfig | null;
  userRole: string | null;
  isAdmin: boolean;
}

interface CreateFormState {
  submitting: boolean;
}

interface ProposeFormState {
  recipient: string;
  amount: string;
  purpose: string;
  submitting: boolean;
}

// ────────────────────────────────────────────────────────────────────────────────
// MAIN COMPONENT
// ────────────────────────────────────────────────────────────────────────────────

export default function UnifiedMultisigTreasuryFlow({ daoId: daoIdProp }: { daoId?: string } = {}) {
  const { id: paramDaoId } = useParams<{ id: string }>();
  const daoId = daoIdProp || paramDaoId;
  const { toast } = useToast();
  const { isFeatureEnabled, loading: featuresLoading } = useFeatures();
  const { isConnected: walletConnected, chainId: walletChainId } = useAccount();
  const { switchChain, isPending: switchingChain } = useSwitchChain();

  // ─── Main state ───
  const [state, setState] = useState<MultisigState>({
    currentView: 'overview',
    loading: true,
    error: null,
    approvals: [],
    signers: [],
    config: null,
    userRole: null,
    isAdmin: false,
  });

  // ─── Create multisig form ───
  const [createForm, setCreateForm] = useState<CreateFormState>({
    submitting: false,
  });

  // ─── Propose withdrawal form ───
  const [proposeForm, setProposeForm] = useState<ProposeFormState>({
    recipient: '',
    amount: '',
    purpose: '',
    submitting: false,
  });

  // ─── Modal states ───
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [proposeModalOpen, setProposeModalOpen] = useState(false);
  const [selectedApprovalId, setSelectedApprovalId] = useState<string | null>(null);
  const [signingApprovalId, setSigningApprovalId] = useState<string | null>(null);
  const [cancellingApprovalId, setCancellingApprovalId] = useState<string | null>(null);

  // Feature gating backed by active FeaturesProvider (/api/features)
  const multisigAccessible = featuresLoading || isFeatureEnabled('defi.multisig') || isFeatureEnabled('dao.treasury');

  // ─── Load initial data (always before early return to obey Rules of Hooks) ───
  useEffect(() => {
    if (!daoId) return;
    loadData();
  }, [daoId]);

  if (!daoId) {
    return <div className="p-4 text-red-600">Invalid DAO ID</div>;
  }

  async function loadData() {
    try {
      setState((prev) => ({ ...prev, loading: true, error: null }));

      const [approvalsRes, signersRes, configRes] = await Promise.all([
        multisigTreasuryAPI.getApprovals(daoId!),
        multisigTreasuryAPI.getSigners(daoId!),
        multisigTreasuryAPI.getConfig(daoId!),
      ]);
      const userRole = configRes.userRole;

      setState((prev) => ({
        ...prev,
        approvals: approvalsRes.approvals || [],
        signers: signersRes.signers || [],
        config: configRes.config,
        userRole,
        isAdmin: ['admin', 'creator', 'owner', 'elder'].includes(userRole),
        loading: false,
      }));
    } catch (error: any) {
      console.error('Load data error:', error);
      setState((prev) => ({
        ...prev,
        error: error?.message || 'Failed to load data',
        loading: false,
      }));
      toast({
        title: 'Error',
        description: error?.message || 'Failed to load multisig data',
        variant: 'destructive',
      });
    }
  }

  // ─── Create Multisig Handler ───
  async function handleCreateMultisig() {
    if (!multisigAccessible) {
      toast({ title: 'Locked', description: 'Multisig is not available for your account', variant: 'destructive' });
      return;
    }
    try {
      const signers = state.signers.map((signer) => signer.address);
      const requiredSignatures = state.config?.requiredApprovals ?? 0;
      if (!state.config?.configured || signers.length < 2) {
        toast({
          title: 'Error',
          description: 'A deployed treasury with at least two on-chain signers is required',
          variant: 'destructive',
        });
        return;
      }

      if (requiredSignatures < 2 || requiredSignatures > signers.length) {
        toast({
          title: 'Error',
          description: 'The deployed treasury has an invalid signature threshold',
          variant: 'destructive',
        });
        return;
      }

      setCreateForm((prev) => ({ ...prev, submitting: true }));

      const result = await multisigTreasuryAPI.createMultisig(daoId!, {
        signers,
        requiredSignatures,
        chainId: state.config.chainId ?? undefined,
      });

      toast({
        title: 'Treasury verified',
        description: `Registered deployed treasury: ${result.multisigAddress}`,
      });

      setCreateModalOpen(false);
      setCreateForm({ submitting: false });

      // Reload data
      await loadData();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error?.message || 'Failed to create multisig',
        variant: 'destructive',
      });
    } finally {
      setCreateForm((prev) => ({ ...prev, submitting: false }));
    }
  }

  // ─── Propose Transfer Handler ───
  async function handleProposeTransfer() {
    if (!multisigAccessible) {
      toast({ title: 'Locked', description: 'Multisig is not available for your account', variant: 'destructive' });
      return;
    }
    try {
      if (!proposeForm.recipient || !proposeForm.amount || !proposeForm.purpose) {
        toast({
          title: 'Error',
          description: 'All fields required',
          variant: 'destructive',
        });
        return;
      }

      setProposeForm((prev) => ({ ...prev, submitting: true }));

      const result = await multisigTreasuryAPI.proposeTransfer(daoId!, {
        recipient: proposeForm.recipient,
        amount: proposeForm.amount,
        purpose: proposeForm.purpose,
      });

      toast({
        title: 'Success',
        description: 'Transfer proposal created',
      });

      setProposeModalOpen(false);
      setProposeForm({
        recipient: '',
        amount: '',
        purpose: '',
        submitting: false,
      });

      // Reload data
      await loadData();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error?.message || 'Failed to propose transfer',
        variant: 'destructive',
      });
    } finally {
      setProposeForm((prev) => ({ ...prev, submitting: false }));
    }
  }

  // ─── Sign Approval Handler ───
  async function handleSignApproval(approvalId: string) {
    if (!multisigAccessible) {
      toast({ title: 'Locked', description: 'Multisig is not available for your account', variant: 'destructive' });
      return;
    }
    try {
      setSigningApprovalId(approvalId);

      await multisigTreasuryAPI.signApproval(daoId!, approvalId);

      toast({
        title: 'Success',
        description: 'Approval signed',
      });

      // Reload data
      await loadData();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error?.message || 'Failed to sign approval',
        variant: 'destructive',
      });
    } finally {
      setSigningApprovalId(null);
    }
  }

  // ─── Execute Approval Handler ───
  async function handleExecuteApproval(approvalId: string) {
    if (!multisigAccessible) {
      toast({ title: 'Locked', description: 'Multisig is not available for your account', variant: 'destructive' });
      return;
    }
    try {
      await multisigTreasuryAPI.executeApproval(daoId!, approvalId);

      toast({
        title: 'Success',
        description: 'Approval executed',
      });

      // Reload data
      await loadData();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error?.message || 'Failed to execute approval',
        variant: 'destructive',
      });
    }
  }

  async function handleCancelApproval(approvalId: string) {
    if (!multisigAccessible) {
      toast({ title: 'Locked', description: 'Multisig is not available for your account', variant: 'destructive' });
      return;
    }
    try {
      setCancellingApprovalId(approvalId);
      await multisigTreasuryAPI.cancelApproval(daoId!, approvalId);
      toast({ title: 'Proposal cancelled', description: 'The on-chain treasury proposal was cancelled.' });
      await loadData();
    } catch (error: any) {
      toast({
        title: 'Error',
        description: error?.message || 'Failed to cancel approval',
        variant: 'destructive',
      });
    } finally {
      setCancellingApprovalId(null);
    }
  }

  // ─── Render functions ───

  function renderStatusBadge(status: string) {
    const colors: Record<string, string> = {
      pending: 'bg-yellow-100 text-yellow-800',
      submitted: 'bg-orange-100 text-orange-800',
      approved: 'bg-blue-100 text-blue-800',
      executed: 'bg-green-100 text-green-800',
      rejected: 'bg-red-100 text-red-800',
      expired: 'bg-gray-100 text-gray-800',
    };
    return (
      <Badge className={colors[status] || 'bg-gray-100 text-gray-800'}>
        {status}
      </Badge>
    );
  }

  function renderApprovalsView() {
    const currentUserIsSigner = state.signers.some((signer) => signer.isCurrentUserSigner);
    if (state.approvals.length === 0) {
      return (
        <div className="p-6 text-center text-gray-500">
          No pending approvals
        </div>
      );
    }

    return (
      <div className="space-y-3">
        {state.approvals.map((approval) => (
          <Card key={approval.id}>
            <CardContent className="pt-4">
              <div className="flex items-start justify-between mb-3">
                <div>
                  <p className="font-semibold">{approval.purpose}</p>
                  <p className="text-sm text-gray-600">
                    To: {approval.recipient}
                  </p>
                  <p className="text-sm font-mono">
                    {approval.amount} cUSD
                  </p>
                </div>
                {renderStatusBadge(approval.status)}
              </div>

              <div className="mb-3 text-sm text-gray-600">
                Independent signer approvals: {approval.currentSignatures} of {approval.requiredSignatures}
              </div>

              <div className="flex gap-2">
                {approval.status === 'submitted' && currentUserIsSigner && (
                  <Button
                    size="sm"
                    onClick={() => handleSignApproval(approval.id)}
                    disabled={signingApprovalId === approval.id}
                  >
                    {signingApprovalId === approval.id ? 'Signing...' : 'Sign'}
                  </Button>
                )}

                {approval.status === 'approved' && currentUserIsSigner && (
                  <Button
                    size="sm"
                    variant="default"
                    onClick={() => handleExecuteApproval(approval.id)}
                  >
                    Execute
                  </Button>
                )}

                {['submitted', 'approved'].includes(approval.status) && currentUserIsSigner && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleCancelApproval(approval.id)}
                    disabled={cancellingApprovalId === approval.id}
                  >
                    {cancellingApprovalId === approval.id ? 'Cancelling...' : 'Cancel'}
                  </Button>
                )}

                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedApprovalId(approval.id)}
                >
                  Details
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  function renderSignersView() {
    if (state.signers.length === 0) {
      return (
        <div className="p-6 text-center text-gray-500">
          No signers configured
        </div>
      );
    }

    return (
      <div className="space-y-2">
        {state.signers.map((signer) => (
          <Card key={signer.id}>
            <CardContent className="pt-4 pb-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="font-semibold">{signer.name || signer.address}</p>
                  <p className="text-xs text-gray-500">{signer.address}</p>
                  <p className="text-xs text-gray-600">
                    {signer.approvalsCount || 0} approvals
                  </p>
                </div>
                <Badge variant="secondary">{signer.role}</Badge>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  // ─── Main render ───

  return (
    <div className="space-y-6 p-6">
      <h2 className="text-2xl font-bold">Treasury Multisig Management</h2>

      {state.config?.chainId && walletConnected && walletChainId !== state.config.chainId && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Connected wallet is on chain <strong>{walletChainId}</strong>, but this DAO treasury is deployed on chain{' '}
              <strong>{state.config.chainId}</strong> ({state.config.chainId === 42220 ? 'Celo Mainnet' : state.config.chainId === 44787 ? 'Celo Alfajores' : `Chain ${state.config.chainId}`}).
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={switchingChain}
              onClick={() => switchChain?.({ chainId: state.config!.chainId! })}
            >
              {switchingChain ? 'Switching...' : 'Switch Network'}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {state.error && (
        <Alert variant="destructive">
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      )}

      {state.loading ? (
        <div className="text-center py-12 text-gray-500">Loading...</div>
      ) : (
        <>
          {/* Navigation Tabs */}
          <div className="flex gap-2 border-b">
            {['overview', 'approvals', 'signers', 'create'].map((view) => (
              <button
                key={view}
                onClick={() => setState((prev) => ({ ...prev, currentView: view as MultisigView }))}
                className={`px-4 py-2 font-semibold border-b-2 transition-colors ${
                  state.currentView === view
                    ? 'border-blue-600 text-blue-600'
                    : 'border-transparent text-gray-600 hover:text-gray-900'
                }`}
              >
                {view.charAt(0).toUpperCase() + view.slice(1)}
              </button>
            ))}
          </div>

          {/* Content Area */}
          <div className="min-h-96">
            {state.currentView === 'overview' && (
              <Card>
                <CardHeader>
                  <CardTitle>Multisig Overview</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="p-4 bg-gray-50 rounded">
                      <p className="text-sm text-gray-600">Total Signers</p>
                      <p className="text-2xl font-bold">{state.signers.length}</p>
                    </div>
                    <div className="p-4 bg-gray-50 rounded">
                      <p className="text-sm text-gray-600">Pending Approvals</p>
                      <p className="text-2xl font-bold">
                        {state.approvals.filter((a) => a.status === 'submitted' || a.status === 'approved').length}
                      </p>
                    </div>
                  </div>

                  <div className="rounded border p-3 text-sm">
                    <p>
                      Treasury mode:{' '}
                      <strong>{state.config?.mode ?? 'not deployed'}</strong>
                    </p>
                    {state.config?.chamaTreasuryAddress && (
                      <p className="break-all font-mono">
                        Contract: {state.config.chamaTreasuryAddress}
                      </p>
                    )}
                    {state.config?.mode !== 'LIVE_VAULT' && (
                      <p className="mt-1 text-amber-700">
                        External cUSD payouts require LIVE_VAULT mode. LEDGER_ONLY mode does not move tokens.
                      </p>
                    )}
                  </div>

                  <div className="space-y-2">
                    {state.isAdmin && (
                      <>
                        {multisigAccessible ? (
                          <>
                            <Button
                              onClick={() => setCreateModalOpen(true)}
                              className="w-full"
                            >
                              Register Deployed Treasury
                            </Button>
                            <Button
                              onClick={() => setProposeModalOpen(true)}
                              variant="outline"
                              className="w-full"
                              disabled={!state.config?.configured || state.config.mode !== 'LIVE_VAULT'}
                            >
                              Propose Transfer
                            </Button>
                          </>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            Treasury multisig actions are disabled by feature configuration (`defi.multisig`).
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {state.currentView === 'approvals' && renderApprovalsView()}

            {state.currentView === 'signers' && renderSignersView()}

            {state.currentView === 'create' && (
              <Card>
                <CardHeader>
                  <CardTitle>Register Deployed Treasury</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <Button
                      onClick={() => multisigAccessible && setCreateModalOpen(true)}
                      className="w-full"
                      disabled={!multisigAccessible}
                    >
                      {multisigAccessible ? 'Verify On-chain Configuration' : 'Multisig Unavailable'}
                    </Button>
                </CardContent>
              </Card>
            )}
          </div>
        </>
      )}

      {/* Create Multisig Modal */}
      <Dialog open={createModalOpen} onOpenChange={setCreateModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Register Deployed ChamaTreasury</DialogTitle>
            <DialogDescription>
              This verifies and registers the DAO’s existing on-chain treasury. It does not create a simulated wallet or deploy a new contract.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <p className="text-sm font-semibold">Deployed treasury configuration</p>
              <p className="break-all text-sm text-gray-600">
                Contract: {state.config?.chamaTreasuryAddress || 'Not deployed'}
              </p>
              <p className="text-sm text-gray-600">
                Chain: {state.config?.chainId ?? 'Unknown'} · Threshold: {state.config?.requiredApprovals ?? 0} of {state.signers.length}
              </p>
              <div className="space-y-1">
                {state.signers.map((signer) => (
                  <p key={signer.address} className="break-all text-sm font-mono">
                    {signer.address}
                  </p>
                ))}
              </div>
            </div>

            <div className="flex gap-2 justify-end pt-4">
              <Button
                variant="ghost"
                onClick={() => setCreateModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                onClick={handleCreateMultisig}
                disabled={
                  createForm.submitting ||
                  !state.config?.configured ||
                  state.signers.length < 2
                }
              >
                {createForm.submitting ? 'Verifying...' : 'Verify & Register'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Propose Transfer Modal */}
      <Dialog open={proposeModalOpen} onOpenChange={setProposeModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Propose Transfer</DialogTitle>
            <DialogDescription>
              Create a new transfer proposal
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div>
              <label className="block text-sm font-semibold mb-2">
                Recipient Address
              </label>
              <Input
                placeholder="0x..."
                value={proposeForm.recipient}
                onChange={(e) =>
                  setProposeForm((prev) => ({
                    ...prev,
                    recipient: e.target.value,
                  }))
                }
              />
            </div>

            <div>
              <label className="block text-sm font-semibold mb-2">
                Amount (cUSD)
              </label>
              <Input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="0.00"
                value={proposeForm.amount}
                onChange={(e) =>
                  setProposeForm((prev) => ({
                    ...prev,
                    amount: e.target.value,
                  }))
                }
              />
            </div>

            <div>
              <label className="block text-sm font-semibold mb-2">
                Purpose
              </label>
              <Textarea
                placeholder="Why is this transfer needed?"
                value={proposeForm.purpose}
                onChange={(e) =>
                  setProposeForm((prev) => ({
                    ...prev,
                    purpose: e.target.value,
                  }))
                }
              />
            </div>

            <div className="flex gap-2 justify-end pt-4">
              <Button
                variant="ghost"
                onClick={() => setProposeModalOpen(false)}
              >
                Cancel
              </Button>
              <Button
                onClick={handleProposeTransfer}
                disabled={proposeForm.submitting}
              >
                {proposeForm.submitting ? 'Proposing...' : 'Propose'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
