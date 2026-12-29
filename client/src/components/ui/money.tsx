import React from 'react';
import { cn } from '@/lib/utils';

export interface MoneyProps {
  amount: number | string | null | undefined;
  currency?: string;
  signed?: boolean;
  direction?: 'in' | 'out' | 'neutral';
  size?: 'hero' | 'xl' | 'lg' | 'md' | 'sm';
  decimals?: number;
  hidden?: boolean;
  unavailableLabel?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<MoneyProps['size']>, string> = {
  hero: 'text-4xl sm:text-5xl font-bold tracking-tight',
  xl: 'text-2xl sm:text-3xl font-bold tracking-tight',
  lg: 'text-xl font-semibold',
  md: 'text-base font-medium',
  sm: 'text-sm font-medium',
};

export function Money({
  amount,
  currency,
  signed = false,
  direction = 'neutral',
  size = 'md',
  decimals,
  hidden = false,
  unavailableLabel = 'Unavailable',
  className,
}: MoneyProps) {
  if (hidden) {
    return (
      <span
        className={cn('tabular-nums select-none text-muted-foreground', SIZE_CLASSES[size], className)}
        aria-label="Hidden financial value"
      >
        ••••••{currency ? ` ${currency}` : ''}
      </span>
    );
  }

  if (amount === null || amount === undefined) {
    return (
      <span className={cn('tabular-nums text-muted-foreground', SIZE_CLASSES[size], className)}>
        {unavailableLabel}
      </span>
    );
  }

  const num =
    typeof amount === 'string'
      ? (amount.trim() === '' ? Number.NaN : Number(amount))
      : amount;
  if (typeof num !== 'number' || !Number.isFinite(num)) {
    return (
      <span className={cn('tabular-nums text-muted-foreground', SIZE_CLASSES[size], className)}>
        {unavailableLabel}
      </span>
    );
  }

  if (!currency) {
    return (
      <span className={cn('tabular-nums text-muted-foreground', SIZE_CLASSES[size], className)}>
        {unavailableLabel}
      </span>
    );
  }

  const safeNum = num;
  const resolvedDecimals = decimals ?? (currency === 'KES' || currency === 'USD' ? 2 : 4);

  const formattedNumber = new Intl.NumberFormat('en-KE', {
    minimumFractionDigits: resolvedDecimals,
    maximumFractionDigits: resolvedDecimals,
  }).format(Math.abs(safeNum));

  const prefix =
    direction === 'in'
      ? '+'
      : direction === 'out'
        ? '-'
        : signed
          ? safeNum > 0
            ? '+'
            : safeNum < 0
              ? '-'
              : ''
          : safeNum < 0
            ? '-'
            : '';

  const colorClass =
    direction === 'in' || (signed && safeNum > 0)
      ? 'text-emerald-400'
      : direction === 'out' || (signed && safeNum < 0)
      ? 'text-rose-400'
      : '';

  const display =
    currency === 'KES'
      ? `${prefix}KES ${formattedNumber}`
      : currency === 'USD'
      ? `${prefix}$${formattedNumber}`
      : `${prefix}${formattedNumber} ${currency}`;

  return <span className={cn('tabular-nums font-mono', SIZE_CLASSES[size], colorClass, className)}>{display}</span>;
}
