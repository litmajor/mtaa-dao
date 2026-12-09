import React, { useCallback, useEffect, useState } from 'react';
import { ShieldAlert, Plus, RefreshCw, CheckCircle, XCircle, AlertTriangle, Edit2 } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { authClient } from '@/utils/authClient';
import { useToast } from '@/hooks/use-toast';

type AssetClass = 'stable' | 'major' | 'mid' | 'alt';

interface ValuationAsset {
  symbol: string;
  coingeckoId?: string | null;
  assetClass: AssetClass;
  maxDeviationPct: string | number;
  haircutPct: string | number;
  chain?: string | null;
  contractAddress?: string | null;
  notes?: string | null;
  addedReason?: string | null;
  isActive: boolean;
  reviewRequired?: boolean;
  reviewReason?: string | null;
  updatedAt?: string;
}

interface ValuationCandidate {
  id: string;
  symbol: string;
  coingeckoId?: string | null;
  name?: string | null;
  score: number;
  status: string;
  source: string;
  reason?: string;
  reviewNotes?: string | null;
}

export default function ValuationAssetsPage() {
  const { toast } = useToast();
  const [assets, setAssets] = useState<ValuationAsset[]>([]);
  const [reviewAssets, setReviewAssets] = useState<ValuationAsset[]>([]);
  const [candidates, setCandidates] = useState<ValuationCandidate[]>([]);
  const [candidateStatus, setCandidateStatus] = useState<'proposed' | 'approved' | 'rejected'>('proposed');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadingAllowlist, setReloadingAllowlist] = useState(false);

  // Add/Edit asset modal
  const [assetModalOpen, setAssetModalOpen] = useState(false);
  const [editingAsset, setEditingAsset] = useState<ValuationAsset | null>(null);
  const [formState, setFormState] = useState({
    symbol: '',
    coingeckoId: '',
    assetClass: 'mid' as AssetClass,
    maxDeviationPct: '2',
    haircutPct: '0',
    chain: '',
    contractAddress: '',
    notes: '',
    addedReason: '',
    isActive: true,
  });
  const [saving, setSaving] = useState(false);

  // Approve/Reject candidate modal
  const [approveTarget, setApproveTarget] = useState<ValuationCandidate | null>(null);
  const [approveForm, setApproveForm] = useState({
    coingeckoId: '',
    assetClass: 'mid' as AssetClass,
    maxDeviationPct: '2',
    haircutPct: '10',
    addedReason: '',
  });
  const [rejectTarget, setRejectTarget] = useState<ValuationCandidate | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const [assetsRes, reviewRes, candidatesRes] = await Promise.all([
        authClient.get('/api/admin/valuation-assets'),
        authClient.get('/api/admin/valuation-assets/health/review'),
        authClient.get(`/api/admin/valuation-assets/candidates?status=${candidateStatus}`),
      ]);
      setAssets(assetsRes?.assets || []);
      setReviewAssets(reviewRes?.assets || []);
      setCandidates(candidatesRes?.candidates || []);
    } catch (err: any) {
      setError(err?.message || 'Failed to load valuation assets');
    } finally {
      setLoading(false);
    }
  }, [candidateStatus]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleReloadAllowlist = async () => {
    try {
      setReloadingAllowlist(true);
      const res = await authClient.post('/api/admin/valuation-assets/reload', {});
      toast({
        title: 'Allowlist Reloaded',
        description: `Active allowlisted oracle assets: ${res?.activeAssets ?? assets.filter((a) => a.isActive).length}`,
      });
    } catch (err: any) {
      toast({ title: 'Reload Failed', description: err?.message || 'Could not reload allowlist', variant: 'destructive' });
    } finally {
      setReloadingAllowlist(false);
    }
  };

  const openCreateModal = () => {
    setEditingAsset(null);
    setFormState({
      symbol: '',
      coingeckoId: '',
      assetClass: 'mid',
      maxDeviationPct: '2',
      haircutPct: '0',
      chain: '',
      contractAddress: '',
      notes: '',
      addedReason: '',
      isActive: true,
    });
    setAssetModalOpen(true);
  };

  const openEditModal = (asset: ValuationAsset) => {
    setEditingAsset(asset);
    setFormState({
      symbol: asset.symbol,
      coingeckoId: asset.coingeckoId || '',
      assetClass: asset.assetClass,
      maxDeviationPct: String(asset.maxDeviationPct ?? 2),
      haircutPct: String(asset.haircutPct ?? 0),
      chain: asset.chain || '',
      contractAddress: asset.contractAddress || '',
      notes: asset.notes || '',
      addedReason: asset.addedReason || '',
      isActive: asset.isActive,
    });
    setAssetModalOpen(true);
  };

  const handleSaveAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const body = {
        ...(editingAsset ? {} : { symbol: formState.symbol.trim().toUpperCase() }),
        coingeckoId: formState.coingeckoId.trim() || null,
        assetClass: formState.assetClass,
        maxDeviationPct: Number(formState.maxDeviationPct),
        haircutPct: Number(formState.haircutPct),
        chain: formState.chain.trim() || null,
        contractAddress: formState.contractAddress.trim() || null,
        notes: formState.notes.trim() || null,
        addedReason: formState.addedReason.trim() || undefined,
        isActive: formState.isActive,
      };
      if (editingAsset) {
        await authClient.patch(`/api/admin/valuation-assets/${encodeURIComponent(editingAsset.symbol)}`, body);
        toast({ title: 'Updated', description: `${editingAsset.symbol} valuation policy updated.` });
      } else {
        await authClient.post('/api/admin/valuation-assets', body);
        toast({ title: 'Created', description: `${formState.symbol.toUpperCase()} added to valuation allowlist.` });
      }
      setAssetModalOpen(false);
      await loadAll();
    } catch (err: any) {
      toast({ title: 'Save Failed', description: err?.message || 'Unable to save valuation asset', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const handleResolveHealth = async (symbol: string) => {
    try {
      await authClient.post(`/api/admin/valuation-assets/health/${encodeURIComponent(symbol)}/resolve`, {});
      toast({ title: 'Resolved', description: `Marked ${symbol} review flag resolved.` });
      await loadAll();
    } catch (err: any) {
      toast({ title: 'Error', description: err?.message || 'Failed to resolve review', variant: 'destructive' });
    }
  };

  const handleApproveCandidate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveTarget) return;
    try {
      setSaving(true);
      await authClient.post(`/api/admin/valuation-assets/candidates/${approveTarget.id}/approve`, {
        coingeckoId: approveForm.coingeckoId.trim() || approveTarget.coingeckoId || null,
        assetClass: approveForm.assetClass,
        maxDeviationPct: Number(approveForm.maxDeviationPct),
        haircutPct: Number(approveForm.haircutPct),
        addedReason: approveForm.addedReason.trim() || 'Approved from Admin Valuation Assets UI',
      });
      toast({ title: 'Candidate Approved', description: `${approveTarget.symbol} promoted to active allowlist.` });
      setApproveTarget(null);
      await loadAll();
    } catch (err: any) {
      toast({ title: 'Approval Failed', description: err?.message || 'Failed to approve candidate', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const handleRejectCandidate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    try {
      setSaving(true);
      await authClient.post(`/api/admin/valuation-assets/candidates/${rejectTarget.id}/reject`, {
        reason: rejectReason.trim() || 'Rejected by admin',
      });
      toast({ title: 'Candidate Rejected', description: `${rejectTarget.symbol} rejected.` });
      setRejectTarget(null);
      setRejectReason('');
      await loadAll();
    } catch (err: any) {
      toast({ title: 'Reject Failed', description: err?.message || 'Failed to reject candidate', variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2 text-foreground">
            <ShieldAlert className="w-7 h-7 text-[#FF7F3F]" />
            Oracle Valuation Allowlist &amp; Haircuts
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            Manage allowlisted oracle assets, deviation thresholds, haircuts, and candidate promotions.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={handleReloadAllowlist} disabled={reloadingAllowlist}>
            <RefreshCw className={`w-4 h-4 mr-2 ${reloadingAllowlist ? 'animate-spin' : ''}`} />
            Reload Oracle Cache
          </Button>
          <Button onClick={openCreateModal} className="bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-semibold">
            <Plus className="w-4 h-4 mr-2" />
            Add Valuation Asset
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{error}</span>
            <Button variant="outline" size="sm" onClick={loadAll}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {reviewAssets.length > 0 && (
        <Card className="p-4 border-amber-500/40 bg-amber-500/10">
          <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-200 mb-3">
            <AlertTriangle className="w-5 h-5" />
            Quorum / Oracle Review Alerts ({reviewAssets.length})
          </div>
          <div className="space-y-2">
            {reviewAssets.map((item) => (
              <div key={item.symbol} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-card p-3 border border-border">
                <div>
                  <span className="font-bold">{item.symbol}</span>
                  <span className="text-sm text-muted-foreground ml-2">{item.reviewReason || 'Quorum review flagged'}</span>
                </div>
                <Button size="sm" variant="outline" onClick={() => handleResolveHealth(item.symbol)}>
                  Mark Resolved
                </Button>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Tabs defaultValue="allowlist" className="space-y-4">
        <TabsList className="flex flex-wrap h-auto">
          <TabsTrigger value="allowlist" className="tabular-nums">
            Allowlist ({assets.length})
          </TabsTrigger>
          <TabsTrigger value="candidates" className="tabular-nums">
            Candidates ({candidates.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="allowlist">
          <Card className="p-4 overflow-x-auto">
            {loading ? (
              <p className="text-sm text-muted-foreground py-8 text-center">Loading valuation allowlist...</p>
            ) : assets.length === 0 ? (
              <p className="text-sm text-muted-foreground py-8 text-center">No valuation assets configured yet.</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-muted-foreground">
                    <th className="py-2 pr-4">Symbol</th>
                    <th className="py-2 pr-4">Class</th>
                    <th className="py-2 pr-4">Max Dev %</th>
                    <th className="py-2 pr-4">Haircut %</th>
                    <th className="py-2 pr-4">Chain</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <tr key={asset.symbol} className="border-b border-border/60">
                      <td className="py-3 pr-4 font-semibold">{asset.symbol}</td>
                      <td className="py-3 pr-4">
                        <Badge variant="outline">{asset.assetClass}</Badge>
                      </td>
                      <td className="py-3 pr-4 tabular-nums">{Number(asset.maxDeviationPct).toFixed(2)}%</td>
                      <td className="py-3 pr-4 tabular-nums">{Number(asset.haircutPct).toFixed(2)}%</td>
                      <td className="py-3 pr-4 text-muted-foreground">{asset.chain || 'global'}</td>
                      <td className="py-3 pr-4">
                        <Badge variant={asset.isActive ? 'secondary' : 'outline'}>
                          {asset.isActive ? 'Active' : 'Inactive'}
                        </Badge>
                      </td>
                      <td className="py-3 text-right">
                        <Button size="sm" variant="ghost" onClick={() => openEditModal(asset)} aria-label={`Edit ${asset.symbol}`}>
                          <Edit2 className="w-4 h-4 mr-1" />
                          Edit
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="candidates" className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(['proposed', 'approved', 'rejected'] as const).map((status) => (
              <Button
                key={status}
                size="sm"
                variant={candidateStatus === status ? 'default' : 'outline'}
                onClick={() => setCandidateStatus(status)}
              >
                {status.charAt(0).toUpperCase() + status.slice(1)}
              </Button>
            ))}
          </div>

          <Card className="p-4 space-y-3">
            {candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">No {candidateStatus} candidates found.</p>
            ) : (
              candidates.map((cand) => (
                <div key={cand.id} className="flex flex-wrap items-center justify-between gap-3 border rounded-lg p-3 border-border">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{cand.symbol}</span>
                      {cand.name && <span className="text-sm text-muted-foreground">{cand.name}</span>}
                      <Badge variant="outline" className="tabular-nums">Score: {cand.score}</Badge>
                      <Badge variant="secondary">{cand.source}</Badge>
                    </div>
                    {cand.reason && <p className="text-xs text-muted-foreground mt-1">{cand.reason}</p>}
                  </div>
                  {cand.status === 'proposed' && (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          setApproveTarget(cand);
                          setApproveForm({
                            coingeckoId: cand.coingeckoId || '',
                            assetClass: 'mid',
                            maxDeviationPct: '2',
                            haircutPct: '10',
                            addedReason: `Approved candidate ${cand.symbol}`,
                          });
                        }}
                      >
                        <CheckCircle className="w-4 h-4 mr-1" />
                        Approve
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => setRejectTarget(cand)}>
                        <XCircle className="w-4 h-4 mr-1" />
                        Reject
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </Card>
        </TabsContent>
      </Tabs>

      {/* Add / Edit Modal */}
      <Dialog open={assetModalOpen} onOpenChange={setAssetModalOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingAsset ? `Edit ${editingAsset.symbol}` : 'Add Valuation Asset'}</DialogTitle>
            <DialogDescription>Configure oracle allowlist parameters and risk haircut.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveAsset} className="space-y-3">
            {!editingAsset && (
              <div>
                <label className="text-sm font-medium">Symbol</label>
                <Input
                  required
                  value={formState.symbol}
                  onChange={(e) => setFormState((s) => ({ ...s, symbol: e.target.value }))}
                  placeholder="CELO"
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Asset Class</label>
                <Select value={formState.assetClass} onValueChange={(v) => setFormState((s) => ({ ...s, assetClass: v as AssetClass }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="stable">stable</SelectItem>
                    <SelectItem value="major">major</SelectItem>
                    <SelectItem value="mid">mid</SelectItem>
                    <SelectItem value="alt">alt</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium">CoinGecko ID</label>
                <Input
                  value={formState.coingeckoId}
                  onChange={(e) => setFormState((s) => ({ ...s, coingeckoId: e.target.value }))}
                  placeholder="celo"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Max Deviation (%)</label>
                <Input
                  type="number"
                  step="0.05"
                  min="0.05"
                  max="25"
                  value={formState.maxDeviationPct}
                  onChange={(e) => setFormState((s) => ({ ...s, maxDeviationPct: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Haircut (%)</label>
                <Input
                  type="number"
                  step="0.5"
                  min="0"
                  max="50"
                  value={formState.haircutPct}
                  onChange={(e) => setFormState((s) => ({ ...s, haircutPct: e.target.value }))}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Chain (optional)</label>
                <Input value={formState.chain} onChange={(e) => setFormState((s) => ({ ...s, chain: e.target.value }))} placeholder="celo" />
              </div>
              <div>
                <label className="text-sm font-medium">Contract Address (optional)</label>
                <Input value={formState.contractAddress} onChange={(e) => setFormState((s) => ({ ...s, contractAddress: e.target.value }))} placeholder="0x..." />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={formState.isActive}
                onChange={(e) => setFormState((s) => ({ ...s, isActive: e.target.checked }))}
              />
              Active in Valuation Oracle
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setAssetModalOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Approve Candidate Dialog */}
      <Dialog open={Boolean(approveTarget)} onOpenChange={(o) => !o && setApproveTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Approve {approveTarget?.symbol}</DialogTitle>
            <DialogDescription>Promote this candidate into active valuation oracle coverage.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleApproveCandidate} className="space-y-3">
            <div>
              <label className="text-sm font-medium">CoinGecko ID (required)</label>
              <Input
                required
                value={approveForm.coingeckoId}
                onChange={(e) => setApproveForm((s) => ({ ...s, coingeckoId: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-sm font-medium">Max Deviation (%)</label>
                <Input
                  type="number"
                  step="0.05"
                  value={approveForm.maxDeviationPct}
                  onChange={(e) => setApproveForm((s) => ({ ...s, maxDeviationPct: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Haircut (%)</label>
                <Input
                  type="number"
                  step="0.5"
                  value={approveForm.haircutPct}
                  onChange={(e) => setApproveForm((s) => ({ ...s, haircutPct: e.target.value }))}
                />
              </div>
            </div>
            <div>
              <label className="text-sm font-medium">Approval Reason</label>
              <Input
                required
                value={approveForm.addedReason}
                onChange={(e) => setApproveForm((s) => ({ ...s, addedReason: e.target.value }))}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setApproveTarget(null)}>Cancel</Button>
              <Button type="submit" disabled={saving}>{saving ? 'Approving...' : 'Approve & Activate'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Reject Candidate Dialog */}
      <Dialog open={Boolean(rejectTarget)} onOpenChange={(o) => !o && setRejectTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject {rejectTarget?.symbol}</DialogTitle>
            <DialogDescription>Provide a reason for rejecting this candidate.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleRejectCandidate} className="space-y-3">
            <Input
              required
              placeholder="Insufficient liquidity / unverified feed..."
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setRejectTarget(null)}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={saving}>{saving ? 'Rejecting...' : 'Reject'}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
