import React, { useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth, useAuthUser } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import MultisigWizard from '@/components/multisig/MultisigWizard';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Plus } from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useToast } from '@/hooks/use-toast';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { EmptyState, ErrorState, LoadingState, UnauthorizedState } from '@/components/ui/fintech-states';
import ConfirmDialog from '@/components/ConfirmDialog';

export default function DaoGovernancePage() {
  const { id: daoId } = useParams<{ id: string }>();
  const { identityTransition: { userId, isTransitionSettled } } = useAuth();
  const { daos, membershipState } = useDaoContext();
  const authorizedDao =
    daoId && membershipState.status === 'ready'
      ? daos.find((d) => d.id === daoId) ?? null
      : null;
  const isAuthorizedDao = Boolean(authorizedDao);

  const { data: proposals = [], isLoading, error, refetch } = useQuery({
    queryKey: ['identity', userId, 'dao', daoId, 'governance', 'proposals'],
    queryFn: ({ signal }) =>
      authClient.get<any[]>(`/api/governance/proposals?daoId=${encodeURIComponent(String(daoId))}`, { signal }),
    enabled: Boolean(daoId) && isTransitionSettled && Boolean(userId) && isAuthorizedDao,
  });

  const operational = useMemo(() => {
    const active = (proposals || []).filter((p: any) => (p.status || '').toLowerCase() === 'active');
    const nearQuorum = active.filter((p: any) => {
      const votesFor = Number(p.votesFor || 0);
      const quorum = Number(p.quorum || 0);
      if (!quorum) return false;
      return votesFor >= Math.ceil(quorum * 0.8);
    }).length;
    const blockedByTreasury = (proposals || []).filter((p: any) => p.blockers && p.blockers.includes('treasury')).length;
    const estimatedImpact = (proposals || []).reduce((sum: number, p: any) => sum + Number(p.estimatedImpactUsd || 0), 0);
    const total = (proposals || []).length;
    return { total, activeCount: active.length, nearQuorum, blockedByTreasury, estimatedImpact };
  }, [proposals]);

  const user = useAuthUser();
  const { toast } = useToast();
  const [showMultisig, setShowMultisig] = useState(false);
  const [wizardInitial, setWizardInitial] = useState<string[]>([]);
  const [wizardProposal, setWizardProposal] = useState<string | null>(null);
  const navigate = useNavigate();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmProposal, setConfirmProposal] = useState<any | null>(null);

  if (!daoId) {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Invalid community" message="No community ID was provided." />
      </div>
    );
  }

  if (!isTransitionSettled || membershipState.status === 'loading') {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <LoadingState label="Loading governance context..." />
      </div>
    );
  }

  if (membershipState.status === 'error') {
    return (
      <div className="mx-auto max-w-4xl p-6">
        <ErrorState title="Unable to load community access" message={membershipState.error} />
      </div>
    );
  }

  if (!isAuthorizedDao) {
    return (
      <div className="mx-auto max-w-4xl p-6 space-y-4">
        <UnauthorizedState
          title="Community access unavailable"
          message="You do not have an approved membership for this DAO, or the DAO is unavailable."
        />
        <Button variant="outline" onClick={() => navigate('/daos')}>
          Browse communities
        </Button>
      </div>
    );
  }

  async function queueForExecution(proposalId: string) {
    if (!user || authorizedDao?.role !== 'admin') {
      toast({
        title: 'Permission Required',
        description: 'Only DAO admins may queue treasury execution.',
        variant: 'destructive',
      });
      return;
    }

    // Execution of passed treasury payouts runs through DAO Treasury Multisig / Settlements
    toast({
      title: 'Treasury Multisig Required',
      description: 'Submit and confirm the on-chain payout inside DAO Treasury Multisig.',
    });
    navigate(`/dao/${daoId}/treasury#multisig`);
  }

  const getStatusColor = (status: string) => {
    switch (status?.toLowerCase()) {
      case 'active':
        return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200';
      case 'passed':
        return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200';
      case 'failed':
        return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200';
      case 'pending':
        return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200';
      default:
        return 'bg-gray-100 text-gray-800 dark:bg-gray-800 dark:text-gray-200';
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <WorkspaceHeader
        environment="okedi"
        title="Community decisions"
        description="Create proposals, review member votes and understand the decision state."
        actions={
          <Button className="gap-2" onClick={() => navigate(`/proposals?daoId=${daoId}`)}>
            <Plus className="w-4 h-4" />
            Create proposal
          </Button>
        }
      />
      <div className="flex flex-wrap gap-2 text-sm">
        <span className="rounded-md bg-muted px-3 py-2">Proposals: <strong>{operational.total}</strong></span>
        <span className="rounded-md bg-muted px-3 py-2">Near quorum: <strong>{operational.nearQuorum}</strong></span>
        <span className="rounded-md bg-muted px-3 py-2">Blocked: <strong>{operational.blockedByTreasury}</strong></span>
      </div>

      {/* Operational Narrative */}
      <Card>
        <CardContent className="p-4 sm:p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="text-sm text-muted-foreground">Operational Summary</div>
              <div className="text-lg font-semibold text-foreground mt-1">
                {operational.activeCount} active • {operational.nearQuorum} nearing quorum • Estimated impact: ${operational.estimatedImpact.toLocaleString()}
              </div>
              <div className="text-sm text-muted-foreground mt-1">
                {operational.blockedByTreasury > 0
                  ? `${operational.blockedByTreasury} proposals blocked by treasury policy`
                  : 'No proposals blocked by treasury'}
              </div>
            </div>
            <Button
              onClick={() => navigate(`/dao/${daoId}/treasury?open=execution-queue`)}
              className="shrink-0"
            >
              Open Treasury Execution Queue
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-4">
        {isLoading ? (
          <Card>
            <CardContent className="p-6 flex justify-center">
              <LoadingState label="Loading proposals..." />
            </CardContent>
          </Card>
        ) : error ? (
          <ErrorState
            title="Error loading proposals"
            message={error instanceof Error ? error.message : 'Unable to fetch proposals.'}
            onRetry={() => void refetch()}
          />
        ) : proposals && proposals.length > 0 ? (
          proposals.map((proposal: any) => (
            <Card key={proposal.id} className="hover:shadow-lg transition-shadow">
              <CardHeader>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex-1 min-w-0">
                    <CardTitle className="text-lg">{proposal.title}</CardTitle>
                    <p className="text-sm text-muted-foreground mt-1">
                      by {proposal.author || 'Unknown'}
                    </p>
                  </div>
                  <Badge className={getStatusColor(proposal.status)}>
                    {proposal.status || 'Pending'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-muted-foreground">{proposal.description}</p>
                
                {proposal.votesFor !== undefined && proposal.votesAgainst !== undefined && (
                  <div className="space-y-2">
                    <h4 className="text-sm font-semibold text-foreground">Vote Count</h4>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-success/10 border border-success/20 p-3 rounded">
                        <p className="text-xs text-muted-foreground">For</p>
                        <p className="text-xl font-bold text-success">
                          {proposal.votesFor}
                        </p>
                      </div>
                      <div className="bg-danger/10 border border-danger/20 p-3 rounded">
                        <p className="text-xs text-muted-foreground">Against</p>
                        <p className="text-xl font-bold text-danger">
                          {proposal.votesAgainst}
                        </p>
                      </div>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
                  <div>
                    <span className="text-xs text-muted-foreground">{proposal.createdAt && new Date(proposal.createdAt).toLocaleDateString()}</span>
                    {proposal.votesFor !== undefined && proposal.quorum !== undefined && (
                      <div className="text-xs text-muted-foreground mt-1">Quorum progress: {proposal.votesFor}/{proposal.quorum}</div>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {proposal.status === 'passed' && !proposal.executionQueued && (
                      <Button variant="outline" size="sm" onClick={() => { setConfirmProposal(proposal); setConfirmOpen(true); }}>Queue for Execution</Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => navigate(`/proposals/${proposal.id}`)}>
                      View Details
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          ))
        ) : (
          <EmptyState
            title="No proposals yet"
            description="Be the first to create a proposal for your community."
            actionLabel="Create First Proposal"
            onAction={() => navigate(`/proposals?daoId=${daoId}`)}
          />
        )}
      </div>
      {showMultisig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-3xl">
            <MultisigWizard
              initialSigners={wizardInitial}
              onClose={() => setShowMultisig(false)}
              onCreated={(m) => {
                setShowMultisig(false);
                toast({ title: 'Multisig', description: 'Multisig created/queued: ' + (m?.id || m?.address || 'ok') });
              }}
            />
          </div>
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen && Boolean(confirmProposal)}
        onClose={() => { setConfirmOpen(false); setConfirmProposal(null); }}
        title="Confirm execution"
        description={
          confirmProposal
            ? `Queue "${confirmProposal.title}" for treasury execution? Estimated impact: $${Number(confirmProposal.estimatedImpactUsd || 0).toLocaleString()}. Executing may move funds from treasury.`
            : ''
        }
        confirmLabel="Confirm & Queue"
        cancelLabel="Cancel"
        onConfirm={() => {
          const targetId = confirmProposal?.id;
          setConfirmOpen(false);
          setConfirmProposal(null);
          if (targetId) {
            void queueForExecution(targetId);
          }
        }}
      />
    </div>
  );
}
