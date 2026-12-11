import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BellRing, CheckCircle2, Loader2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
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
import { useToast } from '@/components/ui/use-toast';
import { shortAddress, treasuryFetch } from '@/lib/treasuryChain';
import { type DisbursementLike, confirmPrompt, confirmationLabel, needsMyAction } from '@/lib/treasuryUi';

export interface Disbursement extends DisbursementLike {
  id: string;
  state: string;
  recipient: string;
  amount: string;
  currency: string;
  evidence: string | null;
  at: string;
}

const badge = (t: 'neutral' | 'good' | 'warn' | 'bad') => (t === 'good' ? 'default' : t === 'bad' ? 'destructive' : t === 'warn' ? 'secondary' : 'outline');

export function useDisbursements(daoId: string) {
  const [items, setItems] = useState<Disbursement[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const res = await treasuryFetch<{ disbursements: Disbursement[] }>(daoId, '/settlements/disbursements');
      setItems(res.disbursements);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load payouts');
    } finally {
      setLoading(false);
    }
  }, [daoId]);
  useEffect(() => { void load(); }, [load]);
  return { items, loading, error, reload: load };
}

/** A one-line prompt for the top of the treasury page when the viewer has payouts to close. */
export function PayoutConfirmationBanner({ daoId, onOpen }: { daoId: string; onOpen: () => void }) {
  const { items } = useDisbursements(daoId);
  const mine = needsMyAction(items);
  if (mine === 0) return null;
  return (
    <Alert role="status">
      <BellRing className="h-4 w-4" />
      <AlertTitle>{mine === 1 ? 'A payout needs your confirmation' : `${mine} payouts need your confirmation`}</AlertTitle>
      <AlertDescription>
        <Button variant="link" className="h-auto p-0" onClick={onOpen}>Review them</Button>
      </AlertDescription>
    </Alert>
  );
}

export default function PayoutConfirmationPanel({ daoId, onChanged }: { daoId: string; onChanged?: () => void }) {
  const { toast } = useToast();
  const { items, loading, error, reload } = useDisbursements(daoId);
  const [busy, setBusy] = useState<string | null>(null);
  const [disputing, setDisputing] = useState<Disbursement | null>(null);
  const [reason, setReason] = useState('');

  const base = (d: Disbursement) => (d.source === 'rotation_cycle' ? `/settlements/rotation/${d.id}` : `/settlements/${d.id}`);
  const key = (d: Disbursement) => `${d.source}:${d.id}`;

  async function confirm(d: Disbursement) {
    setBusy(key(d));
    try {
      await treasuryFetch(daoId, `${base(d)}/confirm-receipt`, { method: 'POST', body: {} });
      toast({ title: 'Confirmed', description: 'Thank you. This payout is closed.' });
      await reload();
      onChanged?.();
    } catch (e: any) {
      toast({ title: 'Could not confirm', description: e?.message, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  }

  async function dispute() {
    if (!disputing) return;
    setBusy(key(disputing));
    try {
      await treasuryFetch(daoId, `${base(disputing)}/dispute`, { method: 'POST', body: { reason: reason.trim() } });
      toast({ title: 'Dispute sent', description: 'The officers will review it. Nothing is reversed automatically.' });
      setDisputing(null);
      setReason('');
      await reload();
      onChanged?.();
    } catch (e: any) {
      toast({ title: 'Could not send the dispute', description: e?.message, variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  }

  const reasonOk = reason.trim().length >= 5 && reason.trim().length <= 500;
  const ordered = [...items].sort((a, b) => Number(b.viewer.canConfirm) - Number(a.viewer.canConfirm));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Payout confirmations</CardTitle>
        <CardDescription>
          A ledger payout is only a record until the person paid says the money arrived. For someone outside the DAO, a different officer confirms.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading && <p className="flex items-center text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin mr-2" />Loading payouts…</p>}
        {error && <Alert variant="destructive"><AlertCircle className="h-4 w-4" /><AlertTitle>Could not load payouts</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>}
        {!loading && !error && ordered.length === 0 && <p className="text-sm text-muted-foreground">No payouts yet.</p>}

        <ul className="divide-y">
          {ordered.map((d) => {
            const c = confirmationLabel(d);
            return (
              <li key={key(d)} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {d.amount} {d.currency}
                    <span className="text-muted-foreground"> · {d.source === 'rotation_cycle' ? 'Rotation payout' : 'Withdrawal'} to {d.recipient.startsWith('0x') ? shortAddress(d.recipient) : d.recipient}</span>
                  </p>
                  {d.evidence && <p className="truncate text-xs text-muted-foreground">Reference: {d.evidence}</p>}
                </div>
                <Badge variant={badge(c.tone)} className="ml-auto">{c.label}</Badge>
                {d.confirmation === 'confirmed' && <CheckCircle2 className="h-4 w-4 text-green-600" aria-hidden />}
                {d.viewer.canConfirm && (
                  <div className="flex w-full flex-wrap items-center gap-2">
                    <p className="text-xs text-muted-foreground">{confirmPrompt(d.viewer.as)}</p>
                    <Button size="sm" onClick={() => confirm(d)} disabled={busy === key(d)}>
                      {busy === key(d) ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Confirm receipt'}
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setDisputing(d)} disabled={busy === key(d)}>Report a problem</Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </CardContent>

      <Dialog open={!!disputing} onOpenChange={(o) => { if (!o) { setDisputing(null); setReason(''); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Report a problem with this payout</DialogTitle>
            <DialogDescription>Say what is wrong. The officers will see it. The accounting is not reversed automatically.</DialogDescription>
          </DialogHeader>
          <Label htmlFor="dispute-reason">What happened</Label>
          <textarea
            id="dispute-reason"
            className="min-h-[96px] w-full rounded-md border bg-background px-3 py-2 text-sm"
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: I have not received the money."
          />
          <p className="text-xs text-muted-foreground">{reason.trim().length}/500 · at least 5 characters</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setDisputing(null); setReason(''); }}>Back</Button>
            <Button variant="destructive" onClick={dispute} disabled={!reasonOk || !!busy}>Send</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
