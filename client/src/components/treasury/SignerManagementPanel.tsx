import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useAccount, useSwitchChain } from 'wagmi';
import { AlertCircle, CheckCircle2, Loader2, RefreshCw, Users } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useToast } from '@/components/ui/use-toast';
import {
  type GovernanceVote,
  type PreparedTx,
  createVote,
  listVotes,
  sendPrepared,
  shortAddress,
  signSignerAction,
  treasuryFetch,
} from '@/lib/treasuryChain';
import {
  CHANGE_STATUS_LABEL,
  FINDING_LABEL,
  HEALTH_COPY,
  KIND_LABEL,
  type SignerChangeKind,
  type SignerChangePayload,
  allowedThresholds,
  buildSignerChangePayload,
  describeChange,
  findingReason,
  requestProblem,
  unusedPassedVotes,
  voteNamesChange,
} from '@/lib/treasuryUi';

interface Finding { signer: string; userId: string | null; code: string; severity: 'info' | 'warning' | 'critical'; message: string }
interface Health {
  status: 'ok' | 'attention' | 'fragile' | 'stuck_risk';
  signers: number;
  threshold: number;
  tolerance: number;
  findings: Finding[];
  summary: string;
  replacements: Array<{ userId: string; address: string; name: string }>;
  roster: Array<{ address: string; userId: string | null; name: string | null }>;
  canRemoveOne: boolean;
}
interface Change {
  id: string;
  kind: SignerChangeKind;
  reason: string;
  status: string;
  oldAddress?: string | null;
  newAddress?: string | null;
  newThreshold?: number | null;
  signerName?: string | null;
  onchainProposalId?: string | null;
  governanceProposalId?: string | null;
  failureReason?: string | null;
  executedOutsidePlatform?: boolean;
  createdAt: string;
}

const REASONS: Array<{ value: string; label: string }> = [
  { value: 'lost_wallet', label: 'Lost or replaced wallet' },
  { value: 'inactive', label: 'Not responding' },
  { value: 'left_dao', label: 'Left the DAO' },
  { value: 'governance', label: 'DAO decision' },
  { value: 'safety', label: 'Safety concern' },
];
const OPEN = new Set(['requested', 'proposed']);
const badge = (t: 'neutral' | 'good' | 'warn' | 'bad') => (t === 'good' ? 'default' : t === 'bad' ? 'destructive' : t === 'warn' ? 'secondary' : 'outline');

export default function SignerManagementPanel({ daoId, canManage = true, onChanged }: { daoId: string; canManage?: boolean; onChanged?: () => void }) {
  const { toast } = useToast();
  const { address: wallet } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const switchChain = (id: number) => switchChainAsync({ chainId: id });

  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [changes, setChanges] = useState<Change[]>([]);
  const [votes, setVotes] = useState<GovernanceVote[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const [kind, setKind] = useState<SignerChangeKind>('swap');
  const [oldAddress, setOldAddress] = useState('');
  const [newUserId, setNewUserId] = useState('');
  const [newThreshold, setNewThreshold] = useState('');
  const [reason, setReason] = useState('lost_wallet');
  const [voteId, setVoteId] = useState('');

  const isSigner = !!wallet && !!health?.roster.some((r) => r.address.toLowerCase() === wallet.toLowerCase());
  const openChange = changes.find((c) => OPEN.has(c.status)) ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    const [h, c, v] = await Promise.allSettled([
      treasuryFetch<{ health: Health }>(daoId, '/signers/health'),
      treasuryFetch<{ changes: Change[] }>(daoId, '/signers/changes'),
      listVotes(daoId),
    ]);
    if (h.status === 'fulfilled') { setHealth(h.value.health); setHealthError(null); }
    else setHealthError((h.reason as Error).message);
    if (c.status === 'fulfilled') setChanges(c.value.changes);
    if (v.status === 'fulfilled') setVotes(v.value);
    setLoading(false);
  }, [daoId]);

  useEffect(() => { void load(); }, [load]);

  async function run(key: string, title: string, fn: () => Promise<void>) {
    setBusy(key);
    try { await fn(); await load(); onChanged?.(); }
    catch (err: any) { toast({ title, description: err?.message || 'Something went wrong', variant: 'destructive' }); }
    finally { setBusy(null); }
  }

  const want: SignerChangePayload = useMemo(
    () => buildSignerChangePayload({
      kind,
      oldAddress: oldAddress || undefined,
      newUserId: newUserId || undefined,
      newThreshold: newThreshold ? Number(newThreshold) : undefined,
    }),
    [kind, oldAddress, newUserId, newThreshold]
  );

  const problem = health
    ? requestProblem({
        kind,
        signerCount: health.signers,
        threshold: health.threshold,
        newThreshold: newThreshold ? Number(newThreshold) : undefined,
        hasOld: !!oldAddress,
        hasNew: !!newUserId,
      })
    : 'Loading…';

  const usedVoteIds = changes.filter((c) => !['cancelled', 'stale', 'expired'].includes(c.status)).map((c) => c.governanceProposalId || '');
  const approved = unusedPassedVotes(votes, 'signer_change', usedVoteIds).filter((v) => voteNamesChange(v, want));
  const waiting = votes.filter((v) => v.proposalType === 'signer_change' && v.status === 'active' && voteNamesChange(v, want));

  const needsOld = kind === 'swap' || kind === 'remove';
  const needsNew = kind === 'swap' || kind === 'add';

  const describeRequest = () => {
    const parts: string[] = [KIND_LABEL[kind]];
    if (needsOld && oldAddress) parts.push(shortAddress(oldAddress));
    if (needsNew && newUserId) parts.push(`→ ${health?.replacements.find((r) => r.userId === newUserId)?.name ?? 'new signer'}`);
    if (kind === 'threshold' && newThreshold) parts.push(`${newThreshold} approvals`);
    return parts.join(' ');
  };

  const startVote = () => run('vote', 'Could not start the vote', async () => {
    await createVote(daoId, {
      type: 'signer_change',
      title: describeRequest(),
      description: 'Members vote on this change to the treasury signers. Once it passes, the signers carry it out on chain with their own wallets.',
      executionData: { signerChange: want },
    });
    toast({ title: 'Vote started', description: 'When it passes, return here to send the request.' });
  });

  const submit = () => run('request', 'Could not send the request', async () => {
    await treasuryFetch(daoId, '/signers/request', {
      method: 'POST',
      body: { ...want, reason, governanceProposalId: voteId },
    });
    setVoteId(''); setOldAddress(''); setNewUserId(''); setNewThreshold('');
    toast({ title: 'Request sent', description: 'A signer can now propose it on chain.' });
  });

  const propose = (c: Change) => run(`propose-${c.id}`, 'Could not propose', async () => {
    const res = await treasuryFetch<{ transaction: PreparedTx }>(daoId, `/signers/${c.id}/prepare`, { method: 'POST' });
    const hash = await sendPrepared(res.transaction, switchChain);
    await treasuryFetch(daoId, '/onchain/record', { method: 'POST', body: { txHash: hash } });
    await treasuryFetch(daoId, '/signers/sync', { method: 'POST' });
    toast({ title: 'Proposed on chain', description: 'The other signers can confirm it now.' });
  });

  const chainStep = (c: Change, action: 'confirmProposal' | 'executeProposal', done: string) =>
    run(`${action}-${c.id}`, 'On-chain step failed', async () => {
      await signSignerAction(daoId, action, { proposalId: c.onchainProposalId }, switchChain);
      await treasuryFetch(daoId, '/signers/sync', { method: 'POST' });
      toast({ title: done });
    });

  const cancel = (c: Change) => run(`cancel-${c.id}`, 'Could not cancel', async () => {
    await treasuryFetch(daoId, `/signers/${c.id}/cancel`, { method: 'POST' });
  });

  const useFinding = (f: Finding) => {
    setKind('swap');
    setOldAddress(f.signer);
    setReason(findingReason(f.code));
    document.getElementById('signer-request-form')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (loading && !health) {
    return <Card><CardContent className="py-10 flex items-center justify-center text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin mr-2" />Checking the signers…</CardContent></Card>;
  }

  const copy = health ? HEALTH_COPY[health.status] : null;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" />Treasury signers
            {copy && <Badge variant={badge(copy.tone)}>{copy.title}</Badge>}
            <Button variant="ghost" size="icon" className="ml-auto" aria-label="Refresh" onClick={() => void load()}><RefreshCw className="h-4 w-4" /></Button>
          </CardTitle>
          {health && (
            <CardDescription>
              {health.threshold} of {health.signers} signers must approve. {health.tolerance} can be unreachable before payouts stall. {copy?.detail}
            </CardDescription>
          )}
        </CardHeader>
        <CardContent className="space-y-4">
          {healthError && <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>Cannot load signers</AlertTitle><AlertDescription>{healthError}</AlertDescription></Alert>}

          {health && (
            <ul className="divide-y rounded-md border">
              {health.roster.map((r) => {
                const fs = health.findings.filter((f) => f.signer.toLowerCase() === r.address.toLowerCase());
                return (
                  <li key={r.address} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                    <span className="font-medium">{r.name ?? 'Unknown wallet'}</span>
                    <code className="text-xs text-muted-foreground">{shortAddress(r.address)}</code>
                    {wallet && r.address.toLowerCase() === wallet.toLowerCase() && <Badge variant="outline">You</Badge>}
                    {fs.length === 0 ? <CheckCircle2 className="h-4 w-4 text-green-600" aria-label="No problems" /> : fs.map((f) => (
                      <Badge key={f.code} variant={f.severity === 'critical' ? 'destructive' : 'secondary'} title={f.message}>{FINDING_LABEL[f.code] ?? f.code}</Badge>
                    ))}
                    {fs.some((f) => f.severity !== 'info') && canManage && !openChange && (
                      <Button size="sm" variant="outline" className="ml-auto" onClick={() => useFinding(fs[0])}>Replace</Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {health?.status === 'stuck_risk' && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Funds may be stuck</AlertTitle>
              <AlertDescription>The platform cannot move treasury funds or change signers. Signers must recover their wallets, or enough of them must come back, to reach the quorum.</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      {openChange && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">In progress</CardTitle>
            <CardDescription>{describeChange(openChange)}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Badge variant={badge(CHANGE_STATUS_LABEL[openChange.status]?.tone ?? 'neutral')}>{CHANGE_STATUS_LABEL[openChange.status]?.label ?? openChange.status}</Badge>
            <div className="flex flex-wrap gap-2">
              {openChange.status === 'requested' && isSigner && <Button onClick={() => propose(openChange)} disabled={busy === `propose-${openChange.id}`}>Propose on chain</Button>}
              {openChange.status === 'proposed' && isSigner && (
                <>
                  <Button onClick={() => chainStep(openChange, 'confirmProposal', 'Confirmed')} disabled={!!busy}>Confirm</Button>
                  <Button variant="outline" onClick={() => chainStep(openChange, 'executeProposal', 'Executed')} disabled={!!busy}>Execute after the delay</Button>
                </>
              )}
              {!isSigner && <p className="text-sm text-muted-foreground">A signer needs to do the next step with their own wallet.</p>}
              {openChange.status === 'requested' && canManage && <Button variant="ghost" onClick={() => cancel(openChange)} disabled={busy === `cancel-${openChange.id}`}>Cancel</Button>}
              <Button variant="ghost" size="icon" aria-label="Check the chain" onClick={() => run('sync', 'Refresh failed', async () => { await treasuryFetch(daoId, '/signers/sync', { method: 'POST' }); })}><RefreshCw className="h-4 w-4" /></Button>
            </div>
            <p className="text-xs text-muted-foreground">The signer list here changes only after the chain has done it and the result has settled. Execute works only after the safety delay.</p>
          </CardContent>
        </Card>
      )}

      {!openChange && canManage && health && (
        <Card id="signer-request-form">
          <CardHeader>
            <CardTitle className="text-base">Change the signers</CardTitle>
            <CardDescription>
              Members vote first, then the signers carry it out on chain. The vote is checked by the app. The contract enforces the signers' approvals.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="sc-kind">What</Label>
                <select id="sc-kind" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={kind} onChange={(e) => { setKind(e.target.value as SignerChangeKind); setVoteId(''); }}>
                  {(Object.keys(KIND_LABEL) as SignerChangeKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sc-reason">Why</Label>
                <select id="sc-reason" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                </select>
              </div>
              {needsOld && (
                <div className="space-y-1">
                  <Label htmlFor="sc-old">{kind === 'swap' ? 'Signer to replace' : 'Signer to remove'}</Label>
                  <select id="sc-old" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={oldAddress} onChange={(e) => { setOldAddress(e.target.value); setVoteId(''); }}>
                    <option value="">Choose a signer</option>
                    {health.roster.map((r) => <option key={r.address} value={r.address}>{r.name ?? 'Unknown'} · {shortAddress(r.address)}</option>)}
                  </select>
                </div>
              )}
              {needsNew && (
                <div className="space-y-1">
                  <Label htmlFor="sc-new">{kind === 'swap' ? 'Takes the seat' : 'New signer'}</Label>
                  <select id="sc-new" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={newUserId} onChange={(e) => { setNewUserId(e.target.value); setVoteId(''); }}>
                    <option value="">Choose an elder</option>
                    {health.replacements.map((r) => <option key={r.userId} value={r.userId}>{r.name} · {shortAddress(r.address)}</option>)}
                  </select>
                  {health.replacements.length === 0 && <p className="text-xs text-muted-foreground">No elder with a verified wallet is free. Ask an elder to verify a wallet first.</p>}
                </div>
              )}
              {kind === 'threshold' && (
                <div className="space-y-1">
                  <Label htmlFor="sc-threshold">Approvals needed</Label>
                  <select id="sc-threshold" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={newThreshold} onChange={(e) => { setNewThreshold(e.target.value); setVoteId(''); }}>
                    <option value="">Choose</option>
                    {allowedThresholds(health.signers).map((t) => <option key={t} value={t}>{t} of {health.signers}</option>)}
                  </select>
                </div>
              )}
            </div>

            {problem && <p className="text-sm text-muted-foreground" role="note">{problem}</p>}

            {!problem && (
              <div className="space-y-2">
                {approved.length > 0 ? (
                  <>
                    <Label htmlFor="sc-vote">The DAO approved this. Choose the vote</Label>
                    <select id="sc-vote" className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={voteId} onChange={(e) => setVoteId(e.target.value)}>
                      <option value="">Select a passed vote</option>
                      {approved.map((v) => <option key={v.id} value={v.id}>{v.title}</option>)}
                    </select>
                    <Button onClick={submit} disabled={!voteId || busy === 'request'}>{busy === 'request' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Send to the signers'}</Button>
                  </>
                ) : waiting.length > 0 ? (
                  <p className="text-sm text-muted-foreground">A vote is open: “{waiting[0].title}”. When it passes, come back here.</p>
                ) : (
                  <Button variant="outline" onClick={startVote} disabled={busy === 'vote'}>{busy === 'vote' ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Start the DAO vote'}</Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {changes.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">History</CardTitle></CardHeader>
          <CardContent>
            <ul className="divide-y">
              {changes.map((c) => {
                const st = CHANGE_STATUS_LABEL[c.status] ?? { label: c.status, tone: 'neutral' as const };
                return (
                  <li key={c.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                    <span>{describeChange(c)}</span>
                    <Badge variant={badge(st.tone)}>{st.label}</Badge>
                    {c.executedOutsidePlatform && <Badge variant="outline">Done by signers directly</Badge>}
                    <span className="ml-auto text-xs text-muted-foreground">{new Date(c.createdAt).toLocaleDateString()}</span>
                    {c.failureReason && <p className="w-full text-xs text-muted-foreground">{c.failureReason}</p>}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
