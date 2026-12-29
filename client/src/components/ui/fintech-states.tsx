import React from 'react';
import { AlertCircle, CheckCircle2, Clock, Inbox, Lock, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type FintechStatus =
  | 'pending'
  | 'confirmed'
  | 'pooled'
  | 'disbursed'
  | 'completed'
  | 'settled'
  | 'failed';

const STATUS_STYLE: Record<FintechStatus, { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'bg-warning/15 text-warning border-warning/30' },
  confirmed: { label: 'Confirmed', cls: 'bg-info/15 text-info border-info/30' },
  pooled: { label: 'Pooled', cls: 'bg-info/15 text-info border-info/30' },
  disbursed: { label: 'Disbursed', cls: 'bg-success/15 text-success border-success/30' },
  completed: { label: 'Settled', cls: 'bg-success/15 text-success border-success/30' },
  settled: { label: 'Settled', cls: 'bg-success/15 text-success border-success/30' },
  failed: { label: 'Failed', cls: 'bg-danger/15 text-danger border-danger/30' },
};

export function StatusBadge({
  status,
  className,
}: {
  status: string | null | undefined;
  className?: string;
}) {
  const rawStatus = typeof status === 'string' ? status.trim() : '';
  const normalized = rawStatus.toLowerCase();
  const cfg =
    normalized && Object.prototype.hasOwnProperty.call(STATUS_STYLE, normalized)
      ? STATUS_STYLE[normalized as FintechStatus]
      : rawStatus
        ? { label: rawStatus, cls: 'bg-muted text-muted-foreground border-border' }
        : { label: 'Unknown', cls: 'bg-muted text-muted-foreground border-border' };

  return (
    <span
      role="status"
      aria-label={`Status: ${cfg.label}`}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
        cfg.cls,
        className
      )}
    >
      {normalized === 'failed' ? (
        <XCircle className="h-3 w-3" />
      ) : normalized === 'pending' ? (
        <Clock className="h-3 w-3" />
      ) : normalized === 'confirmed' ||
        normalized === 'pooled' ||
        normalized === 'disbursed' ||
        normalized === 'completed' ||
        normalized === 'settled' ? (
        <CheckCircle2 className="h-3 w-3" />
      ) : (
        <Clock className="h-3 w-3" />
      )}
      {cfg.label}
    </span>
  );
}

const TIMELINE_STEPS = [
  { key: 'initiated', label: 'Initiated' },
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'pooled', label: 'Pooled' },
  { key: 'disbursed', label: 'Settled' },
] as const;

export function TransferTimeline({ currentStep }: { currentStep: 0 | 1 | 2 | 3 }) {
  return (
    <div className="w-full py-2">
      <div className="flex items-center justify-between gap-2">
        {TIMELINE_STEPS.map((step, idx) => {
          const done = idx <= currentStep;
          return (
            <React.Fragment key={step.key}>
              <div className="flex flex-col items-center text-center min-w-[56px]">
                <div
                  className={cn(
                    'h-6 w-6 rounded-full flex items-center justify-center text-xs font-semibold border',
                    done
                      ? 'bg-success/15 border-success text-success'
                      : 'bg-muted border-border text-muted-foreground'
                  )}
                >
                  {done ? '✓' : idx + 1}
                </div>
                <span className={cn('mt-1 text-[11px]', done ? 'text-foreground font-medium' : 'text-muted-foreground')}>
                  {step.label}
                </span>
              </div>
              {idx < TIMELINE_STEPS.length - 1 && (
                <div className={cn('h-0.5 flex-1 rounded', idx < currentStep ? 'bg-success/60' : 'bg-muted')} />
              )}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
}

export function EmptyState({
  title,
  description,
  actionLabel,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div role="status" className="rounded-xl border border-border bg-card p-8 text-center">
      <Inbox className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden="true" />
      <h3 className="text-base font-semibold text-foreground mb-1">{title}</h3>
      <p className="text-sm text-muted-foreground max-w-sm mx-auto mb-4">{description}</p>
      {actionLabel && onAction && (
        <Button onClick={onAction} size="sm" variant="primary">
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

export function ErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 p-5 flex items-start gap-3">
      <AlertCircle className="h-5 w-5 text-danger shrink-0 mt-0.5" aria-hidden="true" />
      <div className="flex-1">
        <h4 className="text-sm font-semibold text-danger">{title}</h4>
        <p className="text-xs text-muted-foreground mt-1">{message}</p>
      </div>
      {onRetry && (
        <Button
          onClick={onRetry}
          variant="outline"
          size="sm"
          className="border-danger/40 text-danger hover:bg-danger/10"
        >
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Retry
        </Button>
      )}
    </div>
  );
}

export function LoadingState({
  label = 'Loading',
}: {
  label?: string;
}) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-muted border-t-primary" aria-hidden="true" />
      {label}
    </div>
  );
}

export function PartialState({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div role="status" className="rounded-lg border border-warning/30 bg-warning/10 p-4 text-sm text-warning">
      <p className="font-semibold">{title}</p>
      <p className="mt-1 text-xs text-muted-foreground">{message}</p>
      {onRetry && (
        <Button onClick={onRetry} size="sm" variant="outline" className="mt-3 border-warning/40 text-warning">
          Retry
        </Button>
      )}
    </div>
  );
}

export function StaleState({
  title = 'Stale data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div role="status" className="rounded-lg border border-warning/30 bg-warning/10 p-4">
      <div className="flex items-start gap-2">
        <Clock className="h-4 w-4 text-warning mt-0.5" aria-hidden="true" />
        <div className="flex-1">
          <p className="text-sm font-semibold text-warning">{title}</p>
          <p className="mt-1 text-xs text-muted-foreground">{message}</p>
        </div>
        {onRetry && (
          <Button onClick={onRetry} size="sm" variant="outline" className="border-warning/40 text-warning">
            Retry
          </Button>
        )}
      </div>
    </div>
  );
}

export function GatedState({
  title = 'Feature gated',
  message,
  onAction,
  actionLabel = 'Back to Dashboard',
}: {
  title?: string;
  message: string;
  onAction?: () => void;
  actionLabel?: string;
}) {
  return (
    <div role="region" aria-label={title} className="rounded-xl border border-border bg-card p-5">
      <Lock className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
      <h3 className="mt-2 text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-xs text-muted-foreground">{message}</p>
      {onAction && (
        <Button onClick={onAction} size="sm" variant="outline" className="mt-3">
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

export function UnauthorizedState({
  title = 'Access unavailable',
  message,
}: {
  title?: string;
  message: string;
}) {
  return (
    <div role="alert" className="rounded-xl border border-danger/30 bg-danger/10 p-5">
      <ShieldAlert className="h-5 w-5 text-danger" aria-hidden="true" />
      <h3 className="mt-2 text-sm font-semibold text-danger">{title}</h3>
      <p className="mt-1 text-xs text-muted-foreground">{message}</p>
    </div>
  );
}

export function SuccessState({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <div role="status" className="rounded-lg border border-success/30 bg-success/10 p-4">
      <CheckCircle2 className="h-5 w-5 text-success" aria-hidden="true" />
      <p className="mt-2 text-sm font-semibold text-success">{title}</p>
      <p className="mt-1 text-xs text-muted-foreground">{message}</p>
    </div>
  );
}
