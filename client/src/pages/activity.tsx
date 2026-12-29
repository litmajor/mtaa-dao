import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Bell,
  Bot,
  Copy,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  Shuffle,
  Wallet,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { authClient } from '@/utils/authClient';
import { useAuth } from '@/contexts/auth-context';
import { Money } from '@/components/ui/money';
import {
  EmptyState,
  ErrorState,
  StatusBadge,
  TransferTimeline,
} from '@/components/ui/fintech-states';

type ActivityCategory = 'alert' | 'deposit' | 'withdrawal' | 'swap' | 'lending' | 'bot' | 'transfer';
type ActivityStatus = 'pending' | 'confirmed' | 'completed' | 'failed' | 'unknown';

interface ActivityItem {
  id: string;
  category: ActivityCategory;
  direction: 'in' | 'out' | 'neutral';
  title: string;
  subtitle?: string;
  amount?: number;
  currency?: string;
  status: ActivityStatus;
  severity?: 'info' | 'warning' | 'critical';
  timestamp: Date;
  reference?: string;
  chainId?: number;
  source: string;
}

function formatRelativeTime(date: Date): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSec < 60) return 'Just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString();
}

function normalizeStatus(raw: unknown): ActivityStatus {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!s) return 'unknown' as ActivityStatus;
  if (s.includes('fail') || s.includes('error') || s.includes('revert')) return 'failed';
  if (s.includes('pend') || s.includes('init') || s.includes('await') || s.includes('bridg')) return 'pending';
  if (s.includes('confirm')) return 'confirmed';
  if (s.includes('complete') || s.includes('settle') || s === 'success' || s === 'successful' || s === 'paid') return 'completed';
  if (s === 'recorded') return 'confirmed';
  return 'unknown';
}

function mapTxCategory(txType: string): { category: ActivityCategory; direction: 'in' | 'out' | 'neutral'; label: string } {
  const t = txType.toLowerCase();
  if (t.includes('deposit') || t.includes('receive') || t.includes('fund') || t === 'in') {
    return { category: 'deposit', direction: 'in', label: 'Deposit' };
  }
  if (t.includes('withdraw') || t.includes('cashout') || t.includes('send') || t === 'out') {
    return { category: 'withdrawal', direction: 'out', label: 'Withdrawal' };
  }
  if (t.includes('swap')) {
    return { category: 'swap', direction: 'neutral', label: 'Swap' };
  }
  if (t.includes('supply') || t.includes('borrow') || t.includes('repay')) {
    return { category: 'lending', direction: t.includes('borrow') ? 'in' : 'out', label: `Lending ${txType}` };
  }
  return { category: 'transfer', direction: 'neutral', label: txType || 'Transfer' };
}

export default function ActivityPage() {
  const navigate = useNavigate();
  const { identityTransition: { userId, isTransitionSettled } } = useAuth();
  const [activeTab, setActiveTab] = useState<'all' | 'alerts' | 'deposits' | 'withdrawals' | 'defi'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'completed' | 'failed'>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedItem, setSelectedItem] = useState<ActivityItem | null>(null);

  const {
    data: items = [],
    isLoading,
    error,
    refetch,
    isFetching,
  } = useQuery<ActivityItem[]>({
    queryKey: ['identity', userId, 'activity', 'unified-feed'],
    enabled: isTransitionSettled && Boolean(userId),
    queryFn: async ({ signal }) => {
      const [txRes, rampRes, alertRes, notifRes, botRes] = await Promise.allSettled([
        authClient.get<any>('/api/v1/wallets/transactions', { signal }),
        authClient.get<any>('/api/v1/yuki/ramps/history', { signal }),
        authClient.get<any>('/api/v1/yuki/alerts', { signal }),
        authClient.get<any>('/api/notifications', { signal }),
        authClient.get<any>('/api/v1/yuki/strategies/executions', { signal }),
      ]);

      const feed: ActivityItem[] = [];

      // 1. On-chain & wallet transactions (deposits, withdrawals, swaps, lending)
      if (txRes.status === 'fulfilled') {
        const list = Array.isArray(txRes.value?.data)
          ? txRes.value.data
          : Array.isArray(txRes.value)
          ? txRes.value
          : [];
        for (const tx of list) {
          const meta = mapTxCategory(String(tx.type || 'transfer'));
          feed.push({
            id: `tx-${tx.id}`,
            category: meta.category,
            direction: meta.direction,
            title: tx.description || `${meta.label} ${tx.currency || ''}`.trim(),
            subtitle: tx.walletAddress ? `Wallet ${String(tx.walletAddress).slice(0, 6)}…${String(tx.walletAddress).slice(-4)}` : 'Wallet Transaction',
            amount: tx.amount === null || tx.amount === undefined ? undefined : Number(tx.amount),
            currency: typeof tx.currency === 'string' && tx.currency.trim() ? tx.currency.trim() : undefined,
            status: normalizeStatus(tx.status),
            timestamp: new Date(tx.createdAt || Date.now()),
            reference: tx.transactionHash || tx.id,
            chainId: tx.chainId,
            source: 'Wallet Ledger',
          });
        }
      }

      // 2. KES <-> Stablecoin ramps (deposits & withdrawals)
      if (rampRes.status === 'fulfilled') {
        const ramps = rampRes.value?.data?.orders || rampRes.value?.orders || [];
        for (const r of ramps) {
          const isDeposit = String(r.direction || r.type || '').toLowerCase().includes('fund') || String(r.direction || '').toLowerCase().includes('onramp');
          feed.push({
            id: `ramp-${r.id || r.referenceId}`,
            category: isDeposit ? 'deposit' : 'withdrawal',
            direction: isDeposit ? 'in' : 'out',
            title: isDeposit
              ? `KES Deposit → ${r.targetToken || 'USDC'}`
              : `Cash Out ${r.sourceToken || 'USDC'} → M-Pesa KES`,
            subtitle: `${r.chain || 'celo'} • ${r.phoneNumber || 'Mobile Money'}`,
            amount: Number(r.fiatAmount || r.cryptoAmount || 0),
            currency: isDeposit
              ? 'KES'
              : typeof r.sourceToken === 'string' && r.sourceToken.trim()
                ? r.sourceToken.trim()
                : typeof r.currency === 'string' && r.currency.trim()
                  ? r.currency.trim()
                  : undefined,
            status: normalizeStatus(r.status),
            timestamp: new Date(r.createdAt || Date.now()),
            reference: r.referenceId || r.id,
            source: 'KES Ramp',
          });
        }
      }

      // 3. YUKI alerts (liquidation, price, security)
      if (alertRes.status === 'fulfilled') {
        const alerts = alertRes.value?.data || alertRes.value?.alerts || [];
        if (Array.isArray(alerts)) {
          for (const a of alerts) {
            feed.push({
              id: `alert-${a.id}`,
              category: 'alert',
              direction: 'neutral',
              title: a.symbol ? `Price Alert: ${a.symbol}` : a.title || 'YUKI Trading Alert',
              subtitle: a.condition ? `${a.condition} ${a.targetPrice ?? ''}`.trim() : a.message || 'Alert rule configured',
              status: a.triggered ? 'completed' : 'pending',
              severity: a.triggered ? 'warning' : 'info',
              timestamp: new Date(a.triggeredAt || a.createdAt || Date.now()),
              reference: a.id,
              source: 'YUKI Alerts',
            });
          }
        }
      }

      // 4. Platform notifications
      if (notifRes.status === 'fulfilled') {
        const notifs = notifRes.value?.notifications || notifRes.value?.data || [];
        if (Array.isArray(notifs)) {
          for (const n of notifs.slice(0, 20)) {
            feed.push({
              id: `notif-${n.id}`,
              category: 'alert',
              direction: 'neutral',
              title: n.title || 'Account Alert',
              subtitle: n.message || n.body,
              status: n.read ? 'completed' : 'pending',
              severity: String(n.type || '').includes('warn') || String(n.type || '').includes('risk') ? 'warning' : 'info',
              timestamp: new Date(n.createdAt || Date.now()),
              reference: n.id,
              source: 'Notifications',
            });
          }
        }
      }

      // 5. Strategy bot executions
      if (botRes.status === 'fulfilled') {
        const execs = botRes.value?.data?.executions || botRes.value?.executions || [];
        if (Array.isArray(execs)) {
          for (const b of execs) {
            feed.push({
              id: `bot-${b.id}`,
              category: 'bot',
              direction: 'neutral',
              title: `Strategy Bot: ${b.strategyName || b.strategyId || 'Automated Execution'}`,
              subtitle: `${b.venue || b.exchange || 'multi-venue'} • ${b.status || 'active'}`,
              status: normalizeStatus(b.status === 'active' ? 'confirmed' : b.status),
              timestamp: new Date(b.startedAt || b.createdAt || Date.now()),
              reference: b.id,
              source: 'YUKI Bots',
            });
          }
        }
      }

      return feed.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
    },
    staleTime: 30_000,
  });

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (activeTab === 'alerts' && item.category !== 'alert') return false;
      if (activeTab === 'deposits' && item.category !== 'deposit') return false;
      if (activeTab === 'withdrawals' && item.category !== 'withdrawal') return false;
      if (activeTab === 'defi' && !['swap', 'lending', 'bot', 'transfer'].includes(item.category)) return false;

      if (statusFilter === 'pending' && item.status !== 'pending' && item.status !== 'confirmed') return false;
      if (statusFilter === 'completed' && item.status !== 'completed') return false;
      if (statusFilter === 'failed' && item.status !== 'failed') return false;

      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const hay = `${item.title} ${item.subtitle || ''} ${item.reference || ''} ${item.source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, activeTab, statusFilter, searchTerm]);

  const counts = useMemo(() => {
    const pending = items.filter((i) => i.status === 'pending' || i.status === 'confirmed').length;
    const alerts = items.filter((i) => i.category === 'alert').length;
    const deposits = items.filter((i) => i.category === 'deposit').length;
    const withdrawals = items.filter((i) => i.category === 'withdrawal').length;
    return { pending, alerts, deposits, withdrawals };
  }, [items]);

  const exportCsv = () => {
    const header = ['Timestamp', 'Category', 'Title', 'Amount', 'Currency', 'Status', 'Reference', 'Source'];
    const rows = filtered.map((i) => [
      i.timestamp.toISOString(),
      i.category,
      `"${i.title.replace(/"/g, '""')}"`,
      i.amount ?? '',
      i.currency ?? '',
      i.status,
      i.reference ?? '',
      i.source,
    ]);
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mtaa-activity-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderIcon = (item: ActivityItem) => {
    if (item.category === 'alert') {
      return item.severity === 'warning' || item.severity === 'critical' ? (
        <AlertTriangle className="w-5 h-5 text-amber-400" />
      ) : (
        <Bell className="w-5 h-5 text-sky-400" />
      );
    }
    if (item.category === 'deposit') return <ArrowDownLeft className="w-5 h-5 text-emerald-400" />;
    if (item.category === 'withdrawal') return <ArrowUpRight className="w-5 h-5 text-rose-400" />;
    if (item.category === 'swap') return <Shuffle className="w-5 h-5 text-orange-400" />;
    if (item.category === 'bot') return <Bot className="w-5 h-5 text-purple-400" />;
    return <Wallet className="w-5 h-5 text-slate-300" />;
  };

  return (
    <div className="min-h-screen bg-background text-foreground py-6 px-4 sm:px-6">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Activity &amp; Alerts</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Live deposits, withdrawals, swaps, lending actions, bots, and security alerts
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refetch()}
              disabled={isFetching}
            >
              <RefreshCw className={`w-4 h-4 mr-1.5 ${isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
              Refresh
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={exportCsv}
              disabled={filtered.length === 0}
            >
              <Download className="w-4 h-4 mr-1.5" aria-hidden="true" />
              Export CSV
            </Button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="bg-card border-border p-4">
            <p className="text-xs text-muted-foreground">Active Alerts</p>
            <p className="text-2xl font-bold text-warning tabular-nums mt-1">{counts.alerts}</p>
          </Card>
          <Card className="bg-card border-border p-4">
            <p className="text-xs text-muted-foreground">Deposits</p>
            <p className="text-2xl font-bold text-success tabular-nums mt-1">{counts.deposits}</p>
          </Card>
          <Card className="bg-card border-border p-4">
            <p className="text-xs text-muted-foreground">Withdrawals</p>
            <p className="text-2xl font-bold text-danger tabular-nums mt-1">{counts.withdrawals}</p>
          </Card>
          <Card className="bg-card border-border p-4">
            <p className="text-xs text-muted-foreground">Pending Items</p>
            <p className="text-2xl font-bold text-info tabular-nums mt-1">{counts.pending}</p>
          </Card>
        </div>

        {/* Search & Filters */}
        <Card className="bg-card border-border p-4 space-y-4">
          <div className="flex items-center gap-2 bg-background border border-input rounded-lg px-3 py-2">
            <Search className="w-4 h-4 text-muted-foreground" aria-hidden="true" />
            <input
              type="text"
              aria-label="Search activity"
              placeholder="Search deposits, withdrawals, alerts, hashes..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="bg-transparent outline-none flex-1 text-sm text-foreground placeholder:text-muted-foreground"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'all', label: 'All Activity' },
                  { id: 'alerts', label: 'Alerts' },
                  { id: 'deposits', label: 'Deposits' },
                  { id: 'withdrawals', label: 'Withdrawals' },
                  { id: 'defi', label: 'Swaps, Lending & Bots' },
                ] as const
              ).map((tab) => (
                <Button
                  key={tab.id}
                  size="sm"
                  variant={activeTab === tab.id ? 'default' : 'outline'}
                  onClick={() => setActiveTab(tab.id)}
                  className={
                    activeTab === tab.id
                      ? 'bg-orange-500 hover:bg-orange-600 text-white border-orange-500'
                      : 'border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white'
                  }
                >
                  {tab.label}
                </Button>
              ))}
            </div>

            <div className="flex flex-wrap gap-2">
              {(['all', 'pending', 'completed', 'failed'] as const).map((st) => (
                <Button
                  key={st}
                  size="sm"
                  variant={statusFilter === st ? 'default' : 'outline'}
                  onClick={() => setStatusFilter(st)}
                  className={
                    statusFilter === st
                      ? 'bg-slate-700 text-white border-slate-600'
                      : 'border-slate-800 text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }
                >
                  {st === 'completed' ? 'Settled' : st.charAt(0).toUpperCase() + st.slice(1)}
                </Button>
              ))}
            </div>
          </div>
        </Card>

        {/* Feed States: Loading, Error, Empty, List */}
        {error && (
          <ErrorState
            title="Could not load activity feed"
            message={error instanceof Error ? error.message : 'Unable to fetch activity'}
            onRetry={() => void refetch()}
          />
        )}

        {isLoading ? (
          <div className="space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-20 rounded-xl bg-slate-900/70 border border-slate-800 animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <EmptyState
            title="No activity yet"
            description="Your real deposits, withdrawals, swaps, lending actions, and security alerts will appear here."
            actionLabel="Go to Wallet"
            onAction={() => navigate('/wallet')}
          />
        ) : (
          <Card className="bg-slate-900/90 border-slate-800 divide-y divide-slate-800 overflow-hidden">
            {filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedItem(item)}
                className="w-full text-left p-4 hover:bg-slate-800/60 transition-colors flex items-center justify-between gap-4"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="h-10 w-10 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-center shrink-0">
                    {renderIcon(item)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-semibold text-white truncate">{item.title}</p>
                      <Badge variant="outline" className="border-slate-700 text-slate-400 text-[10px]">
                        {item.source}
                      </Badge>
                    </div>
                    <p className="text-xs text-slate-400 truncate mt-0.5">
                      {item.subtitle || item.category} • {formatRelativeTime(item.timestamp)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {typeof item.amount === 'number' && (
                    <Money
                      amount={item.amount}
                      currency={item.currency}
                      direction={item.direction}
                      size="sm"
                    />
                  )}
                  <StatusBadge status={item.status} />
                </div>
              </button>
            ))}
          </Card>
        )}
      </div>

      {/* Receipt & Timeline Detail Modal */}
      <Dialog open={!!selectedItem} onOpenChange={(open) => !open && setSelectedItem(null)}>
        <DialogContent className="bg-slate-900 border-slate-800 text-white sm:max-w-md">
          {selectedItem && (
            <>
              <DialogHeader>
                <DialogTitle className="text-white flex items-center gap-2">
                  <ShieldCheck className="w-5 h-5 text-emerald-400" />
                  {selectedItem.title}
                </DialogTitle>
                <DialogDescription className="text-slate-400">
                  {selectedItem.source} • {selectedItem.timestamp.toLocaleString()}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                {typeof selectedItem.amount === 'number' && (
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 flex items-center justify-between">
                    <span className="text-xs text-slate-400">Amount</span>
                    <Money
                      amount={selectedItem.amount}
                      currency={selectedItem.currency}
                      direction={selectedItem.direction}
                      size="lg"
                    />
                  </div>
                )}

                <TransferTimeline
                  currentStep={
                    selectedItem.status === 'completed'
                      ? 3
                      : selectedItem.status === 'confirmed'
                      ? 2
                      : selectedItem.status === 'pending'
                      ? 1
                      : 0
                  }
                />

                {selectedItem.reference && (
                  <div className="rounded-xl bg-slate-950 border border-slate-800 p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-400">Reference / Tx Hash</p>
                      <p className="font-mono text-xs text-slate-200 truncate">{selectedItem.reference}</p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label="Copy reference"
                      onClick={() => navigator.clipboard?.writeText(selectedItem.reference || '')}
                      className="text-slate-300 hover:text-white"
                    >
                      <Copy className="w-4 h-4" aria-hidden="true" />
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
