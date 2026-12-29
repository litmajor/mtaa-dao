import React from 'react';
import { Badge } from '@/components/ui/badge';

export type FinancialScope =
  | 'personal-wallet'
  | 'linked-exchange'
  | 'dao-treasury'
  | 'escrow'
  | 'forecast';

const SCOPE_LABELS: Record<FinancialScope, string> = {
  'personal-wallet': 'Personal wallet',
  'linked-exchange': 'Linked exchange',
  'dao-treasury': 'DAO treasury',
  escrow: 'Escrow',
  forecast: 'Projected / estimated',
};

export interface FinancialContextProps {
  scope: FinancialScope;
  currency?: string;
  custody?: string;
  source?: string;
  asOf?: string | Date;
  stale?: boolean;
  projected?: boolean;
  className?: string;
}

function formatAsOf(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time unavailable' : date.toLocaleString();
}

export function FinancialContext({
  scope,
  currency,
  custody,
  source,
  asOf,
  stale = false,
  projected = false,
  className,
}: FinancialContextProps) {
  const isProjected = projected || scope === 'forecast';
  const metadata = [
    SCOPE_LABELS[scope],
    currency ? `Currency: ${currency}` : null,
    custody ? `Custody: ${custody}` : null,
    source ? `Source: ${source}` : null,
  ].filter(Boolean);

  return (
    <div className={className ?? 'space-y-1'}>
      <div className="flex flex-wrap items-center gap-1.5">
        {metadata.map((item) => (
          <Badge key={item} variant="outline" className="text-[11px]">
            {item}
          </Badge>
        ))}
        {isProjected && (
          <Badge className="bg-info/15 text-info border-info/30 text-[11px]">
            Estimated / projected
          </Badge>
        )}
        {stale && (
          <Badge className="bg-warning/15 text-warning border-warning/30 text-[11px]">
            Stale
          </Badge>
        )}
      </div>
      {asOf && (
        <p className="text-[11px] text-muted-foreground">
          As of {formatAsOf(asOf)}
        </p>
      )}
      {stale && !asOf && (
        <p role="status" className="text-[11px] text-warning">
          Timestamp unavailable
        </p>
      )}
    </div>
  );
}

export function FinancialFreshness({
  asOf,
  stale = false,
  unavailable = false,
}: {
  asOf?: string | Date;
  stale?: boolean;
  unavailable?: boolean;
}) {
  if (unavailable) {
    return (
      <p role="status" className="text-[11px] text-muted-foreground">
        Freshness unavailable
      </p>
    );
  }

  if (stale) {
    return (
      <p role="status" className="text-[11px] text-warning">
        Stale{asOf ? ` · last updated ${formatAsOf(asOf)}` : ''}
      </p>
    );
  }

  if (asOf) {
    return (
      <p role="status" className="text-[11px] text-muted-foreground">
        As of {formatAsOf(asOf)}
      </p>
    );
  }

  return null;
}
