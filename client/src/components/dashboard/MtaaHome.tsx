import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  Building2,
  Compass,
  FileText,
  ListChecks,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import TransferModal from '@/components/modals/TransferModal';
import { Button, buttonVariants, type ButtonSize } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { EmptyState, ErrorState, StatusBadge } from '@/components/ui/fintech-states';
import { FinancialContext, FinancialFreshness } from '@/components/ui/financial-context';
import { Money } from '@/components/ui/money';
import { useAuth } from '@/contexts/auth-context';
import { useDaoContext } from '@/contexts/dao-context';
import { useFeatures } from '@/contexts/features-context';
import { useEnvironmentSwitch, type SubprofileType } from '@/contexts/persona-context';
import { useNotificationData } from '@/hooks/useNotifications';
import { authClient } from '@/utils/authClient';
import { buildEnvironmentUrl } from '@/utils/environmentRoutes';
import { cn } from '@/lib/utils';

function HomeSectionShell({
  title,
  subtitle,
  icon,
  updatedAt,
  isStale,
  isPartial,
  headerAction,
  emphasis = 'standard',
  className,
  children,
}: {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  updatedAt?: number;
  isStale?: boolean;
  isPartial?: boolean;
  headerAction?: React.ReactNode;
  emphasis?: 'primary' | 'standard' | 'compact';
  className?: string;
  children: React.ReactNode;
}) {
  const emphasisClass =
    emphasis === 'primary'
      ? 'border-primary/20 shadow-sm'
      : emphasis === 'compact'
        ? 'p-4'
        : '';

  return (
    <section
      aria-label={title}
      className={cn(
        'rounded-xl border border-border bg-card p-5 space-y-4',
        emphasisClass,
        className,
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 text-muted-foreground">{icon}</div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">{title}</h2>
              {isPartial && (
                <Badge className="bg-warning/15 text-warning border-warning/30 text-[11px]">
                  Partial data
                </Badge>
              )}
              {isStale && (
                <Badge className="bg-muted text-muted-foreground border-border text-[11px]">
                  Stale
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{subtitle}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {updatedAt ? (
            <FinancialFreshness
              asOf={new Date(updatedAt)}
              stale={isStale}
            />
          ) : null}
          {headerAction}
        </div>
      </div>
      {children}
    </section>
  );
}

function SectionSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div className="space-y-2.5" role="status" aria-label="Loading section">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="h-10 rounded-lg bg-muted animate-pulse" />
      ))}
    </div>
  );
}

function ActionLink({
  to,
  label,
  accessibleLabel,
  primary = false,
  icon,
  size = 'sm',
}: {
  to: string;
  label: string;
  accessibleLabel?: string;
  primary?: boolean;
  icon?: React.ReactNode;
  size?: ButtonSize;
}) {
  return (
    <Link
      to={to}
      aria-label={accessibleLabel ?? label}
      className={cn(
        buttonVariants({
          variant: primary ? 'primary' : 'outline',
          size,
        }),
        'gap-2 whitespace-nowrap',
      )}
    >
      {icon}
      {label}
    </Link>
  );
}

function formatActivityTimestamp(value: string): string {
  if (!value) return 'Time unavailable';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString();
}

interface WalletBalanceAccount {
  walletId?: string;
  currency?: string;
  balance?: unknown;
  available?: unknown;
  locked?: unknown;
}

interface WalletAccountsResponse {
  balances?: WalletBalanceAccount[];
  accountCount?: number;
  totalValueUSD?: unknown;
  lastUpdated?: string;
}

interface YukiPortfolioAccount {
  credentialId?: string;
  exchange?: string;
  label?: string | null;
  isSandbox?: boolean;
  balances?: Record<string, unknown>;
}

interface YukiPortfolioResponse {
  totalValueUsd?: unknown;
  timestamp?: string;
  accounts?: YukiPortfolioAccount[];
  openPositions?: unknown[];
  warnings?: unknown[];
}

interface PaymentRequestStatsGroup {
  total?: unknown;
  paid?: unknown;
  pending?: unknown;
  expired?: unknown;
  totalAmount?: unknown;
}

interface PaymentRequestStatsResponse {
  sent?: PaymentRequestStatsGroup;
  received?: PaymentRequestStatsGroup;
}

interface BillSplitSummary {
  id?: string;
  title?: string;
  creatorId?: string;
  currency?: string;
  totalAmount?: unknown;
  status?: string;
  createdAt?: string;
}

interface BillSplitListResponse {
  billSplits?: BillSplitSummary[];
  total?: unknown;
  count?: unknown;
}

interface RecurringPaymentSummary {
  id?: string;
  amount?: unknown;
  currency?: string;
  status?: string;
  metadata?: Record<string, unknown>;
  nextPayment?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface RecurringPaymentListResponse {
  recurring?: RecurringPaymentSummary[];
  total?: unknown;
}

interface EscrowSummary {
  id?: string;
  payerId?: string;
  payeeId?: string;
  mediatorId?: string;
  amount?: unknown;
  currency?: string;
  status?: string;
  metadata?: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}

interface EscrowListResponse {
  escrows?: EscrowSummary[];
}

interface AttentionItem {
  id: string;
  title: string;
  description: string;
  source: string;
  status: string;
  timestamp?: string;
  destination: string;
  dedupeKey: string;
}

function isFiniteMonetaryValue(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'string' || value.trim() === '') return false;
  return Number.isFinite(Number(value));
}

function toCount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asText(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function metadataText(metadata: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = metadata?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function formatYukiWarning(warning: unknown): string {
  if (typeof warning === 'string') return warning;
  if (warning && typeof warning === 'object') {
    const record = warning as Record<string, unknown>;
    const exchange = typeof record.exchange === 'string' ? record.exchange : 'Exchange';
    const error = typeof record.error === 'string' ? record.error : 'Sync warning';
    return `${exchange}: ${error}`;
  }
  return 'Exchange sync warning';
}

export function MtaaHome() {
  const { identityTransition } = useAuth();
  const { userId, isTransitionSettled } = identityTransition;
  const isIdentityReady = isTransitionSettled && Boolean(userId);

  const { membershipState, selectionState, selectedDao, selectedDaoId, refreshDaos } = useDaoContext();
  const {
    features,
    isFeatureEnabled,
    loading: featuresLoading,
    error: featuresError,
    refreshFeatures,
  } = useFeatures();
  const { switchEnvironment, isSwitching } = useEnvironmentSwitch();
  const [switchError, setSwitchError] = React.useState<string | null>(null);
  const [transferModalOpen, setTransferModalOpen] = React.useState(false);

  // 1. Personal Resources: personal wallet accounts + linked exchange (kept strictly distinct)
  const walletAccountsQuery = useQuery<WalletAccountsResponse>({
    queryKey: ['identity', userId, 'home', 'wallet-accounts'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<WalletAccountsResponse>('/api/v1/wallets/balance/accounts', { signal }),
  });

  const yukiPortfolioQuery = useQuery<YukiPortfolioResponse>({
    queryKey: ['identity', userId, 'home', 'yuki-portfolio'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<YukiPortfolioResponse>('/api/v1/yuki/portfolio', { signal }),
  });

  // 2. Money Activity: compose verified personal wallet, payment, and self-custody ramp sources
  const walletTxQuery = useQuery({
    queryKey: ['identity', userId, 'home', 'wallet-transactions'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) => authClient.get<any>('/api/v1/wallets/transactions', { signal }),
  });

  const walletPaymentsQuery = useQuery({
    queryKey: ['identity', userId, 'home', 'wallet-payments'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) => authClient.get<any>('/api/v1/wallets/payments/history?limit=10', { signal }),
  });

  const walletRampsQuery = useQuery({
    queryKey: ['identity', userId, 'home', 'wallet-ramps'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) => authClient.get<any>('/api/v1/wallets/self-custody-ramps/history', { signal }),
  });

  // 3. Attention: unread notifications + trading alerts + authorized-DAO active proposals
  const notificationsQuery = useNotificationData('unread');
  const yukiAlertsQuery = useQuery({
    queryKey: ['identity', userId, 'home', 'yuki-alerts'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) => authClient.get<any>('/api/v1/yuki/alerts', { signal }),
  });

  const isAuthorizedDaoSelected =
    isIdentityReady && selectionState.status === 'authorized' && Boolean(selectedDaoId);
  const daoProposalsQuery = useQuery({
    queryKey: ['identity', userId, 'home', 'dao-proposals', selectedDaoId],
    enabled: isAuthorizedDaoSelected,
    queryFn: ({ signal }) =>
      authClient.get<any>(
        `/api/proposals?daoId=${encodeURIComponent(String(selectedDaoId))}&status=active&limit=5`,
        { signal },
      ),
  });

  const paymentRequestStatsQuery = useQuery<PaymentRequestStatsResponse>({
    queryKey: ['identity', userId, 'home', 'payment-request-stats'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<PaymentRequestStatsResponse>(
        '/api/payment-requests/stats/summary',
        { signal },
      ),
  });

  const billSplitsQuery = useQuery<BillSplitListResponse>({
    queryKey: ['identity', userId, 'home', 'bill-splits'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<BillSplitListResponse>(
        '/api/v1/wallets/payments/split',
        { signal },
      ),
  });

  const recurringPaymentsQuery = useQuery<RecurringPaymentListResponse>({
    queryKey: ['identity', userId, 'home', 'recurring-payments'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<RecurringPaymentListResponse>(
        '/api/v1/wallets/payments/recurring',
        { signal },
      ),
  });

  const escrowsQuery = useQuery<EscrowListResponse>({
    queryKey: ['identity', userId, 'home', 'escrows'],
    enabled: isIdentityReady,
    queryFn: ({ signal }) =>
      authClient.get<EscrowListResponse>(
        '/api/escrow/my-escrows',
        { signal },
      ),
  });

  const handleEnvSwitch = async (env: SubprofileType) => {
    setSwitchError(null);
    try {
      await switchEnvironment(env);
    } catch (err) {
      setSwitchError(err instanceof Error ? err.message : 'Failed to switch environment');
    }
  };

  // Derive Personal Resources state (never combine currencies into an unlabeled total)
  const walletLoading = walletAccountsQuery.isLoading;
  const yukiLoading = yukiPortfolioQuery.isLoading;
  const resourcesLoading = walletLoading && yukiLoading;
  const walletFailed = walletAccountsQuery.isError;
  const yukiFailed = yukiPortfolioQuery.isError;
  const resourcesStale = walletAccountsQuery.isStale || yukiPortfolioQuery.isStale;
  const resourcesUpdatedAt = Math.max(
    walletAccountsQuery.dataUpdatedAt || 0,
    yukiPortfolioQuery.dataUpdatedAt || 0,
  ) || undefined;

  const walletAccounts: WalletBalanceAccount[] = Array.isArray(walletAccountsQuery.data?.balances)
    ? walletAccountsQuery.data.balances
    : Array.isArray(walletAccountsQuery.data)
      ? walletAccountsQuery.data
      : [];

  const yukiAccounts: YukiPortfolioAccount[] = Array.isArray(yukiPortfolioQuery.data?.accounts)
    ? yukiPortfolioQuery.data.accounts
    : [];
  const yukiOpenPositions: unknown[] = Array.isArray(yukiPortfolioQuery.data?.openPositions)
    ? yukiPortfolioQuery.data.openPositions
    : [];
  const yukiTotalUsd = yukiPortfolioQuery.data?.totalValueUsd;
  const yukiTotalUsdAmount = isFiniteMonetaryValue(yukiTotalUsd)
    ? yukiTotalUsd
    : null;
  const walletLastUpdated =
    typeof walletAccountsQuery.data?.lastUpdated === 'string'
      ? walletAccountsQuery.data.lastUpdated
      : undefined;
  const yukiTimestamp =
    typeof yukiPortfolioQuery.data?.timestamp === 'string'
      ? yukiPortfolioQuery.data.timestamp
      : undefined;
  const yukiWarnings: unknown[] = Array.isArray(yukiPortfolioQuery.data?.warnings)
    ? yukiPortfolioQuery.data.warnings
    : [];
  const walletContractMissing =
    walletAccountsQuery.isSuccess &&
    !Array.isArray(walletAccountsQuery.data?.balances) &&
    !Array.isArray(walletAccountsQuery.data);
  const yukiContractMissing =
    yukiPortfolioQuery.isSuccess &&
    !Array.isArray(yukiPortfolioQuery.data?.accounts);
  const yukiPositionsContractMissing =
    yukiPortfolioQuery.isSuccess &&
    !Array.isArray(yukiPortfolioQuery.data?.openPositions);
  const yukiWarningsContractMissing =
    yukiPortfolioQuery.isSuccess &&
    !Array.isArray(yukiPortfolioQuery.data?.warnings);
  const walletPartial =
    walletAccounts.some((account) =>
      typeof account.currency !== 'string' ||
      account.currency.trim() === '' ||
      !isFiniteMonetaryValue(account.available),
    );
  const resourcesPartial =
    (walletFailed && !yukiFailed) ||
    (!walletFailed && yukiFailed) ||
    walletContractMissing ||
    yukiContractMissing ||
    yukiPositionsContractMissing ||
    yukiWarningsContractMissing ||
    walletPartial ||
    yukiWarnings.length > 0;
  const walletUnavailable = walletFailed || walletContractMissing;
  const yukiUnavailable = yukiFailed || yukiContractMissing;

  // Derive Money Activity state across verified independent sources
  const activityQueries = [walletTxQuery, walletPaymentsQuery, walletRampsQuery];
  const activityLoading = activityQueries.some((q) => q.isLoading);
  const activityStale = activityQueries.some((q) => q.isStale);
  const activityUpdatedAt =
    Math.max(...activityQueries.map((q) => q.dataUpdatedAt || 0)) || undefined;

  const rawWalletTxs: any[] = Array.isArray(walletTxQuery.data?.data)
    ? walletTxQuery.data.data
    : Array.isArray(walletTxQuery.data?.transactions)
      ? walletTxQuery.data.transactions
      : Array.isArray(walletTxQuery.data)
        ? walletTxQuery.data
        : [];
  const rawPaymentHistory: any[] = Array.isArray(walletPaymentsQuery.data?.history)
    ? walletPaymentsQuery.data.history
    : Array.isArray(walletPaymentsQuery.data?.data?.history)
      ? walletPaymentsQuery.data.data.history
      : [];
  const rawRampHistory: any[] = Array.isArray(walletRampsQuery.data?.data)
    ? walletRampsQuery.data.data
    : Array.isArray(walletRampsQuery.data)
      ? walletRampsQuery.data
      : [];
  const walletTxContractMissing =
    walletTxQuery.isSuccess &&
    !Array.isArray(walletTxQuery.data?.data) &&
    !Array.isArray(walletTxQuery.data?.transactions) &&
    !Array.isArray(walletTxQuery.data);
  const paymentHistoryContractMissing =
    walletPaymentsQuery.isSuccess &&
    !Array.isArray(walletPaymentsQuery.data?.history) &&
    !Array.isArray(walletPaymentsQuery.data?.data?.history);
  const rampHistoryContractMissing =
    walletRampsQuery.isSuccess &&
    !Array.isArray(walletRampsQuery.data?.data) &&
    !Array.isArray(walletRampsQuery.data);
  const activityUnavailable = [
    walletTxQuery.isError,
    walletPaymentsQuery.isError,
    walletRampsQuery.isError,
  ];
  const activityContractMissing = [
    walletTxContractMissing,
    paymentHistoryContractMissing,
    rampHistoryContractMissing,
  ];
  const activityAllFailed = activityUnavailable.every(
    (failed, index) => failed || activityContractMissing[index],
  );
  const activitySomeFailed =
    activityUnavailable.some(Boolean) ||
    activityContractMissing.some(Boolean);
  const activityPartial = activitySomeFailed && !activityAllFailed;

  const activityItems = [
    ...rawWalletTxs.map((tx: any, idx: number) => ({
      id: `wallet-${tx.id || idx}`,
      source: 'Wallet',
      label: tx.description || tx.type || 'Wallet transaction',
      amount: tx.amount,
      currency: tx.currency || '',
      status: typeof tx.status === 'string' ? tx.status : '',
      createdAt: tx.createdAt || tx.timestamp || '',
    })),
    ...rawPaymentHistory.map((p: any, idx: number) => ({
      id: `payment-${p.id || idx}`,
      source: 'Payment',
      label: p.description || p.type || 'Wallet transfer',
      amount: p.amount,
      currency: p.currency || '',
      status: typeof p.status === 'string' ? p.status : '',
      createdAt: p.createdAt || '',
    })),
    ...rawRampHistory.map((r: any, idx: number) => ({
      id: `ramp-${r.referenceId || r.id || idx}`,
      source: 'Ramp',
      label: r.direction ? `${String(r.direction)} ramp` : 'Self-custody ramp',
      amount: r.amount ?? r.fiatAmount,
      currency: r.currency || r.fiatCurrency || '',
      status: typeof r.status === 'string' ? r.status : '',
      createdAt: r.createdAt || '',
    })),
  ].sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return tb - ta;
  });

  // Derive Attention state (never synthesize 0 from failed endpoints)
  const attentionLoading =
    notificationsQuery.isLoading ||
    yukiAlertsQuery.isLoading ||
    paymentRequestStatsQuery.isLoading ||
    billSplitsQuery.isLoading ||
    escrowsQuery.isLoading ||
    (isAuthorizedDaoSelected && daoProposalsQuery.isLoading);
  const unreadNotifs = notificationsQuery.data?.notifications ?? [];
  const notificationsContractMissing =
    notificationsQuery.isSuccess &&
    !Array.isArray(notificationsQuery.data?.notifications);
  const rawAlerts: any[] = Array.isArray(yukiAlertsQuery.data?.alerts)
    ? yukiAlertsQuery.data.alerts
    : Array.isArray(yukiAlertsQuery.data)
      ? yukiAlertsQuery.data
      : [];
  const alertsContractMissing =
    yukiAlertsQuery.isSuccess &&
    !Array.isArray(yukiAlertsQuery.data?.alerts) &&
    !Array.isArray(yukiAlertsQuery.data);
  const attentionStale =
    notificationsQuery.isStale ||
    yukiAlertsQuery.isStale ||
    paymentRequestStatsQuery.isStale ||
    billSplitsQuery.isStale ||
    escrowsQuery.isStale ||
    (isAuthorizedDaoSelected && daoProposalsQuery.isStale);
  const rawProposals: any[] = isAuthorizedDaoSelected
    ? Array.isArray(daoProposalsQuery.data?.data)
      ? daoProposalsQuery.data.data
      : Array.isArray(daoProposalsQuery.data)
        ? daoProposalsQuery.data
        : []
    : [];

  const paymentRequestStats = paymentRequestStatsQuery.data;
  const paymentRequestStatsContractMissing =
    paymentRequestStatsQuery.isSuccess &&
    (
      !isRecord(paymentRequestStats?.sent) ||
      !isRecord(paymentRequestStats?.received) ||
      toCount(paymentRequestStats?.sent?.pending) === null ||
      toCount(paymentRequestStats?.sent?.paid) === null ||
      toCount(paymentRequestStats?.sent?.expired) === null ||
      toCount(paymentRequestStats?.received?.pending) === null ||
      toCount(paymentRequestStats?.received?.paid) === null ||
      toCount(paymentRequestStats?.received?.expired) === null
    );
  const paymentSentPending = toCount(paymentRequestStats?.sent?.pending);
  const paymentReceivedPending = toCount(paymentRequestStats?.received?.pending);
  const paymentSentPaid = toCount(paymentRequestStats?.sent?.paid);
  const paymentReceivedPaid = toCount(paymentRequestStats?.received?.paid);
  const paymentSentExpired = toCount(paymentRequestStats?.sent?.expired);
  const paymentReceivedExpired = toCount(paymentRequestStats?.received?.expired);
  const paymentPaidCount =
    paymentSentPaid !== null && paymentReceivedPaid !== null
      ? paymentSentPaid + paymentReceivedPaid
      : null;
  const paymentExpiredCount =
    paymentSentExpired !== null && paymentReceivedExpired !== null
      ? paymentSentExpired + paymentReceivedExpired
      : null;

  const billSplits: BillSplitSummary[] = Array.isArray(billSplitsQuery.data?.billSplits)
    ? billSplitsQuery.data.billSplits
    : [];
  const billSplitContractMissing =
    billSplitsQuery.isSuccess &&
    (
      !Array.isArray(billSplitsQuery.data?.billSplits) ||
      billSplits.some((bill) =>
        typeof bill.status !== 'string' ||
        typeof bill.creatorId !== 'string',
      )
    );
  const activeBillSplits = billSplits.filter((bill) =>
    typeof bill.status === 'string' &&
    typeof bill.creatorId === 'string' &&
    bill.status.toLowerCase() === 'active',
  );

  const recurringPayments: RecurringPaymentSummary[] =
    Array.isArray(recurringPaymentsQuery.data?.recurring)
      ? recurringPaymentsQuery.data.recurring
      : [];
  const recurringContractMissing =
    recurringPaymentsQuery.isSuccess &&
    (
      !Array.isArray(recurringPaymentsQuery.data?.recurring) ||
      recurringPayments.some((payment) => typeof payment.status !== 'string')
    );
  const upcomingRecurringPayments = recurringPayments
    .filter((payment) =>
      typeof payment.status === 'string' &&
      ['active', 'pending'].includes(payment.status.toLowerCase()),
    )
    .sort((a, b) => {
      const aNext = metadataText(a.metadata, 'nextPayment') || a.nextPayment || '';
      const bNext = metadataText(b.metadata, 'nextPayment') || b.nextPayment || '';
      return (aNext ? new Date(aNext).getTime() : Number.MAX_SAFE_INTEGER) -
        (bNext ? new Date(bNext).getTime() : Number.MAX_SAFE_INTEGER);
    });

  const escrows: EscrowSummary[] = Array.isArray(escrowsQuery.data?.escrows)
    ? escrowsQuery.data.escrows
    : [];
  const escrowContractMissing =
    escrowsQuery.isSuccess &&
    !Array.isArray(escrowsQuery.data?.escrows);
  const actionEscrows = escrows.filter((escrow) =>
    typeof escrow.status === 'string' &&
    ['pending', 'active', 'funded', 'disputed'].includes(escrow.status.toLowerCase()),
  );

  const attentionQueryFailures = [
    notificationsQuery.isError,
    yukiAlertsQuery.isError,
    paymentRequestStatsQuery.isError,
    billSplitsQuery.isError,
    escrowsQuery.isError,
    ...(isAuthorizedDaoSelected ? [daoProposalsQuery.isError] : []),
  ];
  const attentionAllFailed = attentionQueryFailures.every(Boolean);
  const attentionContractMissing =
    notificationsContractMissing ||
    alertsContractMissing ||
    paymentRequestStatsContractMissing ||
    billSplitContractMissing ||
    escrowContractMissing ||
    (isAuthorizedDaoSelected && (
      daoProposalsQuery.isSuccess &&
      !Array.isArray(daoProposalsQuery.data?.data) &&
      !Array.isArray(daoProposalsQuery.data)
    ));
  const attentionPartial =
    (attentionQueryFailures.some(Boolean) || attentionContractMissing) &&
    !attentionAllFailed;

  const attentionCandidates: AttentionItem[] = [
    ...unreadNotifs.map((notification: any, index: number) => ({
      id: `notification-${notification.id || index}`,
      title: asText(notification.title, 'Unread notification'),
      description: asText(notification.message, 'Open notifications for details.'),
      source: 'Notification',
      status: 'Unread',
      timestamp:
        typeof notification.createdAt === 'string'
          ? notification.createdAt
          : typeof notification.timestamp === 'string'
            ? notification.timestamp
            : undefined,
      destination: '/notifications',
      dedupeKey: `notification:${notification.id || index}`,
    })),
    ...rawAlerts.map((alert: any, index: number) => ({
      id: `alert-${alert.id || index}`,
      title: asText(alert.title, alert.symbol ? `Alert: ${alert.symbol}` : 'Trading alert'),
      description: asText(alert.message, 'Open activity for alert details.'),
      source: 'Yuki alert',
      status: 'Alert',
      timestamp:
        typeof alert.createdAt === 'string'
          ? alert.createdAt
          : typeof alert.timestamp === 'string'
            ? alert.timestamp
            : undefined,
      destination: '/activity',
      dedupeKey: `alert:${alert.id || index}`,
    })),
    ...(paymentReceivedPending !== null && paymentReceivedPending > 0
      ? [{
          id: 'payment-request-received-pending',
          title: 'Payment request requires action',
          description: `${paymentReceivedPending} received request${paymentReceivedPending === 1 ? '' : 's'} pending payment.`,
          source: 'Payment Requests',
          status: 'Pending',
          destination: '/payment-requests',
          dedupeKey: 'payment-request:received:pending',
        }]
      : []),
    ...activeBillSplits.slice(0, 3).map((bill, index) => {
      const role = bill.creatorId === userId ? 'Creator' : 'Participant';
      return {
        id: `bill-${bill.id || index}`,
        title: asText(bill.title, 'Bill Split requires attention'),
        description: `${role} · active bill split. Open the dedicated workflow for your personal share.`,
        source: 'Bill Split',
        status: asText(bill.status, 'Active'),
        timestamp: bill.createdAt,
        destination: '/wallet/bill-split',
        dedupeKey: `bill:${bill.id || index}`,
      };
    }),
    ...actionEscrows.slice(0, 3).map((escrow, index) => {
      const role =
        escrow.mediatorId === userId
          ? 'Mediator'
          : escrow.payerId === userId
            ? 'Payer'
            : escrow.payeeId === userId
              ? 'Payee'
              : 'Party';
      return {
        id: `escrow-${escrow.id || index}`,
        title: `${role} escrow requires attention`,
        description: `Escrow status: ${asText(escrow.status, 'Unknown')}.`,
        source: 'Escrow',
        status: asText(escrow.status, 'Unknown'),
        timestamp: escrow.updatedAt || escrow.createdAt,
        destination: escrow.id ? `/escrow/${escrow.id}` : '/escrow',
        dedupeKey: `escrow:${escrow.id || index}`,
      };
    }),
    ...rawProposals.slice(0, 3).map((proposal: any, index: number) => ({
      id: `proposal-${proposal.id || index}`,
      title: asText(proposal.title, 'Active proposal'),
      description: `Selected DAO governance item for ${selectedDao?.name || 'the selected DAO'}.`,
      source: 'DAO governance',
      status: 'Active',
      timestamp:
        typeof proposal.createdAt === 'string'
          ? proposal.createdAt
          : typeof proposal.updatedAt === 'string'
            ? proposal.updatedAt
            : undefined,
      destination: `/dao/${selectedDaoId}/proposals`,
      dedupeKey: `proposal:${proposal.id || index}`,
    })),
  ];
  const seenAttentionKeys = new Set<string>();
  const attentionItems = attentionCandidates
    .filter((item) => {
      if (seenAttentionKeys.has(item.dedupeKey)) return false;
      seenAttentionKeys.add(item.dedupeKey);
      return true;
    })
    .sort((a, b) => {
      const aTime = a.timestamp ? new Date(a.timestamp).getTime() : 0;
      const bTime = b.timestamp ? new Date(b.timestamp).getTime() : 0;
      return bTime - aTime;
    });

  const obligationQueryFailures = [
    paymentRequestStatsQuery.isError,
    billSplitsQuery.isError,
    recurringPaymentsQuery.isError,
    escrowsQuery.isError,
  ];
  const obligationAllFailed = obligationQueryFailures.every(Boolean);
  const obligationLoading =
    paymentRequestStatsQuery.isLoading ||
    billSplitsQuery.isLoading ||
    recurringPaymentsQuery.isLoading ||
    escrowsQuery.isLoading;
  const obligationPartial =
    (obligationQueryFailures.some(Boolean) ||
      paymentRequestStatsContractMissing ||
      billSplitContractMissing ||
      recurringContractMissing ||
      escrowContractMissing) &&
    !obligationAllFailed;
  const obligationStale =
    paymentRequestStatsQuery.isStale ||
    billSplitsQuery.isStale ||
    recurringPaymentsQuery.isStale ||
    escrowsQuery.isStale;

  // Derive Service Discovery statuses from verified featureService keys
  const serviceCatalog = [
    { key: 'core.wallet', label: 'Personal Wallet', href: '/wallet' },
    { key: 'core.daos', label: 'Community & DAOs', href: '/daos' },
    { key: 'trading.dex_swap', label: 'Yuki DEX Trading', href: '/trading' },
    { key: 'trading.cex', label: 'Linked Exchange (CEX)', href: '/trading' },
    { key: 'core.vaults', label: 'Vaults & Yield', href: '/vaults' },
  ];

  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        <header className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Mtaa Home</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Personal resources, recent money activity, attention items, and explicit environment entry.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            <ActionLink
              to="/wallet"
              label="Open Wallet"
              primary
              icon={<Wallet className="h-4 w-4" />}
              size="lg"
            />
            <ActionLink
              to="/wallet?fund=deposit"
              label="Deposit"
              accessibleLabel="Deposit — open Wallet funding workflow"
              icon={<ArrowUpRight className="h-4 w-4" />}
              size="lg"
            />
            <ActionLink
              to="/wallet?fund=withdraw"
              label="Withdraw"
              accessibleLabel="Withdraw — open Wallet funding workflow"
              icon={<ArrowUpRight className="h-4 w-4" />}
              size="lg"
            />
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => setTransferModalOpen(true)}
              aria-label="Transfer between subprofiles"
              className="gap-2 whitespace-nowrap"
            >
              <ArrowLeftRight className="h-4 w-4" />
              Transfer
            </Button>
          </div>
        </header>

        <TransferModal
          isOpen={transferModalOpen}
          onClose={() => setTransferModalOpen(false)}
          onSuccess={() => {
            void walletAccountsQuery.refetch();
            void walletTxQuery.refetch();
          }}
        />

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-5">
          {/* 1. Personal Resources */}
          <HomeSectionShell
            title="Personal Resources"
            subtitle="Personal wallet holdings and linked exchange accounts (never summed with DAO treasuries)"
            icon={<Wallet className="h-5 w-5" />}
            updatedAt={resourcesUpdatedAt}
            isStale={resourcesStale}
            isPartial={resourcesPartial}
            emphasis="primary"
            className="md:col-span-2 xl:col-span-8"
            headerAction={
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void walletAccountsQuery.refetch();
                  void yukiPortfolioQuery.refetch();
                }}
                aria-label="Refresh personal resources"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </Button>
            }
          >
            {resourcesLoading ? (
              <SectionSkeleton rows={2} />
            ) : walletUnavailable && yukiUnavailable ? (
              <ErrorState
                title="Personal resources unavailable"
                message="Could not load personal wallet or exchange balances."
                onRetry={() => {
                  void walletAccountsQuery.refetch();
                  void yukiPortfolioQuery.refetch();
                }}
              />
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                <div className="rounded-lg border border-border bg-muted/40 p-4">
                  <div className="min-w-0 space-y-3">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Personal wallet balances (platform ledger)
                    </p>
                    {walletUnavailable ? (
                      <p className="text-sm text-danger">
                        {walletFailed
                          ? 'Unavailable — failed to load'
                          : 'Unavailable — wallet response contract missing'}
                      </p>
                    ) : walletLoading ? (
                      <p className="text-sm text-muted-foreground">Loading wallet...</p>
                    ) : walletAccounts.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No personal wallet accounts yet</p>
                    ) : (
                      <div className="space-y-3">
                        {walletAccounts.map((acct, idx) => {
                          const currency =
                            typeof acct.currency === 'string' && acct.currency.trim()
                              ? acct.currency.trim()
                              : null;
                          const availableAmount = isFiniteMonetaryValue(acct.available)
                            ? acct.available
                            : null;
                          return (
                            <div key={acct.walletId || `${currency ?? 'unknown'}-${idx}`} className="space-y-1.5">
                              <FinancialContext
                                scope="personal-wallet"
                                currency={currency ?? undefined}
                                source="Platform ledger"
                              />
                              <FinancialFreshness
                                asOf={walletLastUpdated}
                                stale={walletAccountsQuery.isStale}
                                unavailable={!walletLastUpdated}
                              />
                              <Money
                                amount={availableAmount}
                                currency={currency ?? undefined}
                                unavailableLabel={
                                  currency
                                    ? `Balance unavailable (${currency})`
                                    : 'Balance unavailable — currency unavailable'
                                }
                                size="lg"
                                decimals={2}
                              />
                              {typeof acct.locked === 'number' && (
                                <p className="text-xs text-muted-foreground">
                                  Locked:{' '}
                                  <Money
                                    amount={acct.locked}
                                    currency={currency ?? undefined}
                                    unavailableLabel="Locked amount unavailable"
                                    size="sm"
                                    decimals={2}
                                  />
                                </p>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  <div className="mt-4">
                    <ActionLink to="/wallet" label="Open Wallet" />
                  </div>
                </div>

                <div className="rounded-lg border border-border bg-muted/40 p-4">
                  <div className="space-y-3">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Linked Exchange Holdings (CEX)
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Exchange-held valuation; availability may differ from wallet cash.
                    </p>
                    {yukiUnavailable ? (
                      <p className="text-sm text-danger">
                        {yukiFailed
                          ? 'Unavailable — exchange feed failed'
                          : 'Unavailable — exchange response contract missing'}
                      </p>
                    ) : yukiLoading ? (
                      <p className="text-sm text-muted-foreground">Loading exchange accounts...</p>
                    ) : yukiAccounts.length === 0 ? (
                      <p className="text-sm text-muted-foreground">No connected exchange accounts</p>
                    ) : (
                      <div className="space-y-1.5">
                        <FinancialContext
                          scope="linked-exchange"
                          currency="USD"
                          source="Yuki portfolio"
                        />
                        <FinancialFreshness
                          asOf={yukiTimestamp}
                          stale={yukiPortfolioQuery.isStale}
                          unavailable={!yukiTimestamp}
                        />
                        <Money
                          amount={yukiTotalUsdAmount}
                          currency="USD"
                          unavailableLabel="Valuation unavailable"
                          size="lg"
                          decimals={2}
                        />
                        {yukiWarnings.length > 0 && (
                          <div className="space-y-1 text-xs text-warning">
                            <p>Partial exchange sync:</p>
                            <ul className="list-disc pl-4">
                              {yukiWarnings.map((warning, index) => (
                                <li key={`${formatYukiWarning(warning)}-${index}`}>
                                  {formatYukiWarning(warning)}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>{yukiAccounts.length} linked account{yukiAccounts.length === 1 ? '' : 's'}</span>
                          <span>
                            {yukiPositionsContractMissing
                              ? 'Open positions unavailable'
                              : `${yukiOpenPositions.length} open position${yukiOpenPositions.length === 1 ? '' : 's'}`}
                          </span>
                        </div>
                        {yukiWarningsContractMissing && (
                          <p className="text-xs text-warning">Exchange warning status unavailable.</p>
                        )}
                        {yukiAccounts.length > 0 && (
                          <div className="space-y-1">
                            {yukiAccounts.slice(0, 3).map((account, index) => {
                              const accountName =
                                typeof account.label === 'string' && account.label.trim()
                                  ? account.label.trim()
                                  : typeof account.exchange === 'string' && account.exchange.trim()
                                    ? account.exchange.trim()
                                    : 'Exchange account';
                              return (
                                <p
                                  key={account.credentialId || `${accountName}-${index}`}
                                  className="text-xs text-muted-foreground break-words"
                                >
                                  {accountName}
                                  {account.isSandbox ? ' · Sandbox' : ''}
                                </p>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="mt-4">
                    <ActionLink to="/trading" label="Open Yuki" />
                  </div>
                </div>
              </div>
            )}
          </HomeSectionShell>

          {/* 2. Attention */}
          <HomeSectionShell
            title="Attention"
            subtitle="Unread notifications, alerts, obligations, and authorized DAO governance"
            icon={<Bell className="h-5 w-5" />}
            isPartial={attentionPartial}
            isStale={attentionStale}
            emphasis="primary"
            className="md:col-span-1 xl:col-span-4"
            headerAction={
              <ActionLink to="/notifications" label="Notifications" />
            }
          >
            {attentionLoading ? (
              <SectionSkeleton rows={2} />
            ) : attentionAllFailed ? (
              <ErrorState
                title="Attention feed unavailable"
                message="Could not load notifications, trading alerts, or governance items."
                onRetry={() => {
                  void notificationsQuery.refetch();
                  void yukiAlertsQuery.refetch();
                  void paymentRequestStatsQuery.refetch();
                  void billSplitsQuery.refetch();
                  void escrowsQuery.refetch();
                  if (isAuthorizedDaoSelected) void daoProposalsQuery.refetch();
                }}
              />
            ) : attentionItems.length === 0 ? (
              attentionContractMissing ? (
                <div role="status" className="rounded-lg border border-warning/30 bg-warning/10 p-4">
                  <p className="text-sm font-semibold text-warning">Attention partially unavailable</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    One or more attention sources returned no usable contract. No missing count was treated as zero.
                  </p>
                </div>
              ) : (
                <EmptyState
                  title="All caught up"
                  description={
                    attentionPartial
                      ? 'One attention source is unavailable; no items from available sources.'
                      : 'No unread notifications, active alerts, or pending governance items.'
                  }
                />
              )
            ) : (
              <div className="space-y-2">
                {attentionContractMissing && (
                  <p role="status" className="text-xs text-warning">
                    One attention source is unavailable; available items are shown.
                  </p>
                )}
                {attentionItems.slice(0, 5).map((item) => (
                  <Link
                    key={item.id}
                    to={item.destination}
                    className="block rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 hover:bg-muted"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-sm font-medium text-foreground">{item.title}</p>
                      <Badge variant="outline" className="text-[10px]">{item.source}</Badge>
                      <StatusBadge status={item.status} />
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">{item.description}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      {item.timestamp
                        ? formatActivityTimestamp(item.timestamp)
                        : 'Timestamp unavailable'}
                    </p>
                  </Link>
                ))}
              </div>
            )}
          </HomeSectionShell>

          {/* 3. Money Activity */}
          <HomeSectionShell
            title="Recent Activity"
            subtitle="Recent personal wallet, payment, and ramp activity"
            icon={<ArrowUpRight className="h-5 w-5" />}
            updatedAt={activityUpdatedAt}
            isPartial={activityPartial}
            isStale={activityStale}
            className="md:col-span-1 xl:col-span-8"
            headerAction={
              <ActionLink to="/activity" label="View all" />
            }
          >
            {activityLoading ? (
              <SectionSkeleton rows={3} />
            ) : activityAllFailed ? (
              <ErrorState
                title="Activity unavailable"
                message="Could not load personal transactions, payments, or ramp history."
                onRetry={() => {
                  void walletTxQuery.refetch();
                  void walletPaymentsQuery.refetch();
                  void walletRampsQuery.refetch();
                }}
              />
            ) : activityItems.length === 0 ? (
              <EmptyState
                title="No personal transactions yet"
                description={
                  activityPartial
                    ? 'Some activity sources failed — showing partial history, not a complete financial history.'
                    : 'Successful wallet deposits, transfers, and swaps will appear here.'
                }
              />
            ) : (
              <div className="space-y-2">
                {activityPartial && (
                  <p className="text-xs text-warning">
                    Some activity sources failed — showing partial history, not a complete financial history.
                  </p>
                )}
                <ul className="space-y-2">
                  {activityItems.slice(0, 5).map((tx) => (
                    <li
                      key={tx.id}
                      className="rounded-lg border border-border bg-muted/40 px-3.5 py-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-foreground truncate">{tx.label}</p>
                          <Badge variant="outline" className="text-[10px]">{tx.source}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {formatActivityTimestamp(tx.createdAt)}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                        <Money
                          amount={tx.amount}
                          currency={tx.currency || undefined}
                          unavailableLabel="Amount unavailable"
                          size="sm"
                          decimals={2}
                        />
                        <StatusBadge status={tx.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </HomeSectionShell>

          {/* 4. Obligations */}
          <HomeSectionShell
            title="Obligations"
            subtitle="Personal and shared-finance items that need exact role-aware status"
            icon={<FileText className="h-5 w-5" />}
            isPartial={obligationPartial}
            isStale={obligationStale}
            emphasis="compact"
            className="md:col-span-1 xl:col-span-4"
          >
            {obligationLoading ? (
              <SectionSkeleton rows={3} />
            ) : obligationAllFailed ? (
              <ErrorState
                title="Obligations unavailable"
                message="Could not load payment requests, Bill Split, recurring payments, or escrow."
                onRetry={() => {
                  void paymentRequestStatsQuery.refetch();
                  void billSplitsQuery.refetch();
                  void recurringPaymentsQuery.refetch();
                  void escrowsQuery.refetch();
                }}
              />
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-border bg-muted/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-foreground">Payment Requests</p>
                    <ActionLink to="/payment-requests" label="Open" />
                  </div>
                  {paymentRequestStatsQuery.isError ? (
                    <p className="text-xs text-danger mt-2">Request summary unavailable.</p>
                  ) : paymentRequestStatsContractMissing ? (
                    <p className="text-xs text-warning mt-2">Sent/received status unavailable.</p>
                  ) : (
                    <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                      <p>
                        {paymentReceivedPending ?? 'Pending count unavailable'} received request
                        {paymentReceivedPending === 1 ? '' : 's'} pending
                      </p>
                      <p>
                        {paymentSentPending ?? 'Pending count unavailable'} sent request
                        {paymentSentPending === 1 ? '' : 's'} pending
                      </p>
                      <p>
                        {paymentPaidCount === null
                          ? 'Paid-status count unavailable'
                          : `${paymentPaidCount} paid request status${paymentPaidCount === 1 ? '' : 'es'}`}
                      </p>
                      <p>
                        {paymentExpiredCount === null
                          ? 'Expired count unavailable'
                          : `${paymentExpiredCount} expired request${paymentExpiredCount === 1 ? '' : 's'}`}
                      </p>
                      <p className="text-warning">Cancelled count unavailable from this summary.</p>
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-muted/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-foreground">Bill Split</p>
                    <ActionLink to="/wallet/bill-split" label="Open" />
                  </div>
                  {billSplitsQuery.isError ? (
                    <p className="text-xs text-danger mt-2">Bill Split summary unavailable.</p>
                  ) : billSplitContractMissing ? (
                    <p className="text-xs text-warning mt-2">Bill Split status unavailable.</p>
                  ) : activeBillSplits.length === 0 ? (
                    <p className="text-xs text-muted-foreground mt-2">No active Bill Splits.</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {activeBillSplits.slice(0, 3).map((bill, index) => (
                        <div key={bill.id || index} className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-xs font-medium text-foreground truncate">
                              {asText(bill.title, 'Bill Split')}
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {bill.creatorId === userId ? 'Creator' : 'Participant'} · personal share unavailable
                            </p>
                          </div>
                          <StatusBadge status={bill.status} />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-muted/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-foreground">Recurring</p>
                    <ActionLink to="/wallet/recurring-payments" label="Open" />
                  </div>
                  {recurringPaymentsQuery.isError ? (
                    <p className="text-xs text-danger mt-2">Schedule summary unavailable.</p>
                  ) : recurringContractMissing ? (
                    <p className="text-xs text-warning mt-2">Schedule status unavailable.</p>
                  ) : upcomingRecurringPayments.length === 0 ? (
                    <p className="text-xs text-muted-foreground mt-2">No upcoming scheduled payments.</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {upcomingRecurringPayments.slice(0, 3).map((payment, index) => {
                        const nextPayment =
                          metadataText(payment.metadata, 'nextPayment') || payment.nextPayment;
                        const amount = isFiniteMonetaryValue(payment.amount)
                          ? payment.amount
                          : null;
                        return (
                          <div key={payment.id || index} className="space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <Money
                                amount={amount}
                                currency={payment.currency || undefined}
                                unavailableLabel="Amount unavailable"
                                size="sm"
                                decimals={2}
                              />
                              <StatusBadge status={payment.status} />
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              Scheduled · {nextPayment
                                ? formatActivityTimestamp(nextPayment)
                                : 'Next payment date unavailable'}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-border bg-muted/40 p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-foreground">Escrow</p>
                    <ActionLink to="/escrow" label="Open" />
                  </div>
                  {escrowsQuery.isError ? (
                    <p className="text-xs text-danger mt-2">Escrow summary unavailable.</p>
                  ) : escrowContractMissing ? (
                    <p className="text-xs text-warning mt-2">Escrow status unavailable.</p>
                  ) : escrows.length === 0 ? (
                    <p className="text-xs text-muted-foreground mt-2">No escrows.</p>
                  ) : (
                    <div className="mt-2 space-y-2">
                      {escrows.slice(0, 3).map((escrow, index) => {
                        const role =
                          escrow.mediatorId === userId
                            ? 'Mediator'
                            : escrow.payerId === userId
                              ? 'Payer'
                              : escrow.payeeId === userId
                                ? 'Payee'
                                : 'Party';
                        return (
                          <div key={escrow.id || index} className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-medium text-foreground">{role}</p>
                              <p className="text-[11px] text-muted-foreground">
                                Escrow-controlled funds · not personal available cash
                              </p>
                            </div>
                            <StatusBadge status={escrow.status} />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </HomeSectionShell>

          {/* 5. Community Involvement */}
          <HomeSectionShell
            title="Community Involvement"
            subtitle="Your verified DAO memberships (community treasuries remain separate from personal funds)"
            icon={<Building2 className="h-5 w-5" />}
            isStale={membershipState.status === 'stale'}
            emphasis="compact"
            className="md:col-span-1 xl:col-span-7"
            headerAction={
              <div className="flex items-center gap-1.5">
                <ActionLink to={buildEnvironmentUrl('okedi')} label="Okedi" />
                <ActionLink to="/daos" label="Browse DAOs" />
              </div>
            }
          >
            {membershipState.status === 'loading' ? (
              <SectionSkeleton rows={2} />
            ) : membershipState.status === 'error' ? (
              <ErrorState
                title="Memberships unavailable"
                message={membershipState.error}
                onRetry={() => void refreshDaos()}
              />
            ) : membershipState.status === 'stale' ? (
              <div className="space-y-2.5">
                <p className="text-xs text-warning">
                  {membershipState.error
                    ? `Membership refresh failed: ${membershipState.error}`
                    : 'Refreshing memberships…'}
                </p>
                {membershipState.daos.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Previous membership data is not available while the refresh is unresolved.
                  </p>
                ) : (
                  membershipState.daos.slice(0, 4).map((dao) => (
                    <div
                      key={dao.id}
                      className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-medium text-foreground truncate">{dao.name}</p>
                          <Badge variant="outline" className="text-[11px]">{dao.role}</Badge>
                          {selectedDaoId === dao.id && (
                            <Badge className="bg-info/15 text-info border-info/30 text-[11px]">
                              Selected
                            </Badge>
                          )}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {typeof dao.memberCount === 'number'
                            ? `${dao.memberCount} member${dao.memberCount === 1 ? '' : 's'}`
                            : 'Members unknown'}{' '}
                          · Community scope
                        </p>
                      </div>
                      <ActionLink to={`/dao/${dao.id}`} label="Open" />
                    </div>
                  ))
                )}
              </div>
            ) : membershipState.daos.length === 0 ? (
              <EmptyState
                title="No community memberships yet"
                description="Discover existing chamas and DAOs or create your own community."
                actionLabel="Discover DAOs"
                onAction={() => {
                  window.location.assign('/daos');
                }}
              />
            ) : (
              <div className="space-y-2.5">
                {membershipState.daos.slice(0, 4).map((dao) => (
                  <div
                    key={dao.id}
                    className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-medium text-foreground truncate">{dao.name}</p>
                        <Badge variant="outline" className="text-[11px]">{dao.role}</Badge>
                        {selectedDaoId === dao.id && (
                          <Badge className="bg-info/15 text-info border-info/30 text-[11px]">
                            Selected
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {typeof dao.memberCount === 'number'
                          ? `${dao.memberCount} member${dao.memberCount === 1 ? '' : 's'}`
                          : 'Members unknown'}{' '}
                        · Community scope
                      </p>
                    </div>
                    <ActionLink to={`/dao/${dao.id}`} label="Open" />
                  </div>
                ))}
              </div>
            )}
          </HomeSectionShell>

          {/* 6. Service Discovery */}
          <HomeSectionShell
            title="Service Discovery"
            subtitle="Live feature availability from platform configuration"
            icon={<ShieldCheck className="h-5 w-5" />}
            emphasis="compact"
            className="order-7 md:col-span-2 xl:col-span-12"
            headerAction={
              featuresError ? (
                <Button variant="ghost" size="sm" onClick={() => void refreshFeatures()}>
                  Retry
                </Button>
              ) : null
            }
          >
            {featuresLoading ? (
              <SectionSkeleton rows={2} />
            ) : featuresError ? (
              <ErrorState
                title="Service status unknown"
                message={featuresError}
                onRetry={() => void refreshFeatures()}
              />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {serviceCatalog.map((svc) => {
                  const hasEntry = Object.prototype.hasOwnProperty.call(features, svc.key);
                  const enabled = hasEntry ? isFeatureEnabled(svc.key) : false;
                  const dependencies = features[svc.key]?.dependencies ?? [];
                  const gated =
                    enabled &&
                    dependencies.some((dependency) => !isFeatureEnabled(dependency));
                  const providerReadinessUnknown =
                    enabled &&
                    ((svc.key === 'trading.cex' && !yukiPortfolioQuery.isSuccess) ||
                      (svc.key === 'core.wallet' && !walletAccountsQuery.isSuccess));
                  const needsSetup =
                    svc.key === 'trading.cex' &&
                    hasEntry &&
                    enabled &&
                    yukiPortfolioQuery.isSuccess &&
                    yukiAccounts.length === 0;
                  const statusLabel = !hasEntry
                    ? 'Unknown'
                    : !enabled
                      ? 'Unavailable'
                      : gated
                        ? 'Gated'
                        : providerReadinessUnknown
                          ? 'Unknown'
                      : needsSetup
                        ? 'Setup required'
                        : 'Available';
                  const statusClass = !hasEntry
                    ? 'bg-warning/15 text-warning border-warning/30 text-[11px]'
                    : !enabled
                      ? 'bg-muted text-muted-foreground border-border text-[11px]'
                      : gated
                        ? 'bg-warning/15 text-warning border-warning/30 text-[11px]'
                        : providerReadinessUnknown
                          ? 'bg-warning/15 text-warning border-warning/30 text-[11px]'
                      : needsSetup
                        ? 'bg-info/15 text-info border-info/30 text-[11px]'
                        : 'bg-success/15 text-success border-success/30 text-[11px]';
                  const isDiscoverable = statusLabel === 'Available' || statusLabel === 'Setup required';
                  const content = (
                    <>
                      <span className="text-sm text-foreground font-medium">{svc.label}</span>
                      <Badge className={statusClass}>{statusLabel}</Badge>
                    </>
                  );

                  return isDiscoverable ? (
                    <Link
                      key={svc.key}
                      to={svc.href}
                      className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 flex items-center justify-between hover:bg-muted"
                    >
                      {content}
                    </Link>
                  ) : (
                    <div
                      key={svc.key}
                      className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 flex items-center justify-between"
                    >
                      {content}
                    </div>
                  );
                })}
              </div>
            )}
          </HomeSectionShell>

          {/* 7. Environment Entry */}
          <HomeSectionShell
            title="Environment Entry"
            subtitle="Switch explicitly with server confirmation or open an environment directly"
            icon={<Compass className="h-5 w-5" />}
            emphasis="compact"
            className="order-6 md:col-span-1 xl:col-span-5"
          >
            {switchError && (
              <div className="p-2.5 rounded-lg border border-danger/30 bg-danger/10 text-danger text-xs">
                {switchError}
              </div>
            )}
            <div className="space-y-2.5">
              {(
                [
                  { id: 'okedi', title: 'Okedi — Community & Governance', desc: 'Chamas, proposals, and DAO treasury.' },
                  { id: 'yuki', title: 'Yuki — Trading & DeFi', desc: 'Markets, DEX swaps, and strategies.' },
                  { id: 'amara', title: 'Amara — Investing & Risk', desc: 'Portfolio intelligence, vaults, and forecasts.' },
                ] as const
              ).map((env) => (
                <div
                  key={env.id}
                  className="rounded-lg border border-border bg-muted/40 p-3.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <p className="text-sm font-semibold text-foreground">{env.title}</p>
                    <p className="text-xs text-muted-foreground">{env.desc}</p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      disabled={isSwitching}
                      onClick={() => void handleEnvSwitch(env.id)}
                    >
                      Switch to {env.id.charAt(0).toUpperCase() + env.id.slice(1)}
                    </Button>
                    <ActionLink to={buildEnvironmentUrl(env.id)} label="Open Direct" />
                  </div>
                </div>
              ))}
            </div>
          </HomeSectionShell>
        </div>
      </div>
    </div>
  );
}

export default MtaaHome;
