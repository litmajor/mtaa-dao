import { useEffect, useState } from 'react';
import { authClient } from '@/utils/authClient';
import { Button } from '@/components/ui/button';
import { Plus, ShieldCheck } from 'lucide-react';

interface LoanProposal {
  id: string;
  title: string;
  description?: string;
  status?: string;
  proposalType?: string;
  executionData?: Record<string, any>;
  createdAt?: string;
  yesVotes?: number;
  noVotes?: number;
}

interface TrackRecord {
  trustScore: number;
  tier: string;
  cyclesCompleted: number;
  onTimeRate: number;
  contributionStreak: number;
  votesCast: number;
  loanLimitMultiplier: number;
  guarantorRequirement: number;
}

export default function LoanWorkspace({ daoId }: { daoId: string }) {
  const [loans, setLoans] = useState<LoanProposal[]>([]);
  const [trackRecord, setTrackRecord] = useState<TrackRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('Emergency');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const [repaymentMonths, setRepaymentMonths] = useState('6');
  const [guarantor1, setGuarantor1] = useState('');
  const [guarantor2, setGuarantor2] = useState('');
  const [voteEndTime, setVoteEndTime] = useState('');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await authClient.get<any>(`/api/v1/daos/${daoId}/proposals?limit=100`);
      const items = Array.isArray(response) ? response : (response?.data || []);
      setLoans(
        items.filter(
          (p: LoanProposal) =>
            p.proposalType?.toLowerCase() === 'loan' ||
            p.executionData?.kind === 'loan',
        ),
      );
    } catch (e: any) {
      setError(e?.message || 'Failed to load table-banking loans');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    authClient
      .get<{ trackRecord?: TrackRecord }>('/api/reputation/track-record/me')
      .then((res) => {
        if (res?.trackRecord) setTrackRecord(res.trackRecord);
      })
      .catch(() => {
        // Track record is optional enhancement
      });
  }, [daoId]);

  const createLoanProposal = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const numericAmount = Number(amount);
      const months = Number(repaymentMonths);
      const requiredGuarantors = trackRecord?.guarantorRequirement ?? 2;
      const g1 = guarantor1.trim();
      const g2 = guarantor2.trim();
      const hasValidGuarantors =
        requiredGuarantors <= 1
          ? Boolean(g1) && (!g2 || g1.toLowerCase() !== g2.toLowerCase())
          : Boolean(g1 && g2) && g1.toLowerCase() !== g2.toLowerCase();

      if (
        !title.trim() ||
        !description.trim() ||
        !currency.trim() ||
        !Number.isFinite(numericAmount) ||
        numericAmount <= 0 ||
        !Number.isFinite(months) ||
        months < 1 ||
        !hasValidGuarantors ||
        !voteEndTime
      ) {
        throw new Error(
          requiredGuarantors <= 1
            ? 'Complete title, purpose, positive amount, repayment term, voting deadline, and at least 1 guarantor.'
            : 'Complete title, purpose, positive amount, repayment term, voting deadline, and 2 distinct guarantors.',
        );
      }

      await authClient.post(`/api/v1/daos/${daoId}/proposals`, {
        title: title.trim(),
        description: description.trim(),
        proposalType: 'loan',
        voteEndTime: new Date(voteEndTime).toISOString(),
        executionData: {
          kind: 'loan',
          contractModule: 'MicroLoanFacility',
          purpose,
          amount: numericAmount,
          currency: currency.trim().toUpperCase(),
          repaymentMonths: months,
          guarantors: g2 ? [g1, g2] : [g1],
          ...(trackRecord ? {
            trackRecordSnapshot: {
              trustScore: trackRecord.trustScore,
              tier: trackRecord.tier,
              loanLimitMultiplier: trackRecord.loanLimitMultiplier,
              guarantorRequirement: trackRecord.guarantorRequirement,
            },
          } : {}),
          description: description.trim(),
        },
      });

      setShowForm(false);
      setTitle('');
      setDescription('');
      setAmount('');
      setGuarantor1('');
      setGuarantor2('');
      setVoteEndTime('');
      await load();
    } catch (e: any) {
      setError(e?.message || 'Failed to submit loan request');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-foreground">Table-Banking Loans</h2>
          <p className="text-sm text-muted-foreground">
            Member loan requests backed by 2 community guarantors (MicroLoanFacility social collateral) and group approval.
          </p>
        </div>
        <Button onClick={() => setShowForm((v) => !v)} className="min-h-11">
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Request Chama Loan
        </Button>
      </div>

      {trackRecord && (
        <div className="rounded-xl border border-border bg-card text-card-foreground p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-foreground">Your Chama Track Record &amp; Loan Power</h3>
              <p className="text-xs text-muted-foreground">
                Verified on-platform contribution &amp; governance history — no bank statement required.
              </p>
            </div>
            <span className="inline-flex items-center rounded-full bg-primary/15 px-3 py-1 text-xs font-semibold text-primary">
              {trackRecord.tier} · Trust {trackRecord.trustScore}/100
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg bg-muted/60 p-2.5">
              <div className="text-muted-foreground">Loan Multiplier</div>
              <div className="text-base font-bold text-foreground">{trackRecord.loanLimitMultiplier}x savings</div>
            </div>
            <div className="rounded-lg bg-muted/60 p-2.5">
              <div className="text-muted-foreground">On-Time Rate</div>
              <div className="text-base font-bold text-foreground">{trackRecord.onTimeRate}%</div>
            </div>
            <div className="rounded-lg bg-muted/60 p-2.5">
              <div className="text-muted-foreground">Approved Cycles</div>
              <div className="text-base font-bold text-foreground">{trackRecord.cyclesCompleted}</div>
            </div>
            <div className="rounded-lg bg-muted/60 p-2.5">
              <div className="text-muted-foreground">Guarantors Needed</div>
              <div className="text-base font-bold text-foreground">{trackRecord.guarantorRequirement} member{trackRecord.guarantorRequirement === 1 ? '' : 's'}</div>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </div>
      )}

      {showForm && (
        <div className="rounded-xl border border-border bg-card text-card-foreground p-4 sm:p-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm text-foreground sm:col-span-2">
              Loan Request Title
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Medical emergency support"
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
            <label className="text-sm text-foreground">
              Purpose
              <select
                value={purpose}
                onChange={(e) => setPurpose(e.target.value)}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              >
                <option value="Emergency">Emergency / Healthcare</option>
                <option value="Education">Education / School Fees</option>
                <option value="Business">Small Business Stock</option>
                <option value="Agriculture">Agriculture</option>
              </select>
            </label>
            <label className="text-sm text-foreground">
              Repayment Term (Months)
              <input
                type="number"
                min="1"
                max="36"
                value={repaymentMonths}
                onChange={(e) => setRepaymentMonths(e.target.value)}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
            <label className="text-sm text-foreground">
              Amount
              <input
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
            <label className="text-sm text-foreground">
              Currency
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              >
                <option value="">Select currency</option>
                <option value="cUSD">cUSD</option>
                <option value="KES">KES</option>
                <option value="USDC">USDC</option>
                <option value="USDT">USDT</option>
              </select>
            </label>
            <label className="text-sm text-foreground">
              Guarantor 1 (Member Wallet / Name)
              <input
                value={guarantor1}
                onChange={(e) => setGuarantor1(e.target.value)}
                placeholder="0x... or member name"
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
            <label className="text-sm text-foreground">
              Guarantor 2 {trackRecord?.guarantorRequirement === 1 ? '(Optional — Elder tier)' : '(Member Wallet / Name)'}
              <input
                value={guarantor2}
                onChange={(e) => setGuarantor2(e.target.value)}
                placeholder={trackRecord?.guarantorRequirement === 1 ? 'Optional second guarantor' : '0x... or member name'}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
            <label className="text-sm text-foreground sm:col-span-2">
              Repayment Plan &amp; Notes
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                className="mt-1 w-full rounded border border-input bg-background text-foreground px-3 py-2"
              />
            </label>
            <label className="text-sm text-foreground sm:col-span-2">
              Voting Deadline
              <input
                type="datetime-local"
                value={voteEndTime}
                onChange={(e) => setVoteEndTime(e.target.value)}
                className="mt-1 min-h-11 w-full rounded border border-input bg-background text-foreground px-3"
              />
            </label>
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setShowForm(false)}>Cancel</Button>
            <Button onClick={createLoanProposal} disabled={submitting}>
              {submitting ? 'Submitting…' : 'Submit Loan Request'}
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="rounded-xl border border-border bg-card p-8 text-sm text-muted-foreground">
          Loading table-banking loans…
        </div>
      ) : loans.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          No chama loan requests yet.
        </div>
      ) : (
        <div className="grid gap-3">
          {loans.map((loan) => (
            <div key={loan.id} className="rounded-xl border border-border bg-card text-card-foreground p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <div className="font-medium text-foreground">{loan.title}</div>
                  <div className="mt-1 text-sm text-muted-foreground">{loan.description}</div>
                </div>
                <span className="rounded-full bg-muted px-2.5 py-1 text-xs capitalize text-foreground self-start">
                  {loan.status || 'pending'}
                </span>
              </div>
              {loan.executionData && (
                <div className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
                  <div>
                    <span className="text-muted-foreground">Amount:</span>{' '}
                    {loan.executionData.amount} {loan.executionData.currency}
                  </div>
                  <div>
                    <span className="text-muted-foreground">Term:</span>{' '}
                    {loan.executionData.repaymentMonths || '—'} months ({loan.executionData.purpose || 'Loan'})
                  </div>
                  <div className="flex items-center gap-1">
                    <ShieldCheck className="h-4 w-4 text-emerald-500 shrink-0" aria-hidden="true" />
                    <span className="text-muted-foreground">Guarantors:</span>{' '}
                    {Array.isArray(loan.executionData.guarantors) ? loan.executionData.guarantors.length : 0}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
