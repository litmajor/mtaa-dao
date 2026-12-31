// components/DaoTreasuryOverview.tsx


import { useEffect, useState, useRef } from "react";
import { useToast } from '@/hooks/use-toast';
import { useNavigate, useLocation } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AlertTriangle, ChevronRight, Plus } from "lucide-react";
import { VaultCreationWizard } from "./vault/VaultCreationWizard";
import { RotationWidget } from "./RotationWidget";

interface OracleHealthWarning {
  degraded: boolean;
  reasons: string[];
  kesRate: number | null;
  celoUsd: number | null;
}

// Optionally accept daoId as prop for multi-DAO support
export function DaoTreasuryOverview({ daoId = "root-dao" }: { daoId?: string }) {
  const [showVaultWizard, setShowVaultWizard] = useState(false);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [treasury, setTreasury] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [treasuryFreshness, setTreasuryFreshness] = useState<string | null>(null);
  const [vaults, setVaults] = useState<any[]>([]);
  const [pendingActions, setPendingActions] = useState<any[]>([]);
  const [signerSummary, setSignerSummary] = useState<any>({ total: 0, active: 0, offline: 0, threshold: 0, score: 0 });
  const [oracleWarning, setOracleWarning] = useState<OracleHealthWarning>({ degraded: false, reasons: [], kesRate: null, celoUsd: null });
  const [highlightExecution, setHighlightExecution] = useState(false);
  const location = useLocation();

  useEffect(() => {
    // respond to query param to open panels
    try {
      const q = new URLSearchParams(location.search);
      const open = q.get('open');
      if (open === 'execution-queue') {
        const el = document.getElementById('execution-queue');
        if (el) {
          setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'center' }), 250);
          setHighlightExecution(true);
          setTimeout(() => setHighlightExecution(false), 4000);
        }
      }
    } catch (e) {}

    async function fetchTreasury() {
      setLoading(true);
      setError("");
      try {
        // Expanded API: fetch treasury snapshot, vaults, and recent activity
        const res = await fetch(`/api/v1/daos/${daoId}/treasury/core/balance`);
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json();
        setTreasury(data);
        setTreasuryFreshness(data.lastUpdated || null);

        // Optionally fetch vaults
        if (data.vaults) {
          setVaults(data.vaults);
        } else {
          // fallback: fetch vaults separately
          try {
            const vaultRes = await fetch(`/api/v1/daos/${daoId}/treasury/vaults`);
            if (vaultRes.ok) {
              const vaultData = await vaultRes.json();
              setVaults(vaultData.vaults || vaultData.data || vaultData || []);
            }
          } catch {}
        }

        // Fetch a longer history for the analytics chart and keep the latest rows visible.
        try {
          const actRes = await fetch(`/api/v1/daos/${daoId}/treasury/core/history?limit=200`);
          if (actRes.ok) {
            const actData = await actRes.json();
            setActivity(actData.history || actData.data || actData || []);
          } else if (data.activity) {
            setActivity(data.activity);
          }
        } catch {
          if (data.activity) setActivity(data.activity);
        }

        // fetch pending execution queue (lightweight)
        try {
          const p = await fetch(`/api/v1/daos/${daoId}/treasury/multisig/approvals`);
          if (p.ok) {
            const pendingData = await p.json();
            setPendingActions(pendingData.approvals || pendingData.data || pendingData || []);
          }
        } catch {}

        // fetch oracle valuation / FX quorum health
        try {
          const ratesRes = await fetch('/api/v1/wallets/inflows/rates', { credentials: 'include' });
          if (ratesRes.ok) {
            const ratesJson = await ratesRes.json();
            const d = ratesJson?.data || {};
            const sources = d.sources || {};
            const reasons: string[] = [];
            if (sources.CELO?.frozen) {
              reasons.push('CELO oracle circuit breaker is frozen');
            } else if (d.rates?.CELO === null || sources.CELO?.confidence === 'none') {
              reasons.push('CELO oracle valuation failed quorum or is unavailable');
            }
            if (d.rates?.cUSD == null || sources.cUSD?.availability === 'unavailable') {
              reasons.push('cUSD/USD oracle valuation is unavailable; cUSD USD totals are not trusted');
            }
            if (d.kesError || d.rates?.KES === null) {
              reasons.push(d.kesError ? `KES/USD oracle degraded: ${d.kesError}` : 'KES/USD FX oracle unavailable');
            }
            setOracleWarning({
              degraded: reasons.length > 0,
              reasons,
              kesRate: typeof d.rates?.KES === 'number' ? d.rates.KES : null,
              celoUsd: typeof d.rates?.CELO === 'number' ? d.rates.CELO : null,
            });
          }
        } catch {}

        // fetch signer summary (multisig health)
        try {
          const s = await fetch(`/api/v1/daos/${daoId}/treasury/multisig/config`);
          if (s.ok) {
            const configData = await s.json();
            const cfg = configData.config || configData.data || configData;
            setSignerSummary({
              total: cfg?.totalSigners || 0,
              active: cfg?.totalSigners || 0,
              offline: 0,
              threshold: cfg?.requiredApprovals || 0,
              score: 85
            });
          }
        } catch {}
      } catch (e: any) {
        setError(e.message || "Failed to load treasury");
      } finally {
        setLoading(false);
      }
    }
    fetchTreasury();
  }, [daoId, refreshTrigger]);

  if (showVaultWizard) {
    return (
      <div className="max-w-3xl mx-auto animate-in fade-in duration-300">
        <Button variant="ghost" onClick={() => setShowVaultWizard(false)} className="mb-4 text-slate-400 hover:text-white">
          ← Back to Treasury
        </Button>
        <VaultCreationWizard daoId={daoId} onClose={() => setShowVaultWizard(false)} onSuccess={() => { setShowVaultWizard(false); setRefreshTrigger(prev => prev + 1); }} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <RotationWidget daoId={daoId} />

      {/* Persistent Treasury Context Bar */}
      <TreasuryContextBar
        treasury={treasury}
        signerSummary={signerSummary}
        pendingCount={pendingActions.length}
        loading={loading}
        oracleWarning={oracleWarning}
        freshness={treasuryFreshness}
      />

      {oracleWarning.degraded && (
        <Alert className="border-amber-500/50 bg-amber-500/10 text-amber-200">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          <AlertDescription className="text-xs">
            <strong>Oracle valuation degraded:</strong> {oracleWarning.reasons.join(' · ')}. Unpriced asset conversions and FX totals may be paused until quorum recovers.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Financial state (larger) */}
        <div className="lg:col-span-8 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Financial Snapshot</CardTitle>
            </CardHeader>
            <CardContent>
              {loading && <p>Loading treasury snapshot…</p>}
              {error && <p className="text-red-500">{error}</p>}
              {treasury && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-xs text-muted-foreground">Treasury Balance ({treasury.currency || 'cUSD'})</div>
                      <div className="text-3xl font-semibold tabular-nums">
                        {treasury.totalValueUsd !== undefined
                          ? `$${Number(treasury.totalValueUsd).toLocaleString()}`
                          : treasury.balances?.total !== undefined
                            ? `${Number(treasury.balances.total).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${treasury.currency || 'cUSD'}`
                            : '—'}
                      </div>
                      {treasury.accounting?.basis === 'indexed_cusd_treasury_positions' && (
                        <div className="mt-1 max-w-xl text-xs text-muted-foreground">
                          Indexed cUSD treasury positions. The recorded wallet transaction journal is separate.
                          Pending here means pending withdrawals, not pending member payments.
                        </div>
                      )}
                      {oracleWarning.kesRate && treasury.balances?.available !== undefined && (
                        <div className="text-xs text-muted-foreground tabular-nums mt-0.5">
                          ≈ KSh {(Number(treasury.balances.available) * oracleWarning.kesRate).toLocaleString(undefined, { maximumFractionDigits: 0 })} available (@ {oracleWarning.kesRate.toFixed(2)} KES/USD)
                        </div>
                      )}
                    </div>
                    <div className="min-w-[230px]">
                      <div className="grid grid-cols-2 overflow-hidden rounded-md border border-slate-700 bg-slate-950/40">
                        <div className="px-3 py-2">
                          <div className="text-[10px] uppercase tracking-wide text-gray-500">Available</div>
                          <div className="font-semibold tabular-nums">
                            {Number(treasury.balances?.available ?? 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                          </div>
                        </div>
                        <div className="border-l border-slate-700 px-3 py-2">
                          <div className="text-[10px] uppercase tracking-wide text-gray-500">Pending Withdrawals</div>
                          <div className="font-semibold tabular-nums">
                            {Number(treasury.balances?.pending ?? 0).toLocaleString(undefined, { maximumFractionDigits: 4 })}
                          </div>
                        </div>
                      </div>
                      {treasury.nativeBalance !== undefined && (
                        <div className="mt-1 text-right text-[11px] text-muted-foreground">
                          Native: {treasury.nativeBalance?.toLocaleString()} CELO
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-4 bg-gray-900 rounded">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="font-semibold">Vaults</h4>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label="Create new vault"
                          onClick={() => setShowVaultWizard(true)}
                          className="h-6 w-6 p-0 text-[#FF7F3F] hover:text-[#E56D2E]"
                        >
                          <Plus className="h-4 w-4" />
                        </Button>
                      </div>
                      {vaults.length === 0 ? <div className="text-sm text-gray-400 mt-2">No vaults</div> : (
                        <ul className="mt-2 space-y-2">
                          {vaults.map((v: any) => {
                            const balance = Number(v.balance ?? 0);
                            const max = Math.max(...vaults.map((item: any) => Number(item.balance ?? 0)), 1);
                            return (
                            <li key={v.id} className="text-sm">
                              <div className="flex justify-between">
                                <div>{v.name || v.currency}</div>
                                <div className="font-semibold">{balance.toLocaleString()}</div>
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
                                <div className="h-full rounded-full bg-[#FF7F3F]" style={{ width: `${Math.max(0, Math.min(100, (balance / max) * 100))}%` }} />
                              </div>
                            </li>
                          );})}
                        </ul>
                      )}
                    </div>

                    <div className="p-4 bg-gray-900 rounded">
                      <h4 className="font-semibold">Token Allocation</h4>
                      {treasury.tokenBalances ? (
                        <ul className="mt-2 text-sm space-y-1">
                          {Object.entries(treasury.tokenBalances).slice(0,6).map(([addr, t]: any) => {
                            const balance = Number(t.balanceFormatted ?? t.balance ?? 0);
                            const max = Math.max(...Object.values(treasury.tokenBalances).slice(0,6).map((item: any) => Number(item.balanceFormatted ?? item.balance ?? 0)), 1);
                            return (
                            <li key={addr} className="text-sm">
                              <div className="flex justify-between">
                                <div>{t.symbol}</div>
                                <div className="font-medium">{balance.toLocaleString()}</div>
                              </div>
                              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
                                <div className="h-full rounded-full bg-[#FF7F3F]" style={{ width: `${Math.max(0, Math.min(100, (balance / max) * 100))}%` }} />
                              </div>
                            </li>
                          );})}
                        </ul>
                      ) : <div className="text-sm text-gray-400 mt-2">No tokens</div>}
                    </div>
                  </div>

                  <div>
                    <h4 className="font-semibold mt-2">Recent Activity</h4>
                    {activity.length === 0 ? <div className="text-sm text-gray-400 mt-2">No recent activity</div> : (
                      <ul className="space-y-1 mt-2">
                        {activity.map((act: any, i: number) => (
                          <li key={i} className="flex justify-between text-sm">
                            <div>{act.type || act.event}</div>
                            <div className="text-muted-foreground">{act.timestamp ? new Date(act.timestamp).toLocaleString() : '-'}</div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Analytics & Runway</CardTitle>
            </CardHeader>
            <CardContent>
              <AnalyticsPanel activity={activity} treasury={treasury} />
            </CardContent>
          </Card>
        </div>

        {/* Right: Operational state (smaller) */}
        <div className="lg:col-span-4 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Treasury Security</CardTitle>
            </CardHeader>
            <CardContent>
              <SecurityPanel summary={signerSummary} daoId={daoId} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Execution Queue</CardTitle>
            </CardHeader>
            <CardContent>
              <div id="execution-queue" className={`${highlightExecution ? 'ring-4 ring-yellow-400 ring-opacity-40 rounded-md p-2' : ''}`}>
                <ExecutionQueue items={pendingActions} />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Governance Links</CardTitle>
            </CardHeader>
            <CardContent>
              <GovernanceLinks daoId={daoId} />
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function getActivityAmount(item: any): number {
  const raw =
    item?.amountUsd ??
    item?.amount_usd ??
    item?.valueUsd ??
    item?.value_usd ??
    item?.amount ??
    item?.meta?.amountUsd ??
    item?.metadata?.amountUsd ??
    0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function getActivityKind(item: any): 'inflow' | 'outflow' | null {
  const kind = String(item?.type ?? item?.event ?? item?.transactionType ?? item?.transaction_type ?? item?.kind ?? '').toLowerCase();
  if (['inflow', 'deposit', 'contribution', 'received', 'credit', 'funding'].includes(kind)) return 'inflow';
  if (['outflow', 'withdrawal', 'disbursement', 'payment', 'payout', 'debit', 'transfer'].includes(kind)) return 'outflow';
  return null;
}

function AnalyticsPanel({ activity, treasury }: { activity: any[]; treasury: any }) {
  const now = new Date();
  const thirtyDaysAgo = new Date(now);
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  let inflow30d = 0;
  let outflow30d = 0;
  const monthly = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
    return { label: date.toLocaleDateString(undefined, { month: 'short' }), inflow: 0, outflow: 0 };
  });

  for (const item of activity || []) {
    const kind = getActivityKind(item);
    const timestamp = item?.timestamp ?? item?.createdAt ?? item?.created_at ?? item?.time;
    const date = timestamp ? new Date(timestamp) : null;
    if (!kind || !date || Number.isNaN(date.getTime())) continue;
    const amount = getActivityAmount(item);
    if (date >= thirtyDaysAgo && date <= now) {
      if (kind === 'inflow') inflow30d += amount;
      else outflow30d += amount;
    }
    const monthIndex = monthly.findIndex((month) => {
      const monthDate = new Date(now.getFullYear(), now.getMonth() - (5 - monthly.indexOf(month)), 1);
      return date.getFullYear() === monthDate.getFullYear() && date.getMonth() === monthDate.getMonth();
    });
    if (monthIndex >= 0) {
      if (kind === 'inflow') monthly[monthIndex].inflow += amount;
      else monthly[monthIndex].outflow += amount;
    }
  }

  const avgMonthlyOutflow = monthly.reduce((sum, month) => sum + month.outflow, 0) / 6;
  const chartMax = Math.max(...monthly.flatMap((month) => [month.inflow, month.outflow]), 1);
  const net30d = inflow30d - outflow30d;
  const currency = treasury?.currency || 'cUSD';

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-md border border-slate-700 bg-slate-950/40 p-3">
          <div className="text-[10px] uppercase tracking-wide text-gray-500">30d Net Inflow</div>
          <div className={`mt-1 text-lg font-semibold tabular-nums ${net30d >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
            {net30d >= 0 ? '+' : '-'}${Math.abs(net30d).toLocaleString(undefined, { maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="rounded-md border border-slate-700 bg-slate-950/40 p-3">
          <div className="text-[10px] uppercase tracking-wide text-gray-500">Avg Monthly Outflow</div>
          <div className="mt-1 text-lg font-semibold tabular-nums">${avgMonthlyOutflow.toLocaleString(undefined, { maximumFractionDigits: 2 })}</div>
        </div>
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between text-xs text-gray-500">
          <span>6-month cash flow</span>
          <span>{currency}</span>
        </div>
        <div className="flex h-28 items-end gap-2 border-b border-slate-700 pb-1">
          {monthly.map((month) => {
            const net = month.inflow - month.outflow;
            const height = Math.max(4, Math.min(100, (Math.abs(net) / chartMax) * 100));
            return (
              <div key={month.label} className="flex h-full flex-1 flex-col items-center justify-end">
                <div
                  title={`${month.label}: ${net >= 0 ? '+' : '-'}$${Math.abs(net).toLocaleString(undefined, { maximumFractionDigits: 2 })}`}
                  className={`w-full max-w-8 rounded-t ${net >= 0 ? 'bg-emerald-500/80' : 'bg-red-500/80'}`}
                  style={{ height: `${height}%` }}
                />
                <div className="mt-1 text-[10px] text-gray-500">{month.label}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function GovernanceLinks({ daoId }: { daoId: string }) {
  const navigate = useNavigate();
  const links = [
    { label: 'DAO Proposals', description: 'Review active and approved proposals', path: `/dao/${daoId}/governance` },
    { label: 'Disbursements', description: 'Open approved treasury payouts', path: `/dao/${daoId}/treasury#disbursements` },
    { label: 'Multisig & Timelocks', description: 'Manage execution readiness', path: `/dao/${daoId}/treasury#multisig` },
  ];
  return (
    <div className="divide-y divide-slate-800">
      {links.map((link) => (
        <button
          key={link.label}
          type="button"
          onClick={() => navigate(link.path)}
          className="flex w-full items-center justify-between py-3 text-left transition-colors hover:text-[#FF7F3F]"
        >
          <div>
            <div className="text-sm font-medium">{link.label}</div>
            <div className="text-xs text-gray-500">{link.description}</div>
          </div>
          <ChevronRight className="h-4 w-4 text-gray-500" />
        </button>
      ))}
    </div>
  );
}

function TreasuryContextBar({ treasury, signerSummary, pendingCount, loading, oracleWarning, freshness }: any) {
  const headlineBalance =
    treasury?.totalValueUsd !== undefined
      ? `$${Number(treasury.totalValueUsd).toLocaleString()}`
      : treasury?.balances?.total !== undefined
        ? `${Number(treasury.balances.total).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${treasury.currency || 'cUSD'}`
        : '—';
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-slate-700 bg-gradient-to-r from-slate-900 to-slate-800 px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-gray-300">DAO Treasury</span>
        <span className="text-lg font-semibold tabular-nums">{headlineBalance}</span>
        <span className="text-xs text-gray-400">Secured by {signerSummary?.active}/{signerSummary?.total} multisig</span>
        <span className="text-xs text-gray-500">
          {freshness ? `Snapshot ${new Date(freshness).toLocaleString()}` : loading ? 'Refreshing…' : 'Snapshot unavailable'}
        </span>
        <span className="text-xs text-gray-500">Recognition may differ from confirmed payments.</span>
        <div className="flex items-center gap-2">
          {oracleWarning?.degraded && (
            <Badge className="bg-amber-500/20 text-amber-300 border border-amber-500/40 text-[10px]">
              Oracle Degraded
            </Badge>
          )}
        </div>
      </div>
      <div className={`rounded px-2 py-1 text-xs tabular-nums ${pendingCount > 0 ? 'bg-yellow-600 text-black font-medium' : 'bg-green-700 text-white'}`}>{pendingCount} Pending</div>
    </div>
  );
}

function SecurityPanel({ summary, daoId }: { summary: any; daoId: string }) {
  const navigate = useNavigate();
  const severity = summary.score >= 75 ? 'healthy' : summary.score >= 50 ? 'warning' : 'danger';
  const handleManageSecurity = () => {
    const multisigEl = document.getElementById('multisig');
    if (multisigEl) {
      multisigEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    navigate(daoId && daoId !== 'root-dao' ? `/dao/${daoId}/settings` : '/daos');
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div>
          <div className="text-sm text-gray-400">Safe Status</div>
          <div className="text-lg font-semibold">{severity === 'healthy' ? 'Healthy' : severity === 'warning' ? 'Degraded' : 'At Risk'}</div>
        </div>
        <div className="text-right">
          <div className="text-xs text-gray-400">Security Score</div>
          <div className="font-semibold tabular-nums">{summary.score ?? '—'}/100</div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        {[
          ['Signers', summary.total],
          ['Active', summary.active],
          ['Offline', summary.offline],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-md border border-slate-700 bg-slate-950/40 px-2 py-2 text-center">
            <div className="text-[10px] uppercase tracking-wide text-gray-500">{label}</div>
            <div className="text-lg font-semibold tabular-nums">{value ?? 0}</div>
          </div>
        ))}
      </div>
      <div className="text-sm text-gray-400 tabular-nums">Threshold: {summary.threshold}</div>

      <div className="pt-2">
        <button
          type="button"
          onClick={handleManageSecurity}
          className="px-3 py-2 bg-[#FF7F3F] hover:bg-[#E56D2E] text-slate-950 font-semibold rounded transition-colors"
        >
          Manage Security
        </button>
      </div>
    </div>
  );
}

function ExecutionQueue({ items }: { items: any[] }) {
  const { toast } = useToast();
  const [localItems, setLocalItems] = useState<any[]>(items || []);
  const itemsRef = useRef(localItems);

  useEffect(() => {
    setLocalItems(items || []);
  }, [items]);

  useEffect(() => {
    itemsRef.current = localItems;
  }, [localItems]);

  useEffect(() => {
    // Poll job status for items that have a jobId
    const interval = setInterval(async () => {
      const toCheck = (itemsRef.current || []).filter(it => it.jobId && it.jobStatus !== 'completed' && it.jobStatus !== 'failed');
      if (toCheck.length === 0) return;
      await Promise.all(toCheck.map(async (it) => {
        try {
          const res = await fetch(`/api/jobs/${it.jobId}/status`);
          if (!res.ok) return;
          const s = await res.json();
          setLocalItems(prev => prev.map(p => p.jobId === it.jobId ? { ...p, jobStatus: s.status, progress: s.progress, jobError: s.error } : p));
          if (s.status === 'completed') {
            toast({ title: 'Action completed', description: `${it.title || 'Pending action'} completed.`, variant: 'success' });
          } else if (s.status === 'failed') {
            toast({ title: 'Action failed', description: `${it.title || 'Pending action'} failed: ${s.error || 'unknown'}`, variant: 'destructive' });
          }
        } catch (e) {
          // ignore per-item errors
        }
      }));
    }, 4000);
    return () => clearInterval(interval);
  }, []);

  if (!localItems || localItems.length === 0) return <div className="text-sm text-gray-400">No pending treasury actions.</div>;

  return (
    <div className="space-y-2">
      {localItems.map((it: any) => (
        <div key={it.id || it.jobId} className="p-2 bg-gray-900 rounded flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2">
              <div className="text-sm font-medium">{it.title || it.description || 'Pending Action'}</div>
              {it.jobStatus && <div className={`text-xs px-2 py-0.5 rounded ${it.jobStatus === 'completed' ? 'bg-green-700' : it.jobStatus === 'failed' ? 'bg-red-700' : 'bg-yellow-700'}`}>{it.jobStatus}</div>}
            </div>
            <div className="text-xs text-gray-400">{it.meta || it.amount || ''}</div>
            {it.requiredSignatures ? (
              <div className="mt-1">
                <div className="text-xs text-muted-foreground">{it.signaturesCollected || 0}/{it.requiredSignatures} signatures</div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full rounded-full bg-[#FF7F3F]"
                    style={{ width: `${Math.max(0, Math.min(100, ((it.signaturesCollected || 0) / it.requiredSignatures) * 100))}%` }}
                  />
                </div>
              </div>
            ) : null}
            {typeof it.progress === 'number' && <div className="text-xs text-gray-400 mt-1">Progress: {Math.round(it.progress)}%</div>}
          </div>
          <div className="text-sm text-gray-300">{it.time ? new Date(it.time).toLocaleTimeString() : ''}</div>
        </div>
      ))}
    </div>
  );
}
