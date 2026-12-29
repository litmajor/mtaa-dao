import React from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Money } from '@/components/ui/money';

export interface ConfirmSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  amount: string | number | null | undefined;
  currency?: string;
  recipientLabel?: string;
  recipientValue?: string;
  feeText?: string;
  confirmLabel?: string;
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmSheet({
  open,
  onOpenChange,
  title,
  description,
  amount,
  currency,
  recipientLabel = 'Recipient',
  recipientValue,
  feeText,
  confirmLabel = 'Confirm & Send',
  loading = false,
  onConfirm,
}: ConfirmSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-slate-900 border-slate-800 text-white sm:max-w-md">
        <DialogHeader>
          <div className="mx-auto sm:mx-0 mb-2 h-10 w-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center">
            <ShieldAlert className="h-5 w-5 text-amber-400" />
          </div>
          <DialogTitle className="text-white">{title}</DialogTitle>
          <DialogDescription className="text-slate-300">{description}</DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-4 space-y-2.5 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">Amount</span>
            <Money amount={amount} currency={currency} size="lg" className="text-white" />
          </div>
          {recipientValue && (
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-400">{recipientLabel}</span>
              <span className="font-mono text-xs text-slate-200 truncate max-w-[220px]">{recipientValue}</span>
            </div>
          )}
          {feeText && (
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Estimated Fee</span>
              <span className="text-slate-300">{feeText}</span>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={loading}
            className="border-slate-700 text-slate-200 hover:bg-slate-800"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void onConfirm()}
            disabled={loading}
            className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
          >
            {loading ? 'Processing…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
