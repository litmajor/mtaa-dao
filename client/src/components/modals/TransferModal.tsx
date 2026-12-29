/**
 * Transfer Modal
 * Allows users to transfer funds between their own accounts (profiles/subprofiles)
 */

import React, { useState, useEffect } from 'react';
import { AlertCircle, Check, ArrowLeftRight } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { authClient } from '@/utils/authClient';

interface Account {
  id: string;
  type?: string;
  accountType?: string;
  name?: string;
  accountName?: string;
  balance?: string;
  currency?: string;
  address?: string;
}

interface TransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  accounts?: Account[];
  userAddress?: string;
  onSuccess?: () => void;
}

export default function TransferModal({
  isOpen,
  onClose,
  accounts: propAccounts = [],
  onSuccess,
}: TransferModalProps) {
  const [loadedAccounts, setLoadedAccounts] = useState<Account[]>([]);
  const [loadingAccounts, setLoadingAccounts] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(false);
  const [fromAccountId, setFromAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('manual');
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);

  const accounts = propAccounts.length > 0 ? propAccounts : loadedAccounts;

  useEffect(() => {
    if (!isOpen || propAccounts.length > 0) return;
    let active = true;
    setLoadingAccounts(true);
    authClient
      .get<{ data?: Account[] } | Account[]>('/api/accounts')
      .then((res) => {
        if (!active) return;
        const list = Array.isArray(res) ? res : (res?.data || []);
        setLoadedAccounts(list);
      })
      .catch(() => {
        if (active) setLoadedAccounts([]);
      })
      .finally(() => {
        if (active) setLoadingAccounts(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen, propAccounts.length]);

  const handleBootstrapSubprofiles = async () => {
    setBootstrapping(true);
    setError('');
    try {
      const res = await authClient.post<{ data?: Account[] }>('/api/accounts/bootstrap-subprofiles', {});
      setLoadedAccounts(res?.data || []);
    } catch (err: any) {
      setError(err?.message || 'Unable to activate subprofile accounts.');
    } finally {
      setBootstrapping(false);
    }
  };

  const handleTransfer = async () => {
    if (!fromAccountId || !toAccountId || !amount) {
      setError('Please fill in all required fields.');
      return;
    }

    const numericAmount = parseFloat(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError('Amount must be greater than 0.');
      return;
    }

    if (fromAccountId === toAccountId) {
      setError('Cannot transfer to the same account.');
      return;
    }

    setLoading(true);
    setError('');

    try {
      await authClient.post('/api/transfers', {
        fromAccountId,
        toAccountId,
        amount,
        reason,
        ...(pin.trim() ? { pin: pin.trim() } : {}),
      });

      setSuccess(true);
      onSuccess?.();

      setTimeout(() => {
        setFromAccountId('');
        setToAccountId('');
        setAmount('');
        setReason('manual');
        setPin('');
        setSuccess(false);
        onClose();
      }, 1500);
    } catch (err: any) {
      setError(err?.message || 'Failed to transfer funds.');
    } finally {
      setLoading(false);
    }
  };

  const formatAccountLabel = (acc: Account) => {
    const label = acc.name || acc.accountName || acc.type || acc.accountType || 'Account';
    const curr = acc.currency ? ` ${acc.currency}` : '';
    const bal = acc.balance !== undefined ? ` (${acc.balance}${curr})` : '';
    return `${label}${bal}`;
  };

  const selectedFromAccount = accounts.find((a) => a.id === fromAccountId);
  const selectedToAccount = accounts.find((a) => a.id === toAccountId);
  const maxAmount = selectedFromAccount?.balance ? parseFloat(selectedFromAccount.balance) : Infinity;
  const isAmountValid =
    Boolean(amount) &&
    parseFloat(amount) > 0 &&
    (maxAmount === Infinity || parseFloat(amount) <= maxAmount);
  const needsPin = Number(amount) > 5000;

  const availableToAccounts = accounts.filter(
    (a) =>
      a.id !== fromAccountId &&
      (!selectedFromAccount?.currency || !a.currency || a.currency === selectedFromAccount.currency),
  );

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ArrowLeftRight className="h-5 w-5 text-primary" aria-hidden="true" />
            Transfer Between Subprofiles
          </DialogTitle>
          <DialogDescription>
            Move funds internally between your Okedi, Yuki, Amara, or savings accounts.
          </DialogDescription>
        </DialogHeader>

        {success ? (
          <div className="text-center py-6 space-y-2">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/15">
              <Check className="h-6 w-6 text-emerald-500" aria-hidden="true" />
            </div>
            <h3 className="font-semibold text-foreground">Transfer Successful</h3>
            <p className="text-sm text-muted-foreground">
              {amount} {selectedFromAccount?.currency || ''} transferred from{' '}
              {selectedFromAccount?.name || selectedFromAccount?.accountName || 'source'} to{' '}
              {selectedToAccount?.name || selectedToAccount?.accountName || 'destination'}.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {loadingAccounts ? (
              <p className="text-sm text-muted-foreground">Loading your accounts...</p>
            ) : accounts.length < 2 ? (
              <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2.5 text-sm text-muted-foreground">
                <p>
                  Subprofile transfers move funds between your <strong className="text-foreground">Okedi</strong>,{' '}
                  <strong className="text-foreground">Yuki</strong>, and <strong className="text-foreground">Amara</strong> accounts.
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleBootstrapSubprofiles}
                  disabled={bootstrapping}
                  className="w-full min-h-10"
                >
                  {bootstrapping ? 'Activating subprofiles...' : 'Activate Okedi, Yuki & Amara Subprofiles'}
                </Button>
              </div>
            ) : null}

            <div>
              <label htmlFor="transfer-from-account" className="block text-sm font-medium text-foreground mb-1.5">
                From Account
              </label>
              <select
                id="transfer-from-account"
                value={fromAccountId}
                onChange={(e) => {
                  setFromAccountId(e.target.value);
                  setToAccountId('');
                }}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="">Select source account</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {formatAccountLabel(acc)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="transfer-to-account" className="block text-sm font-medium text-foreground mb-1.5">
                To Account
              </label>
              <select
                id="transfer-to-account"
                value={toAccountId}
                onChange={(e) => setToAccountId(e.target.value)}
                disabled={!fromAccountId || availableToAccounts.length === 0}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground disabled:opacity-50"
              >
                <option value="">Select destination account</option>
                {availableToAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {formatAccountLabel(acc)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="transfer-amount" className="block text-sm font-medium text-foreground mb-1.5">
                Amount
                {Number.isFinite(maxAmount) && maxAmount >= 0 && (
                  <span className="text-muted-foreground text-xs ml-2">
                    (Available: {maxAmount.toFixed(4)} {selectedFromAccount?.currency || ''})
                  </span>
                )}
              </label>
              <input
                id="transfer-amount"
                type="number"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                step="0.0001"
                min="0"
                disabled={!fromAccountId}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground disabled:opacity-50"
              />
            </div>

            <div>
              <label htmlFor="transfer-reason" className="block text-sm font-medium text-foreground mb-1.5">
                Purpose
              </label>
              <select
                id="transfer-reason"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
              >
                <option value="manual">Manual Transfer</option>
                <option value="trading">Trading (Yuki)</option>
                <option value="savings">Savings (Okedi / Vaults)</option>
                <option value="profit_lock">Profit Lock</option>
                <option value="rebalance">Rebalance</option>
              </select>
            </div>

            {needsPin && (
              <div>
                <label htmlFor="transfer-pin" className="block text-sm font-medium text-foreground mb-1.5">
                  Security PIN (required for transfers over 5,000)
                </label>
                <input
                  id="transfer-pin"
                  type="password"
                  value={pin}
                  onChange={(e) => setPin(e.target.value)}
                  placeholder="Enter your PIN"
                  className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground"
                />
              </div>
            )}

            {error && (
              <div role="alert" className="flex gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="h-5 w-5 flex-shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" onClick={onClose} className="min-h-11">
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleTransfer}
                disabled={loading || !isAmountValid || !toAccountId || (needsPin && !pin.trim())}
                className="min-h-11"
              >
                {loading ? 'Processing...' : 'Transfer'}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
