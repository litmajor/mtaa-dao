/**
 * DepositTab Component
 * Handle deposits from various sources
 */

import React, { useState, useMemo } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertCircle, CheckCircle, Clock, CreditCard, Coins, Globe } from 'lucide-react';
import { authClient } from '@/utils/authClient';
import StablecoinWalletPanel from '@/components/wallet/StablecoinWalletPanel';

interface DepositMethod {
  id: string;
  name: string;
  provider: string;
  // allow more explicit lanes
  type: 'offramp' | 'external_wallet' | 'fiat_onramp' | 'crypto_deposit';
  supportedCurrencies: string[];
  minAmount: string;
  maxAmount: string;
  // fee as percent e.g. "2.5"
  fee: string;
}

interface WalletAccount {
  id: string;
  accountType: string;
  balance: string;
  currency: string;
}

interface DepositTabProps {
  methods: DepositMethod[];
  accounts: WalletAccount[];
}

interface DepositHistory {
  id: string;
  source: string;
  amount: string;
  currency: string;
  status: 'pending' | 'completed' | 'failed' | 'cancelled';
  transactionHash?: string;
  createdAt: string;
}

export default function DepositTab({ methods, accounts }: DepositTabProps) {
  // Step flow: 0=choose lane,1=choose provider,2=amount,3=review,4=execute
  const [step, setStep] = useState<number>(0);
  const [selectedLane, setSelectedLane] = useState<'fiat' | 'crypto' | 'offramp' | null>(null);
  const [selectedMethod, setSelectedMethod] = useState<DepositMethod | null>(null);
  const [amount, setAmount] = useState('');
  const [depositingMethod, setDepositingMethod] = useState<string | null>(null);

  // Recommendation computed from available methods
  const recommendation = useMemo(() => {
    if (!methods || methods.length === 0) return null;
    // prefer lowest fee
    const parsed = methods.map((m) => ({ m, fee: parseFloat(m.fee || '0') || 0 }));
    const lowest = parsed.sort((a, b) => a.fee - b.fee)[0];
    // prefer crypto if present
    const crypto = methods.find((m) => m.type === 'external_wallet' || m.type === 'crypto_deposit');
    if (crypto) return { reason: 'Lowest cost, instant', method: crypto };
    return { reason: 'Lowest fee today', method: lowest?.m };
  }, [methods]);

  // Fetch deposit history
  const { data: depositHistory, refetch: refetchHistory } = useQuery<DepositHistory[]>({
    queryKey: ['depositHistory'],
    queryFn: async () => {
      return authClient.get<DepositHistory[]>('/api/v1/wallets/deposits/user/history');
    },
  });

  // Initiate deposit (fiat/onramp/offramp)
  const initiateOffRampMutation = useMutation({
    mutationFn: async (data: { provider: string; amount: string; currency?: string; metadata?: any }) => {
      return authClient.post<{ data?: { paymentUrl?: string; id?: string } }>(
        '/api/v1/wallets/deposits/initiate',
        data
      );
    },
    onSuccess: (res: any) => {
      const data = res?.data || {};
      // Redirect to provider URL if backend returned one
      if (data.paymentUrl) {
        window.location.href = data.paymentUrl;
        return;
      }
      // Otherwise refresh history and reset state
      refetchHistory();
      setAmount('');
      setSelectedMethod(null);
    },
  });

  // Helper: compute fee dollars and net receive
  const computeFeeAndNet = (amt: number, feePercent: number) => {
    const fee = +(amt * (feePercent / 100));
    const net = +(amt - fee);
    return { fee, net };
  };

  const isFiatProvider = (m: DepositMethod) => {
    const p = m.provider.toLowerCase();
    if (/m-?pesa|mpesa|visa|mastercard|card|bank/.test(p)) return true;
    return m.type === 'fiat_onramp';
  };

  const fiatProviders = methods.filter((m) => isFiatProvider(m));
  const cryptoProviders = methods.filter((m) => m.type === 'external_wallet' || m.type === 'crypto_deposit');
  const offRampProviders = methods.filter((m) => !isFiatProvider(m) && m.type === 'offramp');

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'completed':
        return 'text-emerald-500';
      case 'pending':
        return 'text-amber-500';
      case 'failed':
        return 'text-destructive';
      case 'cancelled':
        return 'text-muted-foreground';
      default:
        return 'text-muted-foreground';
    }
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'completed':
        return <CheckCircle className="w-4 h-4 text-emerald-500 shrink-0" aria-hidden="true" />;
      case 'pending':
        return <Clock className="w-4 h-4 text-amber-500 shrink-0" aria-hidden="true" />;
      case 'failed':
        return <AlertCircle className="w-4 h-4 text-destructive shrink-0" aria-hidden="true" />;
      default:
        return null;
    }
  };

  return (
    <div className="space-y-6">
      <StablecoinWalletPanel mode="receive" />
      <Card>
        <CardHeader>
          <CardTitle>Platform balance · M-Pesa/provider deposits</CardTitle>
        </CardHeader>
        <CardContent className="pt-6 text-sm text-muted-foreground">
          The platform-balance M-Pesa methods below credit a provider ledger, not the on-chain wallet above, and cannot be sent from your connected wallet. Use the separate self-custody onramp above when it is enabled to request a provider-confirmed cUSD delivery directly to your address.
        </CardContent>
      </Card>

      {/* Deposit Router - Step 1: Choose lane */}
      {step === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Platform balance deposit methods</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <button
                type="button"
                onClick={() => { setSelectedLane('fiat'); setStep(1); }}
                className={`p-4 border rounded-lg text-left transition-colors ${selectedLane === 'fiat' ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/40'}`}>
                <div className="font-semibold text-foreground flex items-center gap-2">
                  <CreditCard className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  Fiat / M-Pesa provider flow
                </div>
                <div className="text-sm text-muted-foreground mt-1">Platform balance, not connected-wallet cUSD</div>
                <div className="text-xs text-muted-foreground mt-2">Fee: medium · Speed: instant–10 min · Best for: beginners</div>
                <div className="mt-3 text-sm text-muted-foreground">Recommended when you need to buy crypto with card or local mobile money.</div>
              </button>

              <button
                type="button"
                onClick={() => { setSelectedLane('crypto'); setStep(1); }}
                className={`p-4 border rounded-lg text-left transition-colors ${selectedLane === 'crypto' ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/40'}`}>
                <div className="font-semibold text-foreground flex items-center gap-2">
                  <Coins className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  Crypto Deposit
                </div>
                <div className="text-sm text-muted-foreground mt-1">Wallet-to-wallet — BTC, ETH, USDT</div>
                <div className="text-xs text-muted-foreground mt-2">Fee: near zero · Speed: instant · Best for: existing users</div>
                <div className="mt-3 text-sm text-muted-foreground">Use when you already control an external wallet.</div>
              </button>

              <button
                type="button"
                onClick={() => { setSelectedLane('offramp'); setStep(1); }}
                className={`p-4 border rounded-lg text-left transition-colors ${selectedLane === 'offramp' ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/40'}`}>
                <div className="font-semibold text-foreground flex items-center gap-2">
                  <Globe className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  Off-ramp Providers
                </div>
                <div className="text-sm text-muted-foreground mt-1">MoonPay, Ramp, Wyre</div>
                <div className="text-xs text-muted-foreground mt-2">Fee: higher · Speed: instant–minutes · Best for: regulated purchases</div>
                <div className="mt-3 text-sm text-muted-foreground">For fiat onramps handled by regulated third-parties.</div>
              </button>
            </div>

            {recommendation && (
              <div className="p-3 border rounded mt-4">
                <div className="text-sm">Recommended: <strong>{recommendation.method?.name || recommendation.method?.provider}</strong></div>
                <div className="text-xs text-muted-foreground">{recommendation.reason}</div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Step 2: Choose provider */}
      {step === 1 && (
        <Card>
          <CardHeader>
            <CardTitle>Choose Provider</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {(selectedLane === 'fiat' ? fiatProviders : selectedLane === 'crypto' ? cryptoProviders : offRampProviders).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => { setSelectedMethod(m); setStep(2); }}
                  className={`p-4 border rounded-lg text-left transition-colors ${selectedMethod?.id === m.id ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/40'}`}
                >
                  <div className="font-semibold text-foreground">{m.name}</div>
                  <div className="text-sm text-muted-foreground">{m.provider} · Fee: {m.fee}%</div>
                  <div className="text-xs text-muted-foreground mt-1">Min ${m.minAmount} • Max ${m.maxAmount}</div>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 mt-4">
              <Button type="button" variant="outline" onClick={() => setStep(0)}>Back</Button>
              <Button type="button" onClick={() => setStep(2)} disabled={!selectedMethod}>Continue</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 3: Enter amount */}
      {step === 2 && selectedMethod && (
        <Card>
          <CardHeader>
            <CardTitle>Enter Amount</CardTitle>
          </CardHeader>
          <CardContent>
            <div>
              <label htmlFor="deposit-tab-amount" className="block text-sm font-medium text-muted-foreground mb-2">Amount ({selectedMethod.supportedCurrencies[0]})</label>
              <Input id="deposit-tab-amount" type="number" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              <div className="text-xs mt-2 text-muted-foreground">Min ${selectedMethod.minAmount} • Max ${selectedMethod.maxAmount}</div>
            </div>

            {/* Validation + fee preview */}
            {amount && (
              (() => {
                const a = parseFloat(amount || '0');
                const min = parseFloat(selectedMethod.minAmount || '0');
                const max = parseFloat(selectedMethod.maxAmount || '0');
                const feePercent = parseFloat(selectedMethod.fee || '0') || 0;
                const { fee: feeDollar, net } = computeFeeAndNet(a, feePercent);
                return (
                  <div className="p-3 border border-border rounded-lg mt-4">
                    {a < min && <div className="text-xs text-destructive">Amount below provider minimum</div>}
                    {max > 0 && a > max && <div className="text-xs text-destructive">Amount exceeds provider maximum</div>}
                    <div className="flex justify-between mt-2"><div className="text-sm text-muted-foreground">Amount</div><div className="font-semibold text-foreground">${a.toFixed(2)}</div></div>
                    <div className="flex justify-between mt-1"><div className="text-sm text-muted-foreground">Fee ({feePercent}%)</div><div className="font-semibold text-foreground">${feeDollar.toFixed(2)}</div></div>
                    <div className="flex justify-between mt-1 border-t border-border pt-2"><div className="text-sm text-foreground">Net receive</div><div className="font-semibold text-emerald-500">${net.toFixed(2)}</div></div>
                    <div className="text-xs mt-2 text-muted-foreground">Comparison: {feePercent > 1 ? `~${feePercent}% higher than lowest option` : 'Competitive'}</div>
                  </div>
                );
              })()
            )}

            <div className="flex flex-wrap gap-2 mt-4">
              <Button type="button" variant="outline" onClick={() => setStep(1)}>Back</Button>
              <Button type="button" onClick={() => setStep(3)} disabled={!amount}>Review</Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 4: Review */}
      {step === 3 && selectedMethod && (
        <Card>
          <CardHeader>
            <CardTitle>Review & Confirm</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              <div className="flex justify-between"><div>Provider</div><div className="font-semibold">{selectedMethod.name}</div></div>
              <div className="flex justify-between"><div>Amount</div><div className="font-semibold">${parseFloat(amount || '0').toFixed(2)}</div></div>
              <div className="flex justify-between"><div>Estimated Fee</div><div className="font-semibold">${computeFeeAndNet(parseFloat(amount || '0'), parseFloat(selectedMethod.fee || '0')).fee.toFixed(2)}</div></div>
              <div className="flex justify-between"><div>You&apos;ll receive</div><div className="font-semibold text-emerald-500">${computeFeeAndNet(parseFloat(amount || '0'), parseFloat(selectedMethod.fee || '0')).net.toFixed(2)}</div></div>
            </div>

            <div className="flex flex-wrap gap-2 mt-4">
              <Button type="button" variant="outline" onClick={() => setStep(2)}>Back</Button>
              {selectedMethod.type === 'offramp' || selectedMethod.type === 'fiat_onramp' ? (
                <Button type="button" onClick={() => initiateOffRampMutation.mutate({ provider: selectedMethod.id, amount })} disabled={initiateOffRampMutation.isPending}>{initiateOffRampMutation.isPending ? 'Processing...' : 'Proceed to Payment'}</Button>
              ) : (
                <Button type="button" onClick={() => { setDepositingMethod(selectedMethod.id); setStep(4); }}>Show Deposit Address</Button>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Step 5: Execute / Deposit instructions */}
      {step === 4 && selectedMethod && (
        <Card>
          <CardHeader>
            <CardTitle>Deposit Instructions</CardTitle>
          </CardHeader>
          <CardContent>
            {selectedMethod.type === 'external_wallet' || selectedMethod.type === 'crypto_deposit' ? (
              <div>
                <div className="text-sm font-medium">No platform deposit address is generated for this method.</div>
                <div className="text-xs text-muted-foreground mt-2">
                  To receive cUSD on Celo, use the self-custody wallet address above. This only receives funds into your own wallet; it does not credit a platform balance. Do not send other assets or networks to that address.
                </div>
                <div className="flex gap-2 mt-4">
                  <Button type="button" variant="outline" onClick={() => { setStep(0); setSelectedMethod(null); setAmount(''); }}>Done</Button>
                </div>
              </div>
            ) : (
              <div>
                <div className="text-sm">You&apos;ll be redirected to the payment provider to complete the purchase.</div>
                <div className="flex gap-2 mt-4">
                  <Button type="button" variant="outline" onClick={() => { setStep(0); setSelectedMethod(null); setAmount(''); }}>Cancel</Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Deposit History */}
      <Card>
        <CardHeader>
          <CardTitle>Recent Deposits</CardTitle>
        </CardHeader>
        <CardContent>
          {depositHistory && depositHistory.length > 0 ? (
            <div className="space-y-2">
              {depositHistory.map((deposit) => (
                <div
                  key={deposit.id}
                  className="flex items-center justify-between gap-3 p-3 bg-muted/40 rounded-lg border border-border"
                >
                  <div className="flex items-center gap-3 flex-1 min-w-0">
                    {getStatusIcon(deposit.status)}
                    <div className="min-w-0">
                      <div className="text-foreground font-medium truncate">{deposit.source}</div>
                      <div className="text-xs text-muted-foreground">
                        {new Date(deposit.createdAt).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-foreground font-semibold">
                      +{parseFloat(deposit.amount).toFixed(2)} {deposit.currency}
                    </div>
                    <div className={`text-xs capitalize ${getStatusColor(deposit.status)}`}>
                      {deposit.status}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-8 text-muted-foreground">
              No deposits yet. Start by selecting a deposit method above.
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
