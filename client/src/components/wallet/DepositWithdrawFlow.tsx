import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  ArrowDownLeft,
  ArrowUpRight,
  AlertCircle,
  Smartphone,
  Building2,
  Coins,
  Wallet,
  RefreshCw,
  CheckCircle2,
  Copy,
  Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import { authClient } from '@/utils/authClient';
import WithdrawalModal from './WithdrawalModal';

type DepositMethod = 'mpesa' | 'bank' | 'exchange' | 'crypto';
type WithdrawMethod = 'mpesa' | 'bank' | 'wallet' | 'crypto';
type FlowType = 'deposit' | 'withdraw';

interface MethodMeta {
  name: string;
  icon: React.ReactNode;
  fee: string;
  time: string;
  desc: string;
  provider: string;
}

const DEPOSIT_METHODS: Record<DepositMethod, MethodMeta> = {
  mpesa: {
    name: 'M-Pesa',
    icon: <Smartphone className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '0% - 2%',
    time: '2-5 mins',
    desc: 'Direct M-Pesa STK push or KotaniPay settlement to your wallet.',
    provider: 'mpesa',
  },
  bank: {
    name: 'Bank Transfer',
    icon: <Building2 className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '0.5% - 1%',
    time: '1-2 hours',
    desc: 'Standard bank transfer via supported fiat gateway.',
    provider: 'flutterwave',
  },
  exchange: {
    name: 'Card / On-Ramp',
    icon: <Coins className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '1% - 3%',
    time: '5-15 mins',
    desc: 'Buy stablecoins directly via card or mobile money gateway.',
    provider: 'kotanipay',
  },
  crypto: {
    name: 'On-Chain Transfer',
    icon: <Wallet className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: 'Network gas',
    time: 'Instant - 2 mins',
    desc: 'Receive directly to your self-custody wallet address.',
    provider: 'onchain',
  },
};

const WITHDRAW_METHODS: Record<WithdrawMethod, MethodMeta> = {
  mpesa: {
    name: 'M-Pesa',
    icon: <Smartphone className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '1% - 3%',
    time: '2-5 mins',
    desc: 'Cash out directly to your M-Pesa number.',
    provider: 'mpesa',
  },
  bank: {
    name: 'Bank Account',
    icon: <Building2 className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '0.5% - 2%',
    time: '1-3 hours',
    desc: 'Transfer to your linked bank account.',
    provider: 'bank',
  },
  wallet: {
    name: 'External Wallet',
    icon: <Wallet className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: 'Network gas',
    time: '1-5 mins',
    desc: 'Send on-chain to any external EVM address.',
    provider: 'onchain',
  },
  crypto: {
    name: 'Swap & Withdraw',
    icon: <RefreshCw className="h-5 w-5 text-primary" aria-hidden="true" />,
    fee: '0.5% - 1%',
    time: '1-5 mins',
    desc: 'Convert and withdraw in another supported token.',
    provider: 'swap',
  },
};

export function DepositWithdrawFlow() {
  const [flowType, setFlowType] = useState<FlowType>('deposit');
  const [selectedMethod, setSelectedMethod] = useState<DepositMethod | WithdrawMethod>('mpesa');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [showWithdrawalModal, setShowWithdrawalModal] = useState(false);
  const [depositResult, setDepositResult] = useState<{
    status: 'initiated' | 'address';
    reference?: string;
    paymentUrl?: string;
    message?: string;
    walletAddress?: string;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [vaults, setVaults] = useState<any[]>([]);
  const [selectedVault, setSelectedVault] = useState('');
  const [loadingVaults, setLoadingVaults] = useState(false);
  const [rampEnabled, setRampEnabled] = useState<boolean | null>(null);

  useEffect(() => {
    let active = true;
    setLoadingVaults(true);
    Promise.all([
      authClient.get<{ success?: boolean; wallets?: any[] }>('/api/v1/wallets').catch(() => null),
      authClient
        .get<{ data?: { enabled?: boolean } }>('/api/v1/wallets/self-custody-ramps/availability')
        .catch(() => null),
    ])
      .then(([walletData, rampData]) => {
        if (!active) return;
        if (walletData?.success && Array.isArray(walletData.wallets)) {
          setVaults(walletData.wallets);
          if (walletData.wallets.length > 0) {
            setSelectedVault(walletData.wallets[0]._id || walletData.wallets[0].id || '');
          }
        }
        setRampEnabled(Boolean(rampData?.data?.enabled));
      })
      .finally(() => {
        if (active) setLoadingVaults(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const methods = flowType === 'deposit' ? DEPOSIT_METHODS : WITHDRAW_METHODS;
  const methodInfo = methods[selectedMethod as keyof typeof methods] || DEPOSIT_METHODS.mpesa;
  const activeWalletObj = vaults.find((v) => (v._id || v.id) === selectedVault) || vaults[0];

  const handleReset = () => {
    setAmount('');
    setDepositResult(null);
    setShowWithdrawalModal(false);
  };

  const handleStart = async () => {
    if (flowType === 'withdraw') {
      if (!selectedVault) {
        toast.error('Please select a wallet/vault first');
        return;
      }
      if (!currency) {
        toast.error('Please choose a currency');
        return;
      }
      if (!amount || parseFloat(amount) <= 0) {
        toast.error('Please enter a valid amount');
        return;
      }
      setShowWithdrawalModal(true);
      return;
    }

    if (selectedMethod === 'crypto') {
      const addr = activeWalletObj?.address;
      if (!addr) {
        toast.error('No self-custody wallet address found. Set up or connect a wallet first.');
        return;
      }
      setDepositResult({
        status: 'address',
        walletAddress: addr,
        message: 'Send supported tokens on Celo/Base directly to your self-custody address.',
      });
      return;
    }

    if (!currency) {
      toast.error('Please choose a currency');
      return;
    }

    if (!amount || parseFloat(amount) <= 0) {
      toast.error('Please enter a valid deposit amount');
      return;
    }

    if (selectedMethod === 'mpesa' && !phoneNumber.trim()) {
      toast.error('Enter your M-Pesa phone number (+254...)');
      return;
    }

    if (selectedMethod === 'mpesa' && !activeWalletObj?.address) {
      toast.error('Set up or connect a self-custody wallet first so M-Pesa settles directly to your wallet.');
      return;
    }

    setSubmitting(true);
    try {
      if (selectedMethod === 'mpesa' && rampEnabled && activeWalletObj?.address) {
        const quote = await authClient.post<{ data?: { referenceId?: string }; referenceId?: string }>(
          '/api/v1/wallets/self-custody-ramps/onramp/quote',
          {
            chain: 'CELO',
            token: 'CUSD',
            phoneNumber: phoneNumber.trim(),
            walletAddress: activeWalletObj.address,
            fiatAmount: String(parseFloat(amount)),
          },
        );
        const referenceId = quote?.data?.referenceId || quote?.referenceId;
        if (!referenceId) throw new Error('Unable to create KotaniPay on-ramp quote');
        await authClient.post(`/api/v1/wallets/self-custody-ramps/${referenceId}/initiate`, {});
        setDepositResult({
          status: 'initiated',
          reference: referenceId,
          walletAddress: activeWalletObj.address,
          message: `M-Pesa STK prompt sent. cUSD will settle directly to your self-custody wallet (${activeWalletObj.address.slice(0, 8)}...).`,
        });
        toast.success('Self-custody M-Pesa deposit initiated');
        return;
      }

      const res = await authClient.post<{
        success?: boolean;
        data?: { id?: string; reference?: string; paymentUrl?: string; message?: string };
        message?: string;
      }>('/api/v1/wallets/deposits/initiate', {
        provider: methodInfo.provider,
        amount: String(parseFloat(amount)),
        currency,
        metadata: {
          method: selectedMethod,
          ...(phoneNumber.trim() ? { phoneNumber: phoneNumber.trim() } : {}),
          ...(activeWalletObj?.address ? { walletAddress: activeWalletObj.address } : {}),
        },
      });
      setDepositResult({
        status: 'initiated',
        reference: res?.data?.reference || res?.data?.id,
        paymentUrl: res?.data?.paymentUrl,
        message:
          res?.data?.message ||
          res?.message ||
          `${methodInfo.name} deposit initiated. Complete authorization on your provider.`,
      });
      toast.success(`${methodInfo.name} deposit initiated`);
    } catch (err: any) {
      toast.error(err?.message || 'Unable to initiate deposit with provider');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Flow Type Selector */}
      <div className="flex gap-4">
        <button
          type="button"
          onClick={() => {
            setFlowType('deposit');
            setSelectedMethod('mpesa');
            setDepositResult(null);
          }}
          className={`flex-1 p-4 rounded-lg border-2 transition-all ${
            flowType === 'deposit'
              ? 'border-primary bg-primary/10'
              : 'border-border hover:border-primary/40'
          }`}
          data-testid="button-flow-deposit"
        >
          <ArrowDownLeft className="w-6 h-6 mx-auto mb-2 text-primary" aria-hidden="true" />
          <p className="font-semibold text-foreground">Deposit</p>
          <p className="text-xs text-muted-foreground">Add funds</p>
        </button>
        <button
          type="button"
          onClick={() => {
            setFlowType('withdraw');
            setSelectedMethod('mpesa');
            setDepositResult(null);
          }}
          className={`flex-1 p-4 rounded-lg border-2 transition-all ${
            flowType === 'withdraw'
              ? 'border-primary bg-primary/10'
              : 'border-border hover:border-primary/40'
          }`}
          data-testid="button-flow-withdraw"
        >
          <ArrowUpRight className="w-6 h-6 mx-auto mb-2 text-primary" aria-hidden="true" />
          <p className="font-semibold text-foreground">Withdraw</p>
          <p className="text-xs text-muted-foreground">Remove funds</p>
        </button>
      </div>

      {showWithdrawalModal ? (
        <WithdrawalModal
          amount={parseFloat(amount)}
          vaultId={selectedVault}
          currency={currency}
          method={selectedMethod as WithdrawMethod}
          onClose={handleReset}
        />
      ) : depositResult ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <CheckCircle2 className="h-5 w-5 text-emerald-500" aria-hidden="true" />
              {depositResult.status === 'address' ? 'Your Self-Custody Deposit Address' : 'Deposit Initiated'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-sm text-muted-foreground">{depositResult.message}</p>
            {depositResult.walletAddress && (
              <div className="flex items-center gap-2 rounded-md border border-border bg-muted/40 p-3">
                <code className="flex-1 break-all text-xs text-foreground">{depositResult.walletAddress}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(depositResult.walletAddress!);
                    toast.success('Wallet address copied');
                  }}
                >
                  <Copy className="h-4 w-4 mr-1" aria-hidden="true" />
                  Copy
                </Button>
              </div>
            )}
            {depositResult.reference && (
              <p className="text-xs text-muted-foreground">
                Reference: <code className="text-foreground">{depositResult.reference}</code>
              </p>
            )}
            {depositResult.paymentUrl && (
              <Button
                type="button"
                className="w-full"
                onClick={() => window.open(depositResult.paymentUrl, '_blank', 'noopener,noreferrer')}
              >
                Open Provider Checkout
              </Button>
            )}
            <Button type="button" variant="outline" onClick={handleReset} className="w-full">
              Start Another Transaction
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          {rampEnabled === false && selectedMethod === 'mpesa' && (
            <Alert>
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertDescription>
                Self-custody KotaniPay ramp is currently in standby on this environment; standard deposit gateway will be used.
              </AlertDescription>
            </Alert>
          )}

          {/* Method Selection */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Select Payment Method</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {Object.entries(methods).map(([key, method]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSelectedMethod(key as any)}
                  className={`w-full p-4 rounded-lg border-2 transition-all text-left ${
                    selectedMethod === key
                      ? 'border-primary bg-primary/10'
                      : 'border-border hover:border-primary/40'
                  }`}
                  data-testid={`button-method-${key}`}
                >
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 rounded-lg bg-muted p-2">{method.icon}</div>
                    <div className="flex-1">
                      <p className="font-semibold text-foreground">{method.name}</p>
                      <p className="text-sm text-muted-foreground">{method.desc}</p>
                      <div className="flex gap-2 mt-2">
                        <Badge variant="outline" className="text-xs">{method.fee}</Badge>
                        <Badge variant="outline" className="text-xs">{method.time}</Badge>
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>

          {/* Vault Selection (for withdrawals) */}
          {flowType === 'withdraw' && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Select Wallet / Vault</CardTitle>
              </CardHeader>
              <CardContent>
                {loadingVaults ? (
                  <p className="text-sm text-muted-foreground">Loading wallets...</p>
                ) : vaults.length === 0 ? (
                  <Alert>
                    <AlertCircle className="h-4 w-4" aria-hidden="true" />
                    <AlertDescription>No wallets available. Set up or connect a wallet first.</AlertDescription>
                  </Alert>
                ) : (
                  <select
                    value={selectedVault}
                    onChange={(e) => setSelectedVault(e.target.value)}
                    className="w-full min-h-11 px-3 py-2 border border-input rounded-md bg-background text-foreground"
                    data-testid="select-vault"
                  >
                    {vaults.map((vault) => {
                      const vid = vault._id || vault.id;
                      return (
                        <option key={vid} value={vid}>
                          {vault.name || vault.currency || 'Wallet'} - {vault.currency || 'cUSD'} {vault.balance ?? '0'}
                        </option>
                      );
                    })}
                  </select>
                )}
              </CardContent>
            </Card>
          )}

          {/* Amount & Provider Inputs */}
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">
                {selectedMethod === 'crypto' && flowType === 'deposit' ? 'Self-Custody Receive' : 'Enter Details'}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {!(selectedMethod === 'crypto' && flowType === 'deposit') && (
                <div className="space-y-4">
                  <div>
                    <label htmlFor="flow-currency" className="text-sm font-medium text-foreground mb-2 block">
                      Currency
                    </label>
                    <select
                      id="flow-currency"
                      value={currency}
                      onChange={(e) => setCurrency(e.target.value)}
                      className="w-full min-h-11 px-3 py-2 border border-input rounded-md bg-background text-foreground"
                    >
                      <option value="">Select currency</option>
                      <option value="KES">KES (Kenyan Shilling)</option>
                      <option value="cUSD">cUSD (Celo Dollar)</option>
                      <option value="USDC">USDC</option>
                      <option value="USDT">USDT</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="flow-amount" className="text-sm font-medium text-foreground mb-2 block">
                      Amount{currency ? ` (${currency})` : ''}
                    </label>
                    <Input
                      id="flow-amount"
                      type="number"
                      placeholder="0.00"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      className="text-lg"
                      data-testid="input-amount"
                      disabled={flowType === 'withdraw' && !selectedVault}
                    />
                    <p className="text-xs text-muted-foreground mt-2">
                      Fee: {methodInfo.fee} • Estimated time: {methodInfo.time}
                    </p>
                  </div>
                </div>
              )}

              {flowType === 'deposit' && selectedMethod === 'mpesa' && (
                <div className="space-y-3">
                  <div>
                    <label htmlFor="flow-phone" className="text-sm font-medium text-foreground mb-2 block">
                      M-Pesa Phone Number
                    </label>
                    <Input
                      id="flow-phone"
                      type="tel"
                      placeholder="+254712345678"
                      value={phoneNumber}
                      onChange={(e) => setPhoneNumber(e.target.value)}
                    />
                  </div>
                  {!activeWalletObj?.address && !loadingVaults && (
                    <Alert>
                      <AlertCircle className="h-4 w-4" aria-hidden="true" />
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                        <span>Create or connect a self-custody wallet before depositing via M-Pesa (we never park KES on a custodial balance).</span>
                        <a href="/wallet-setup" className="font-semibold text-primary underline">
                          Set Up Wallet
                        </a>
                      </AlertDescription>
                    </Alert>
                  )}
                </div>
              )}

              <Button
                type="button"
                onClick={handleStart}
                className="w-full min-h-11"
                data-testid="button-start-flow"
                disabled={submitting || (flowType === 'withdraw' && !selectedVault)}
              >
                {submitting && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                {selectedMethod === 'crypto' && flowType === 'deposit'
                  ? 'Show Deposit Address'
                  : `Start ${flowType === 'deposit' ? 'Deposit' : 'Withdrawal'}`}
              </Button>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
