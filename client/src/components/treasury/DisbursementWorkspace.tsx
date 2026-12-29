import { useEffect, useState } from 'react';
import { authClient } from '@/utils/authClient';
import { Button } from '@/components/ui/button';
import { Plus } from 'lucide-react';

interface DisbursementProposal {
  id: string;
  title: string;
  description?: string;
  status?: string;
  proposalType?: string;
  executionData?: Record<string, any>;
  createdAt?: string;
  yesVotes?: number;
  noVotes?: number;
  abstainVotes?: number;
}

export default function DisbursementWorkspace({ daoId }: { daoId: string }) {
  const [proposals, setProposals] = useState<DisbursementProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('cUSD');
  const [voteEndTime, setVoteEndTime] = useState('');
  const [withdrawalMode, setWithdrawalMode] = useState<'direct' | 'multisig' | 'rotation' | null>(null);
  const [daoType, setDaoType] = useState<string | null>(null);
  const [executions, setExecutions] = useState<any[]>([]);
  const [payouts, setPayouts] = useState<any[]>([]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authClient.get<any>(`/api/v1/daos/${daoId}/proposals?limit=100`);
      const items = Array.isArray(response) ? response : (response?.data || []);
      setProposals(items.filter((proposal: DisbursementProposal) =>
        proposal.proposalType?.toLowerCase() === 'disbursement' ||
        proposal.executionData?.kind === 'disbursement'));
      const daoResponse = await authClient.get<any>(`/api/v1/daos/${daoId}`);
      const dao = daoResponse?.data || daoResponse;
      setWithdrawalMode(typeof dao?.withdrawalMode === 'string' ? dao.withdrawalMode : null);
      setDaoType(typeof dao?.daoType === 'string' ? dao.daoType : null);
      const executionResponse = await authClient.get<any>(`/api/v1/daos/${daoId}/proposals/execution/queue`).catch(() => null);
      setExecutions(Array.isArray(executionResponse?.data)
        ? executionResponse.data
        : (Array.isArray(executionResponse) ? executionResponse : []));
      const payoutResponse = await authClient.get<any>(`/api/v1/daos/${daoId}/treasury/settlements/disbursements`).catch(() => null);
      setPayouts(Array.isArray(payoutResponse?.disbursements)
        ? payoutResponse.disbursements
        : (Array.isArray(payoutResponse?.data?.disbursements) ? payoutResponse.data.disbursements : []));
    } catch (e: any) {
      setError(e?.message || 'Failed to load disbursement proposals');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [daoId]);

  const createProposal = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const numericAmount = Number(amount);
      if (!title.trim() || !description.trim() || !recipient.trim() ||
          !Number.isFinite(numericAmount) || numericAmount <= 0 || !voteEndTime) {
        throw new Error('Complete title, purpose, recipient, amount and voting deadline');
      }
      await authClient.post(`/api/v1/daos/${daoId}/proposals`, {
        title: title.trim(),
        description: description.trim(),
        proposalType: 'disbursement',
        voteEndTime: new Date(voteEndTime).toISOString(),
        executionData: {
          kind: 'disbursement',
          recipient: recipient.trim(),
          amount: numericAmount,
          currency: currency.trim().toUpperCase(),
          description: description.trim(),
        },
      });
      setShowForm(false);
      setTitle('');
      setDescription('');
      setRecipient('');
      setAmount('');
      setVoteEndTime('');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to create disbursement proposal');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-foreground">Disbursements</h2>
          <p className="text-sm text-muted-foreground">
            Community proposals for shared-fund payments. Approval and execution are separate states.
          </p>
          {(withdrawalMode || daoType) && (
            <p className="mt-2 text-xs text-muted-foreground">
              Treasury model: {withdrawalMode === 'direct'
                ? 'direct authorization'
                : withdrawalMode === 'multisig'
                  ? 'multisig authorization'
                  : withdrawalMode === 'rotation'
                    ? 'rotation payout rules'
                    : 'not configured'}
              {daoType ? ` · DAO type: ${daoType}` : ''}
            </p>
          )}
          {withdrawalMode && (
            <p className="mt-1 text-xs text-muted-foreground">
              {withdrawalMode === 'direct'
                ? 'Direct DAOs use the direct/ledger payout handoff; proposal approval is not an external transfer.'
                : withdrawalMode === 'multisig'
                  ? 'Multisig DAOs require the existing treasury authorization/multisig flow; proposal approval is not transfer.'
                  : 'Rotation DAOs use the community-specific payout rules.'}
            </p>
          )}
        </div>
        <Button onClick={() => setShowForm((visible) => !visible)} className="min-h-11">
          <Plus className="mr-2 h-4 w-4" />
          New disbursement proposal
        </Button>
      </div>

      {error && <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">{error}</div>}

      {showForm && (
        <div className="rounded-xl border border-border bg-card text-card-foreground p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-foreground sm:col-span-2">
              Title
              <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3" />
            </label>
            <label className="text-sm text-foreground sm:col-span-2">
              Purpose and supporting description
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} className="mt-1 w-full rounded border border-input bg-background text-foreground px-3 py-2" />
            </label>
            <label className="text-sm text-foreground sm:col-span-2">
              Recipient or destination
              <input value={recipient} onChange={(e) => setRecipient(e.target.value)} className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3" />
            </label>
            <label className="text-sm text-foreground">
              Amount
              <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3" />
            </label>
            <label className="text-sm text-foreground">
              Currency
              <input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3" />
            </label>
            <label className="text-sm text-foreground sm:col-span-2">
              Voting deadline
              <input type="datetime-local" value={voteEndTime} onChange={(e) => setVoteEndTime(e.target.value)} className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3" />
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={createProposal} disabled={submitting}>{submitting ? 'Submitting…' : 'Submit proposal'}</Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground">Loading disbursement proposals…</div>
      ) : proposals.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          No disbursement proposals yet.
        </div>
      ) : (
        <div className="grid gap-3">
          {proposals.map((proposal) => (
            <div key={proposal.id} className="rounded-xl border border-border bg-card text-card-foreground p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="font-medium text-foreground">{proposal.title}</div>
                  <div className="mt-1 text-sm text-muted-foreground">{proposal.description}</div>
                </div>
                <span className="rounded-full bg-muted px-2.5 py-1 text-xs capitalize text-foreground self-start">{proposal.status || 'unknown'}</span>
              </div>
              {proposal.executionData && (
                <div className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                  <div><span className="text-muted-foreground">Amount:</span> {proposal.executionData.amount} {proposal.executionData.currency}</div>
                  <div className="break-all"><span className="text-muted-foreground">Recipient:</span> {proposal.executionData.recipient || proposal.executionData.recipients}</div>
                  <div><span className="text-muted-foreground">Votes:</span> {proposal.yesVotes ?? 0} for · {proposal.noVotes ?? 0} against</div>
                </div>
              )}
              {executions.find((execution) => execution.proposalId === proposal.id) && (
                <div className="mt-3 rounded-md bg-muted/60 p-3 text-xs text-foreground">
                  Execution state:{' '}
                  {executions.find((execution) => execution.proposalId === proposal.id)?.status || 'unknown'}
                </div>
              )}
              {payouts.filter((payout) => payout.source === 'proposal' && payout.proposalId === proposal.id).map((payout) => (
                <div key={payout.id} className="mt-2 rounded-md border border-border bg-muted/40 p-3 text-xs text-foreground">
                  <div>Payout rail: {payout.mode === 'onchain' ? 'On-chain treasury' : 'Ledger/direct payout'}</div>
                  <div>Payout state: {payout.state}</div>
                  {payout.evidence && <div className="break-all">Evidence/reference: {payout.evidence}</div>}
                  {payout.confirmation && payout.confirmation !== 'not_required' && (
                    <div>Receipt confirmation: {payout.confirmation}</div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
