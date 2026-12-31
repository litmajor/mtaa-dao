import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { apiGet, apiPost } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

type Recipient = { id: string; username: string | null; name: string | null };
type Transfer = {
  transferId: string;
  type: 'sent' | 'received';
  amount: number;
  amountKES: number | null;
  currency: string;
  status: string;
  createdAt: string | null;
};
type Requirements = {
  pinRequired: boolean;
  pinConfigured: boolean;
  wallets: Array<{ currency: string; availableBalance: number }>;
};
type TransferResponse = {
  transferId: string;
  amount: number;
  amountUSD: number | null;
  currency: string;
  receiver: Recipient;
  status: string;
};

export default function P2PTransferPanel() {
  const [requirements, setRequirements] = useState<Requirements | null>(null);
  const [currency, setCurrency] = useState('');
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [history, setHistory] = useState<Transfer[]>([]);
  const [search, setSearch] = useState('');
  const [selectedRecipient, setSelectedRecipient] = useState<Recipient | null>(null);
  const [amount, setAmount] = useState('');
  const [reference, setReference] = useState('');
  const [pin, setPin] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadHistory = useCallback(async () => {
    const result = await apiGet<Transfer[]>('/api/p2p-transfers/history?limit=10');
    setHistory(result);
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      apiGet<Requirements>('/api/p2p-transfers/requirements'),
      apiGet<Transfer[]>('/api/p2p-transfers/history?limit=10'),
    ])
      .then(([transferRequirements, transfers]) => {
        if (!active) return;
        setRequirements(transferRequirements);
        setHistory(transfers);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load P2P transfers.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (selectedRecipient || search.trim().length < 2) {
      setRecipients([]);
      return;
    }

    let active = true;
    const timer = window.setTimeout(() => {
      apiGet<Recipient[]>(`/api/p2p-transfers/recipients?q=${encodeURIComponent(search.trim())}`)
        .then((result) => {
          if (active) setRecipients(result);
        })
        .catch((searchError: unknown) => {
          if (active) setError(searchError instanceof Error ? searchError.message : 'Unable to search recipients.');
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [search, selectedRecipient]);

  async function submitTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const selectedWallet = requirements?.wallets.find((wallet) => wallet.currency === currency);
    if (!requirements || !selectedRecipient || !selectedWallet) return;

    const parsedAmount = Number(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount < 0.01 || parsedAmount > selectedWallet.availableBalance) {
      setError('Enter an amount within your available balance.');
      return;
    }

    setError('');
    setNotice('');
    setSending(true);
    try {
      const transfer = await apiPost<TransferResponse>('/api/p2p-transfers/send', {
        receiverId: selectedRecipient.id,
        amountToken: parsedAmount,
        currency,
        reference: reference.trim() || undefined,
        idempotencyKey,
        ...(requirements.pinRequired ? { pin } : {}),
      });
      setNotice(
        `Sent ${transfer.amount.toFixed(2)} ${transfer.currency} to @${transfer.receiver.username || 'recipient'}.` +
        (transfer.amountUSD === null ? '' : ` USD equivalent at transfer: $${transfer.amountUSD.toFixed(2)}.`)
      );
      setIdempotencyKey(crypto.randomUUID());
      setSelectedRecipient(null);
      setSearch('');
      setAmount('');
      setReference('');
      setPin('');
      try {
        const [updatedRequirements] = await Promise.all([
          apiGet<Requirements>('/api/p2p-transfers/requirements'),
          loadHistory(),
        ]);
        setRequirements(updatedRequirements);
        setCurrency(updatedRequirements.wallets.find((wallet) => wallet.currency === currency)?.currency
          || updatedRequirements.wallets[0]?.currency
          || '');
      } catch (refreshError: unknown) {
        setError(`Transfer completed, but the latest wallet details could not be refreshed: ${
          refreshError instanceof Error ? refreshError.message : 'refresh failed'
        }`);
      }
    } catch (sendError: unknown) {
      setError(sendError instanceof Error ? sendError.message : 'Transfer failed.');
    } finally {
      setSending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Send to a member</CardTitle>
        <CardDescription>Send a direct wallet transfer to another member and review recent activity.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {notice && <p role="status" className="text-sm text-emerald-500">{notice}</p>}

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading transfer requirements...</p>
        ) : !requirements?.wallets.length ? (
          <p className="text-sm text-amber-500">An active USD-denominated stablecoin wallet is required to send P2P transfers.</p>
        ) : (
          <>
            {requirements.pinRequired && !requirements.pinConfigured && (
              <p role="alert" className="text-sm text-amber-500">
                Set up an application PIN in Settings &gt; Security before sending a transfer.
              </p>
            )}
            <label className="block text-sm text-foreground">
              Wallet currency
              <select
                className="mt-1 block min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-foreground"
                value={currency}
                onChange={(event) => {
                  setIdempotencyKey(crypto.randomUUID());
                  setCurrency(event.target.value);
                }}
              >
                <option value="">Select wallet currency</option>
                {requirements.wallets.map((wallet) => (
                  <option key={wallet.currency} value={wallet.currency}>{wallet.currency}</option>
                ))}
              </select>
            </label>
            <p className="text-sm text-muted-foreground">
              {currency
                ? `Available: ${(requirements.wallets.find((wallet) => wallet.currency === currency)?.availableBalance || 0).toFixed(2)} ${currency}`
                : 'Choose a currency to view available balance.'}
            </p>
            <p className="text-xs text-muted-foreground">
              Enter an amount in the selected token. USD limits and KES reporting require a trusted current USD valuation; transfers fail closed if one is unavailable. To send KES directly to someone&apos;s M-Pesa, use{' '}
              <a href="/wallet?fund=withdraw" className="text-primary underline">
                Withdraw / M-Pesa Off-Ramp
              </a>.
            </p>
            <form onSubmit={submitTransfer} className="grid gap-3 md:grid-cols-2">
              <div className="relative md:col-span-2">
                <Input
                  aria-label="Find recipient by username"
                  placeholder="Find recipient by username"
                  value={selectedRecipient ? `@${selectedRecipient.username || selectedRecipient.name || selectedRecipient.id}` : search}
                  onChange={(event) => {
                    setIdempotencyKey(crypto.randomUUID());
                    setSelectedRecipient(null);
                    setSearch(event.target.value);
                  }}
                  autoComplete="off"
                />
                {recipients.length > 0 && !selectedRecipient && (
                  <ul className="absolute z-10 mt-1 max-h-48 w-full overflow-auto rounded-md border border-border bg-popover text-popover-foreground shadow-md">
                    {recipients.map((recipient) => (
                      <li key={recipient.id}>
                        <button
                          type="button"
                          className="w-full px-3 py-2 text-left text-sm hover:bg-muted"
                          onClick={() => {
                            setIdempotencyKey(crypto.randomUUID());
                            setSelectedRecipient(recipient);
                            setSearch('');
                            setRecipients([]);
                          }}
                        >
                          @{recipient.username || recipient.id}{recipient.name ? ` · ${recipient.name}` : ''}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Input
                aria-label={`Amount in ${currency}`}
                type="number"
                min="0.01"
                max={requirements.wallets.find((wallet) => wallet.currency === currency)?.availableBalance}
                step="0.01"
                placeholder={`Amount (${currency})`}
                value={amount}
                onChange={(event) => {
                  setIdempotencyKey(crypto.randomUUID());
                  setAmount(event.target.value);
                }}
                required
              />
              <Input
                aria-label="Transfer reference (optional)"
                placeholder="Reference (optional)"
                maxLength={140}
                value={reference}
                onChange={(event) => {
                  setIdempotencyKey(crypto.randomUUID());
                  setReference(event.target.value);
                }}
              />
              {requirements.pinRequired && requirements.pinConfigured && (
                <Input
                  aria-label="Wallet PIN"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  minLength={4}
                  maxLength={6}
                  pattern="([0-9]{4}|[0-9]{6})"
                  placeholder="Wallet PIN"
                  value={pin}
                  onChange={(event) => setPin(event.target.value)}
                  required
                />
              )}
              <Button
                type="submit"
                disabled={sending || !selectedRecipient || !currency || (requirements.pinRequired && !requirements.pinConfigured)}
              >
                {sending ? 'Sending...' : 'Send transfer'}
              </Button>
            </form>
          </>
        )}

        <div>
          <h3 className="mb-2 font-semibold text-foreground">Recent P2P transfers</h3>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No P2P transfers yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {history.map((transfer) => (
                <li key={transfer.transferId} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="text-foreground">{transfer.type === 'sent' ? 'Sent' : 'Received'} · {transfer.status}</span>
                  <span className={transfer.type === 'sent' ? 'text-muted-foreground' : 'text-emerald-500'}>
                    {transfer.type === 'sent' ? '−' : '+'}{transfer.amount.toFixed(2)} {transfer.currency}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
