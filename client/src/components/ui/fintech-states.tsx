import React from 'react';
import { AlertCircle, CheckCircle2, Clock, Inbox, RefreshCw, XCircle } from 'lucide-react';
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
  pending: { label: 'Pending', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  confirmed: { label: 'Confirmed', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
  pooled: { label: 'Pooled', cls: 'bg-indigo-500/15 text-indigo-300 border-indigo-500/30' },
  disbursed: { label: 'Disbursed', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  completed: { label: 'Settled', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  settled: { label: 'Settled', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  failed: { label: 'Failed', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
};

export function StatusBadge({ status, className }: { status: string; className?: string }) {
  const normalized = (status?.toLowerCase() || 'pending') as FintechStatus;
  const cfg = STATUS_STYLE[normalized] ?? {
    label: status || 'Pending',
    cls: 'bg-slate-700/40 text-slate-300 border-slate-600/40',
  };

  return (
    <span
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
      ) : (
        <CheckCircle2 className="h-3 w-3" />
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
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-300'
                      : 'bg-slate-800 border-slate-700 text-slate-500'
                  )}
                >
                  {done ? '✓' : idx + 1}
                </div>
                <span className={cn('mt-1 text-[11px]', done ? 'text-slate-200 font-medium' : 'text-slate-500')}>
                  {step.label}
                </span>
              </div>
              {idx < TIMELINE_STEPS.length - 1 && (
                <div className={cn('h-0.5 flex-1 rounded', idx < currentStep ? 'bg-emerald-500/60' : 'bg-slate-800')} />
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
    <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center">
      <Inbox className="mx-auto mb-3 h-10 w-10 text-slate-500" />
      <h3 className="text-base font-semibold text-white mb-1">{title}</h3>
      <p className="text-sm text-slate-400 max-w-sm mx-auto mb-4">{description}</p>
      {actionLabel && onAction && (
        <Button onClick={onAction} size="sm" className="bg-orange-500 hover:bg-orange-600 text-white">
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
    <div role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 flex items-start gap-3">
      <AlertCircle className="h-5 w-5 text-rose-400 shrink-0 mt-0.5" />
      <div className="flex-1">
        <h4 className="text-sm font-semibold text-rose-200">{title}</h4>
        <p className="text-xs text-rose-300/90 mt-1">{message}</p>
      </div>
      {onRetry && (
        <Button
          onClick={onRetry}
          variant="outline"
          size="sm"
          className="border-rose-500/40 text-rose-200 hover:bg-rose-500/20"
        >
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" />
          Retry
        </Button>
      )}
    </div>
  );
}
