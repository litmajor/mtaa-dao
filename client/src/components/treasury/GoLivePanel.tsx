import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import { AlertCircle, CheckCircle2, Circle, Loader2, RefreshCw, Rocket, ShieldCheck } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useToast } from '@/components/ui/use-toast';
import { multisigTreasuryAPI } from '@/api/multisigTreasuryAPI';
import {
  type GovernanceVote,
  type PreparedTx,
  createVote,
  listVotes,
  sendPrepared,
  signSignerAction,
  treasuryFetch,
} from '@/lib/treasuryChain';
import {
  type ActivationLike,
  READINESS_HINTS,
  activationStatusLabel,
  chainSteps,
  unusedPassedVotes,
} from '@/lib/treasuryUi';

interface Readiness {
  ready: boolean;
  blockers: Array<{ code: string; message: string }>;
  warnings: Array<{ code: string; message: string }>;
}
interface Activation extends ActivationLike {
  createdAt: string;
  activatedAt?: string | null;
  ledgerBalanceSnapshot?: string | null;
}
interface RosterEntry { address: string; userId: string | null; name: string | null }

const OFFICER_ROLES = new Set(['elder', 'admin', 'treasurer', 'owner']);
const tone = (t: 'neutral' | 'good' | 'warn' | 'bad') =>
  t === 'good' ? 'default' : t === 'bad' ? 'destructive' : t === 'warn' ? 'secondary' : 'outline';

export default function GoLivePanel({ daoId, onChanged }: { daoId: string; onChanged?: () => void }) {
  const { toast } = useToast();
  const { address: wallet } = useAccount();
  const { switchChainAsync } = useSwitchChain();

  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [activations, setActivations] = useState<Activation[]>([]);
  const [votes, setVotes] = useState<GovernanceVote[]>([]);
  const [roster, setRoster] = useState<RosterEntry[]>([]);
  const [role, setRole] = useState('member');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedVote, setSelectedVote] = useState('');
  const [amount, setAmount] = useState('');

  const isOfficer = OFFICER_ROLES.has(role.toLowerCase());
  const isSigner = !!wallet && roster.some((r) => r.address.toLowerCase() === wallet.toLowerCase());
  const live = activations.find((a) => a.status === 'activated') ?? null;
  const open = activations.find((a) => a.status === 'requested' || a.status === 'proposed') ?? null;
  const freeVotes = useMemo(
    () => unusedPassedVotes(votes, 'treasury_activation', activations.filter((a) => !['cancelled', 'failed'].includes(a.status)).map((a) => a.governanceProposalId || '')),
    [votes, activations]
  );
  const pendingVotes = votes.filter((v) => v.proposalType === 'treasury_activation' && v.status === 'active');

  const load = useCallback(async () => {
    setLoading(true);
    const [r, a, v, h, cfg] = await Promise.allSettled([
      treasuryFetch<{ readiness: Readiness }>(daoId, '/activation/readiness'),
      treasuryFetch<{ activations: Activation[] }>(daoId, '/activation'),
      listVotes(daoId),
      treasuryFetch<{ health: { roster: RosterEntry[] } }>(daoId, '/signers/health'),
      multisigTreasuryAPI.getConfig(daoId),
    ]);
    if (r.status === 'fulfilled') { setReadiness(r.value.readiness); setReadinessError(null); }
    else setReadinessError((r.reason as Error).message);
    if (a.status === 'fulfilled') setActivations(a.value.activations);
    if (v.status === 'fulfilled') setVotes(v.value);
    if (h.status === 'fulfilled') setRoster(h.value.health.roster);
    if (cfg.status === 'fulfilled' && (cfg.value as any)?.userRole) setRole((cfg.value as any).userRole);
    setLoading(false);
  }, [daoId]);

  useEffect(() => { void load(); }, [load]);

  async function run(key: string, title: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
      await load();
      onChanged?.();
    } catch (err: any) {
      toast({ title, description: err?.message || 'Something went wrong', variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  }

  const startVote = () => run('vote', 'Could not start the vote', async () => {
    await createVote(daoId, {
      type: 'treasury_activation',
      title: 'Switch the treasury to live mode',
      description:
        'Move this DAO from ledger records to the on-chain treasury. It cannot be undone. From then on payouts need signer approvals, and the ledger is closed. The treasury starts empty and is funded from members\' own wallets.',
    });
    toast({ title: 'Vote started', description: 'Members can vote now. Come back when it passes.' });
  });

  const requestActivation = () => run('request', 'Could not request the switch', async () => {
    await treasuryFetch(daoId, '/activation/request', { method: 'POST', body: { governanceProposalId: selectedVote } });
    setSelectedVote('');
    toast({ title: 'Switch requested', description: 'A signer can now propose it on chain.' });
  });

  const propose = (a: Activation) => run(`propose-${a.id}`, 'Could not propose', async () => {
    const res = await treasuryFetch<{ transaction: PreparedTx }>(daoId, `/activation/${a.id}/prepare`, { method: 'POST' });
    const hash = await sendPrepared(res.transaction, (id) => switchChainAsync({ chainId: id }));
    await treasuryFetch(daoId, '/onchain/record', { method: 'POST', body: { txHash: hash } });
    await treasuryFetch(daoId, '/activation/sync', { method: 'POST' });
    toast({ title: 'Proposed on chain', description: 'The other signers can confirm it now.' });
  });

  const chainStep = (a: Activation, action: 'confirmProposal' | 'executeProposal' | 'cancelProposal', done: string) =>
    run(`${action}-${a.id}`, 'On-chain step failed', async () => {
      await signSignerAction(daoId, action, { proposalId: a.onchainProposalId }, (id) => switchChainAsync({ chainId: id }));
      await treasuryFetch(daoId, '/activation/sync', { method: 'POST' });
      toast({ title: done });
    });

  const cancel = (a: Activation) => run(`cancel-${a.id}`, 'Could not cancel', async () => {
    await treasuryFetch(daoId, `/activation/${a.id}/cancel`, { method: 'POST' });
  });

  const deposit = () => run('deposit', 'Deposit failed', async () => {
    const prep = await treasuryFetch<{ chainId: number; from: string; transactions: Array<{ step: string; to: string; data: string; value: string }> }>(
      daoId, '/activation/deposit/prepare', { method: 'POST', body: { amount } });
    let last = '';
    for (const t of prep.transactions) {
      toast({ title: t.step === 'approve' ? 'Step 1: allow the treasury to take your deposit' : 'Sending your deposit' });
      last = await sendPrepared({ chainId: prep.chainId, from: prep.from, ...t }, (id) => switchChainAsync({ chainId: id }));
    }
    const rec = await treasuryFetch<{ amount: string }>(daoId, '/activation/deposit/record', { method: 'POST', body: { txHash: last } });
    setAmount('');
    toast({ title: 'Deposit recorded', description: `${rec.amount} added to the treasury.` });
  });

  if (loading) {
    return <Card><CardContent className="py-10 flex items-center justify-center text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin mr-2" />Loading treasury mode…</CardContent></Card>;
  }

  // ----- already live: funding -----
  if (live) {
    const st = activationStatusLabel(live);
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" />Live treasury <Badge variant={tone(st.tone)}>{st.label}</Badge></CardTitle>
          <CardDescription>
            Payouts now need signer approvals on chain. The ledger is closed for this DAO.
            {live.ledgerBalanceSnapshot ? ` The ledger balance when it switched was ${live.ledgerBalanceSnapshot}. The live treasury started empty, so move funds in below.` : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Label htmlFor="dep-amount">Add funds from your own wallet (stablecoin)</Label>
          <div className="flex gap-2 max-w-sm">
            <Input id="dep-amount" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Button onClick={deposit} disabled={!amount || busy === 'deposit' || !wallet}>
              {busy === 'deposit' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Deposit'}
            </Button>
          </div>
          {!wallet && <p className="text-xs text-muted-foreground">Connect your wallet to deposit.</p>}
          <p className="text-xs text-muted-foreground">Need stablecoin? Buy it into your own wallet first, then deposit it here. Two wallet confirmations may be needed the first time.</p>
        </CardContent>
      </Card>
    );
  }

  const st = activationStatusLabel(open);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Rocket className="h-5 w-5" />Go live <Badge variant={tone(st.tone)}>{st.label}</Badge></CardTitle>
        <CardDescription>
          Ledger mode records payouts by hand. Live mode puts the money in a contract that only your signers can move. It is a one-way switch, so the DAO votes first.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {readinessError && (
          <Alert><AlertCircle className="h-4 w-4" /><AlertTitle>Cannot check yet</AlertTitle><AlertDescription>{readinessError}</AlertDescription></Alert>
        )}

        {readiness && (
          <div className="space-y-2" aria-label="Readiness">
            {readiness.blockers.length === 0 ? (
              <p className="flex items-center gap-2 text-sm"><CheckCircle2 className="h-4 w-4 text-green-600" />Everything needed is in place.</p>
            ) : readiness.blockers.map((b) => (
              <Alert key={b.code} variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertTitle>{b.message}</AlertTitle>
                {READINESS_HINTS[b.code] && <AlertDescription>{READINESS_HINTS[b.code]}</AlertDescription>}
              </Alert>
            ))}
            {readiness.warnings.map((w) => (
              <Alert key={w.code}><AlertCircle className="h-4 w-4" /><AlertTitle>Worth knowing</AlertTitle><AlertDescription>{w.message}</AlertDescription></Alert>
            ))}
          </div>
        )}

        {!open && (
          <div className="space-y-3">
            {freeVotes.length > 0 ? (
              <div className="space-y-2">
                <Label htmlFor="golive-vote">The DAO approved it. Choose the vote</Label>
                <select id="golive-vote" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={selectedVote} onChange={(e) => setSelectedVote(e.target.value)}>
                  <option value="">Select a passed vote</option>
                  {freeVotes.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
                </select>
                <Button onClick={requestActivation} disabled={!selectedVote || !isOfficer || !readiness?.ready || busy === 'request'}>
                  {busy === 'request' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Request the switch'}
                </Button>
                {!isOfficer && <p className="text-xs text-muted-foreground">Only an elder or treasurer can request it.</p>}
              </div>
            ) : pendingVotes.length > 0 ? (
              <p className="text-sm text-muted-foreground">A vote is open: “{pendingVotes[0].title}”. When it passes, come back here.</p>
            ) : (
              <Button variant="outline" onClick={startVote} disabled={!isOfficer || busy === 'vote'}>
                {busy === 'vote' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Start the DAO vote'}
              </Button>
            )}
          </div>
        )}

        {open && (
          <div className="space-y-4">
            <ol className="space-y-2" aria-label="Progress">
              {chainSteps(open.status, !!open.onchainProposalId, false).map((s) => (
                <li key={s.key} className="flex items-center gap-2 text-sm">
                  {s.state === 'done' ? <CheckCircle2 className="h-4 w-4 text-green-600" /> : s.state === 'current' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                  <span className={s.state === 'todo' ? 'text-muted-foreground' : ''}>{s.label}</span>
                </li>
              ))}
            </ol>
            {open.failureReason && <p className="text-xs text-muted-foreground">{open.failureReason}</p>}
            <div className="flex flex-wrap gap-2">
              {!open.onchainProposalId && isSigner && (
                <Button onClick={() => propose(open)} disabled={busy === `propose-${open.id}`}>Propose on chain</Button>
              )}
              {open.onchainProposalId && isSigner && (
                <>
                  <Button onClick={() => chainStep(open, 'confirmProposal', 'Confirmed')} disabled={!!busy}>Confirm</Button>
                  <Button variant="outline" onClick={() => chainStep(open, 'executeProposal', 'Executed')} disabled={!!busy}>Execute after the delay</Button>
                </>
              )}
              {!isSigner && <p className="text-sm text-muted-foreground">A signer needs to do the next step with their own wallet.</p>}
              {!open.onchainProposalId && isOfficer && (
                <Button variant="ghost" onClick={() => cancel(open)} disabled={busy === `cancel-${open.id}`}>Cancel request</Button>
              )}
              <Button variant="ghost" size="icon" aria-label="Refresh" onClick={() => run('sync', 'Refresh failed', async () => { await treasuryFetch(daoId, '/activation/sync', { method: 'POST' }); })}>
                <RefreshCw className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Execute only works after the safety delay has passed. If it is too early, your wallet will say so and nothing is spent.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
