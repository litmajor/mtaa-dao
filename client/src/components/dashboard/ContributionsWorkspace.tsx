import React, { useState, useEffect } from 'react';
import { getContributionLedger, exportContributionLedger, confirmContribution, getContributionReconciliation } from '../../api/contributionsApi';
import { Button } from '@/components/ui/button';
import { Download, CheckCircle, Clock, AlertTriangle, Plus } from 'lucide-react';
import RecordPaymentModal from '../modals/RecordPaymentModal';
import { toast } from 'sonner';
import { EmptyState, ErrorState } from '@/components/ui/fintech-states';

export default function ContributionsWorkspace({
  daoId,
  memberView = false,
}: {
  daoId: string;
  memberView?: boolean;
}) {
  const [loading, setLoading] = useState(true);
  const [ledger, setLedger] = useState<any[]>([]);
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summaryRows, setSummaryRows] = useState<any[]>([]);
  const [offset, setOffset] = useState(0);
  const [pagination, setPagination] = useState<any>(null);
  const [reconciliation, setReconciliation] = useState<{ contributionId: string; data: any } | null>(null);
  const [reconciliationLoading, setReconciliationLoading] = useState(false);
  const [reconciliationError, setReconciliationError] = useState<string | null>(null);
  const pageSize = 50;

  const loadData = async (nextOffset = offset) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getContributionLedger(daoId, {
        limit: pageSize,
        offset: nextOffset,
        ...(memberView ? { member: 'me' as const } : {}),
      });
      if (res && res.ledger) {
        setLedger(res.ledger);
        setSummaryRows(res.summary || []);
        setPagination(res.pagination);
      } else if (res && Array.isArray(res)) {
        setLedger(res);
        setSummaryRows([]);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to load ledger');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setOffset(0);
    loadData(0);
  }, [daoId, memberView]);

  const changePage = (nextOffset: number) => {
    setOffset(nextOffset);
    loadData(nextOffset);
  };

  const handleExport = async () => {
    try {
      const blob = await exportContributionLedger(daoId);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dao_${daoId}_contributions.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } catch (e: any) {
      toast.error(e?.message || 'Failed to export CSV');
    }
  };

  const handleConfirm = async (contributionId: string) => {
    try {
      await confirmContribution(daoId, contributionId);
      toast.success('Contribution approved');
      loadData();
    } catch (e: any) {
      toast.error(e?.message || 'Failed to confirm contribution');
    }
  };

  const inspectReconciliation = async (contributionId: string) => {
    setReconciliationLoading(true);
    setReconciliationError(null);
    try {
      const data = await getContributionReconciliation(daoId, contributionId);
      setReconciliation({ contributionId, data });
    } catch (e: any) {
      setReconciliation(null);
      setReconciliationError(e?.message || 'Unable to load treasury reconciliation');
    } finally {
      setReconciliationLoading(false);
    }
  };

  const reconciliationLabel = (status: string | undefined) => {
    if (status === 'treasury_reconciled') return 'Treasury reconciled';
    if (status === 'reconciliation_evidence_incomplete') return 'Evidence incomplete';
    if (status === 'awaiting_treasury_reconciliation') return 'Awaiting treasury reconciliation';
    return 'Not applicable';
  };

  if (loading && ledger.length === 0) {
    return (
      <div className="bg-card text-card-foreground rounded-xl p-4 md:p-6 border border-border animate-pulse">
        <div className="h-6 bg-muted rounded w-1/3 mb-4"></div>
        <div className="h-32 bg-muted rounded w-full"></div>
      </div>
    );
  }

  return (
    <div className="bg-card text-card-foreground rounded-xl p-4 md:p-6 border border-border shadow-sm">
      {/* Header Row */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
        <div>
          <h3 className="text-xl font-bold text-foreground flex items-center gap-2">
            {memberView ? 'My contribution history' : 'Contributions'}
          </h3>
          <div className="text-muted-foreground text-sm mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {summaryRows.length === 0 ? (
              <span>No recorded ledger totals</span>
            ) : summaryRows.map((row) => (
              <span key={`${row.currency}:${row.status}`}>
                Ledger: {row.currency} {Number(row.amount || 0).toLocaleString()} ({row.status})
              </span>
            ))}
          </div>
        </div>
        
        {/* Action Bar */}
        <div className="flex items-center gap-2 flex-wrap">
          {!memberView && <Button onClick={() => setShowRecordModal(true)} size="sm" className="min-h-10">
            <Plus className="w-4 h-4 mr-2" aria-hidden="true" />
            Record Payment
          </Button>}
          <Button onClick={handleExport} variant="outline" size="sm" className="min-h-10">
            <Download className="w-4 h-4 mr-2" aria-hidden="true" />
            Export CSV
          </Button>
        </div>
      </div>

      {error && (
        <div className="mb-4">
          <ErrorState title="Failed to load ledger" message={error} onRetry={() => void loadData()} />
        </div>
      )}

      {/* Ledger: compact cards on small screens */}
      <div className="md:hidden space-y-3">
        {ledger.map((entry) => (
          <div key={entry.id} className="rounded-lg border border-border bg-muted/40 p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-foreground">
                  {entry.contributorName || entry.userName || entry.userId?.substring(0,8) || 'Member'}
                </div>
                <div className="mt-1 text-xs text-muted-foreground">{entry.purpose || entry.description || 'Contribution'}</div>
              </div>
              <div className="text-right text-sm font-semibold text-foreground tabular-nums">
                {entry.currency || 'UNKNOWN'} {Number(entry.amount || 0).toLocaleString()}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">{new Date(entry.timestamp || entry.createdAt).toLocaleDateString()}</span>
              <span className="text-foreground">Record: {entry.status}</span>
            </div>
            {entry.paymentStatus && (
              <div className="mt-2 text-xs text-muted-foreground">Payment: {String(entry.paymentStatus).replace(/_/g, ' ')}</div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              {!memberView && entry.status === 'pending' && (
                <Button onClick={() => handleConfirm(entry.id)} variant="outline" size="sm" className="min-h-10">
                  Approve
                </Button>
              )}
              <Button onClick={() => inspectReconciliation(entry.id)} variant="outline" size="sm" className="min-h-10">
                Reconciliation
              </Button>
            </div>
          </div>
        ))}
        {ledger.length === 0 && (
          <EmptyState
            title="No contributions found"
            description="No contributions have been recorded for this community yet."
          />
        )}
      </div>

      {/* Ledger Table */}
      <div className="hidden md:block bg-muted/30 rounded-lg border border-border overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border text-xs uppercase text-muted-foreground">
              <th className="px-4 py-3 font-medium">Member</th>
              <th className="px-4 py-3 font-medium">Amount</th>
              <th className="px-4 py-3 font-medium">Date</th>
              <th className="px-4 py-3 font-medium">Ref / Method</th>
              <th className="px-4 py-3 font-medium">Record / settlement</th>
              <th className="px-4 py-3 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ledger.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-muted-foreground text-sm">
                  No contributions found for this community.
                </td>
              </tr>
            ) : (
              ledger.map((entry) => {
                const statusColor =
                ['approved', 'completed', 'rotation_pending', 'confirmed', 'paid'].includes(entry.status) ? 'text-success bg-success/10' :
                  entry.status === 'pending' || entry.status === 'recorded' ? 'text-warning bg-warning/10' :
                  'text-danger bg-danger/10';

                return (
                  <tr key={entry.id} className="hover:bg-muted/50 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-medium text-foreground text-sm">
                        {entry.contributorName || entry.userName || entry.userId?.substring(0,8) || 'Unknown'}
                      </div>
                      {entry.contributorPhone && (
                        <div className="text-xs text-muted-foreground">{entry.contributorPhone}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-foreground font-medium tabular-nums">
                      {entry.currency || 'UNKNOWN'} {(Number(entry.amount || 0)).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-sm text-muted-foreground">
                      {new Date(entry.timestamp || entry.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      <div className="text-foreground">{entry.mpesaRef || entry.transactionHash?.substring(0,8) || '—'}</div>
                      <div className="text-xs text-muted-foreground">{entry.paymentMethod || entry.method || 'M-Pesa'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium capitalize ${statusColor}`}>
                        {['approved', 'completed', 'rotation_pending', 'confirmed', 'paid'].includes(entry.status) ? <CheckCircle className="w-3 h-3 mr-1" aria-hidden="true" /> :
                         entry.status === 'pending' || entry.status === 'recorded' ? <Clock className="w-3 h-3 mr-1" aria-hidden="true" /> :
                         <AlertTriangle className="w-3 h-3 mr-1" aria-hidden="true" />}
                        {entry.status}
                      </span>
                      {entry.paymentStatus && (
                        <div className="mt-1 text-xs text-muted-foreground">
                          Payment: {String(entry.paymentStatus).replace(/_/g, ' ')}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!memberView && entry.status === 'pending' && (
                        <Button onClick={() => handleConfirm(entry.id)} variant="outline" size="sm" className="min-h-9 text-xs px-2.5">
                          Approve
                        </Button>
                      )}
                      <Button
                        onClick={() => inspectReconciliation(entry.id)}
                        variant="outline"
                        size="sm"
                        className="ml-2 min-h-9 text-xs px-2.5"
                      >
                        Reconciliation
                      </Button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {(reconciliation || reconciliationLoading || reconciliationError) && (
        <div className="mt-4 rounded-lg border border-border bg-muted/40 p-4" aria-live="polite">
          {reconciliationLoading && <div className="text-sm text-muted-foreground">Loading reconciliation evidence…</div>}
          {reconciliationError && <div className="text-sm text-danger">{reconciliationError}</div>}
          {reconciliation && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-foreground">Treasury reconciliation</h4>
                <span className="text-xs text-muted-foreground">{reconciliationLabel(reconciliation.data?.status)}</span>
              </div>
              <div className="text-xs text-muted-foreground break-all">Contribution: {reconciliation.contributionId}</div>
              {reconciliation.data?.walletTransactionId && (
                <div className="text-xs text-foreground break-all">
                  Treasury credit: {reconciliation.data.walletTransactionId}
                  {' '}— {reconciliation.data.walletTransactionAmount} {reconciliation.data.walletTransactionCurrency}
                </div>
              )}
              {reconciliation.data?.inflowEventId && (
                <div className="text-xs text-foreground break-all">
                  On-chain inflow: {reconciliation.data.inflowEventId}
                  {reconciliation.data.inflowTxHash ? ` (${reconciliation.data.inflowTxHash})` : ''}
                </div>
              )}
              {reconciliation.data?.status === 'treasury_reconciled' && (
                <div className="text-xs text-success">
                  A treasury credit record is linked. This is evidence, not proof that every treasury balance system is current.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {pagination && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>
            Showing {pagination.offset + 1}-{Math.min(pagination.offset + ledger.length, pagination.total)} of {pagination.total}
          </span>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={offset === 0 || loading}
              onClick={() => changePage(Math.max(0, offset - pageSize))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={offset + ledger.length >= (pagination.total || 0) || loading}
              onClick={() => changePage(offset + pageSize)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {showRecordModal && (
        <RecordPaymentModal
          isOpen={showRecordModal}
          daoId={daoId}
          onClose={() => setShowRecordModal(false)}
          onSuccess={() => {
            setShowRecordModal(false);
            loadData();
          }}
        />
      )}
    </div>
  );
}
