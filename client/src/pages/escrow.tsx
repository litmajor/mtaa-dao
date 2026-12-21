import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CheckCircle, Clock, Plus, RefreshCw, Shield } from 'lucide-react';
import { authClient } from '@/utils/authClient';
import { useToast } from '@/hooks/use-toast';
import { Money } from '@/components/ui/money';
import { EmptyState, ErrorState, StatusBadge } from '@/components/ui/fintech-states';
import { ConfirmSheet } from '@/components/ui/confirm-sheet';

export default function EscrowPage() {
  const [escrows, setEscrows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    title: '',
    recipient: '',
    amount: '',
    currency: 'cUSD',
    description: '',
  });
  const [confirmRelease, setConfirmRelease] = useState<any | null>(null);
  const [releasing, setReleasing] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    void loadEscrows();
  }, []);

  const loadEscrows = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await authClient.get<any>('/api/escrow/my-escrows');
      const list = Array.isArray(data?.escrows)
        ? data.escrows
        : Array.isArray(data?.data?.escrows)
        ? data.data.escrows
        : Array.isArray(data)
        ? data
        : [];
      setEscrows(list);
    } catch (err: any) {
      const msg = err?.message || 'Failed to load escrows';
      setError(msg);
      setEscrows([]);
    } finally {
      setLoading(false);
    }
  };

  const handleCreateEscrow = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await authClient.post('/api/escrow/create', {
        title: form.title.trim(),
        payeeAddress: form.recipient.trim(),
        amount: form.amount,
        currency: form.currency,
        description: form.description.trim() || form.title.trim(),
        milestones: [{ description: form.description.trim() || 'Full Delivery', amount: form.amount }],
      });
      toast({ title: 'Escrow Created', description: 'Milestone escrow initialized.' });
      setCreateOpen(false);
      setForm({ title: '', recipient: '', amount: '', currency: 'cUSD', description: '' });
      await loadEscrows();
    } catch (err: any) {
      toast({ title: 'Failed to create escrow', description: err?.message || 'Error', variant: 'destructive' });
    } finally {
      setCreating(false);
    }
  };

  const handleRelease = async (escrowId: string) => {
    setReleasing(true);
    try {
      await authClient.post(`/api/escrow/${escrowId}/release`, {});
      toast({ title: 'Success', description: 'Funds released' });
      setConfirmRelease(null);
      await loadEscrows();
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Release failed', variant: 'destructive' });
    } finally {
      setReleasing(false);
    }
  };

  const handleDispute = async (escrowId: string) => {
    try {
      await authClient.post(`/api/escrow/${escrowId}/dispute`, { reason: 'Milestone not met' });
      toast({ title: 'Dispute Filed', description: 'Arbitration process started' });
      await loadEscrows();
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Dispute failed', variant: 'destructive' });
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 text-white py-8 px-4 sm:px-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold flex items-center gap-2.5 text-white">
              <Shield className="w-7 h-7 text-orange-400" />
              Escrow Management
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              Milestone-protected P2P and DAO contractor payments
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void loadEscrows()}
              disabled={loading}
              className="border-slate-700 text-slate-200 hover:bg-slate-800"
            >
              <RefreshCw className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              onClick={() => setCreateOpen(true)}
              className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
            >
              <Plus className="w-4 h-4 mr-1.5" />
              Create Escrow
            </Button>
          </div>
        </div>

        {error && (
          <ErrorState
            title="Could not load escrows"
            message={error}
            onRetry={() => void loadEscrows()}
          />
        )}

        {loading ? (
          <div className="space-y-4">
            {[1, 2].map((i) => (
              <div key={i} className="h-36 rounded-xl bg-slate-900/70 border border-slate-800 animate-pulse" />
            ))}
          </div>
        ) : escrows.length === 0 ? (
          <EmptyState
            title="No active escrows"
            description="Create a milestone-protected escrow to hold funds safely until work or delivery is confirmed."
            actionLabel="Create First Escrow"
            onAction={() => setCreateOpen(true)}
          />
        ) : (
          <div className="grid gap-4">
            {escrows.map((escrow) => {
              const milestones = Array.isArray(escrow.milestones) ? escrow.milestones : [];
              return (
                <Card key={escrow.id} className="bg-slate-900/90 border-slate-800 text-white">
                  <CardHeader>
                    <div className="flex items-center justify-between gap-4">
                      <div>
                        <CardTitle className="text-white">{escrow.title || 'Milestone Escrow'}</CardTitle>
                        <CardDescription className="text-slate-400 flex items-center gap-2 mt-1">
                          <Money amount={escrow.amount || 0} currency={escrow.token || escrow.currency || 'cUSD'} size="sm" className="text-slate-200" />
                          <span>· {milestones.length} milestone(s)</span>
                        </CardDescription>
                      </div>
                      <StatusBadge status={escrow.status || 'pending'} />
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      {milestones.map((milestone: any, idx: number) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between p-3 border border-slate-800 bg-slate-950/60 rounded-lg"
                        >
                          <div>
                            <div className="font-medium text-sm text-white">{milestone.description}</div>
                            <Money
                              amount={milestone.amount || 0}
                              currency={escrow.token || escrow.currency || 'cUSD'}
                              size="sm"
                              className="text-slate-400"
                            />
                          </div>
                          <div>
                            {milestone.released ? (
                              <CheckCircle className="w-5 h-5 text-emerald-400" />
                            ) : (
                              <Clock className="w-5 h-5 text-amber-400" />
                            )}
                          </div>
                        </div>
                      ))}

                      {escrow.status === 'active' && (
                        <div className="flex gap-2 pt-2">
                          <Button
                            onClick={() => setConfirmRelease(escrow)}
                            className="flex-1 bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
                          >
                            Release Next Milestone
                          </Button>
                          <Button
                            onClick={() => void handleDispute(escrow.id)}
                            variant="outline"
                            className="border-rose-500/40 text-rose-300 hover:bg-rose-500/10"
                          >
                            Dispute
                          </Button>
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Escrow Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="bg-slate-900 border-slate-800 text-white sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-white">Create Milestone Escrow</DialogTitle>
            <DialogDescription className="text-slate-400">
              Lock funds in escrow and release them only when milestones are approved.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateEscrow} className="space-y-4">
            <div className="space-y-1.5">
              <Label className="text-slate-300">Title</Label>
              <Input
                required
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="Design & Smart Contract Audit"
                className="bg-slate-950 border-slate-800 text-white"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-300">Recipient Wallet / User ID</Label>
              <Input
                required
                value={form.recipient}
                onChange={(e) => setForm((f) => ({ ...f, recipient: e.target.value }))}
                placeholder="0x..."
                className="bg-slate-950 border-slate-800 text-white font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-slate-300">Amount</Label>
                <Input
                  required
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                  placeholder="100"
                  className="bg-slate-950 border-slate-800 text-white"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-slate-300">Currency</Label>
                <select
                  value={form.currency}
                  onChange={(e) => setForm((f) => ({ ...f, currency: e.target.value }))}
                  className="w-full h-10 rounded-md border border-slate-800 bg-slate-950 px-3 text-sm text-white"
                >
                  <option value="cUSD">cUSD</option>
                  <option value="USDC">USDC</option>
                  <option value="CELO">CELO</option>
                </select>
              </div>
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)} className="border-slate-700 text-slate-200">
                Cancel
              </Button>
              <Button type="submit" disabled={creating} className="bg-orange-500 hover:bg-orange-600 text-white">
                {creating ? 'Creating…' : 'Create Escrow'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmSheet
        open={!!confirmRelease}
        onOpenChange={(open) => !open && setConfirmRelease(null)}
        title="Release Escrow Funds"
        description="Releasing milestone funds is irreversible. Confirm the amount before proceeding."
        amount={confirmRelease?.amount || 0}
        currency={confirmRelease?.token || confirmRelease?.currency || 'cUSD'}
        confirmLabel="Release Funds"
        loading={releasing}
        onConfirm={() => confirmRelease && handleRelease(confirmRelease.id)}
      />
    </div>
  );
}
