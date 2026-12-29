import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { authClient, AuthApiError } from '@/utils/authClient';

type WithdrawalStep = 'form' | 'pending_2fa' | 'pending_pin' | 'processing';

interface WithdrawalModalProps {
  open: boolean;
  onClose: () => void;
  userVaultId: string;
  address: string;
  vaults?: Array<{ id: string; name?: string; currency?: string; type?: string; address?: string }>;
}

export function WithdrawModal({
  open,
  onClose,
  userVaultId,
  address,
  vaults,
}: WithdrawalModalProps) {
  const [step, setStep] = useState<WithdrawalStep>('form');
  const [selectedVaultId, setSelectedVaultId] = useState(userVaultId);
  const [destination, setDestination] = useState(address);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('KES');
  const [provider, setProvider] = useState('mpesa');
  const [withdrawalId, setWithdrawalId] = useState('');
  const [otpId, setOtpId] = useState('');
  const [otp, setOtp] = useState('');
  const [pin, setPin] = useState('');
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setSelectedVaultId(userVaultId);
    setDestination(address);
  }, [address, userVaultId]);

  useEffect(() => {
    if (!open) {
      setStep('form');
      setAmount('');
      setOtp('');
      setPin('');
      setError('');
      setStatus('');
    }
  }, [open]);

  const initiate = async () => {
    const parsedAmount = Number(amount);
    if (!selectedVaultId || !destination || !Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid vault/account, destination and amount greater than zero.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await authClient.post<{
        withdrawalId: string;
        otpId: string;
        message?: string;
      }>('/api/v1/wallets/withdrawals/initiate', {
        fromAccountId: selectedVaultId,
        provider,
        amount,
        currency,
        destination,
      });
      setWithdrawalId(result.withdrawalId);
      setOtpId(result.otpId);
      setStatus(result.message || '2FA verification required');
      setStep('pending_2fa');
    } catch (err) {
      setError(err instanceof AuthApiError ? err.message : err instanceof Error ? err.message : 'Could not initiate withdrawal.');
    } finally {
      setLoading(false);
    }
  };

  const verifyTwoFA = async () => {
    if (!otp.trim()) {
      setError('Enter the 2FA code.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await authClient.post<{ withdrawalId: string; status: string }>(
        '/api/v1/wallets/withdrawals/verify-2fa',
        { withdrawalId, otpId, code: otp },
      );
      setOtp('');
      setStatus('2FA verified. PIN verification is required.');
      setStep('pending_pin');
    } catch (err) {
      setError(err instanceof AuthApiError ? err.message : err instanceof Error ? err.message : 'Could not verify 2FA.');
    } finally {
      setLoading(false);
    }
  };

  const completeWithdrawal = async () => {
    if (!/^\d{4,8}$/.test(pin)) {
      setError('Enter the configured numeric PIN.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const result = await authClient.post<{ withdrawalId: string; status: string }>(
        '/api/v1/wallets/withdrawals/complete',
        { withdrawalId, pin },
      );
      setStatus(result.status === 'processing' ? 'Processing. Completion is not confirmed yet.' : 'Processing');
      setStep('processing');
      setPin('');
    } catch (err) {
      setError(err instanceof AuthApiError ? err.message : err instanceof Error ? err.message : 'Could not complete withdrawal.');
    } finally {
      setLoading(false);
    }
  };

  const refreshStatus = async () => {
    if (!withdrawalId) return;
    setLoading(true);
    setError('');
    try {
      const result = await authClient.get<{ status: string; completedAt?: string | null }>(
        `/api/v1/wallets/withdrawals/status/${withdrawalId}`,
      );
      setStatus(
        result.status === 'completed'
          ? 'Completed by the withdrawal provider.'
          : `Current withdrawal status: ${result.status || 'Unknown'}`,
      );
      if (result.status === 'completed' || result.status === 'failed' || result.status === 'cancelled' || result.status === 'expired') {
        setStep('processing');
      }
    } catch (err) {
      setError(err instanceof AuthApiError ? err.message : err instanceof Error ? err.message : 'Could not refresh withdrawal status.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Secure Withdrawal</DialogTitle>
          <DialogDescription>
            Staged withdrawal with 2FA and PIN verification. A processing or pending state is not confirmed completion.
          </DialogDescription>
        </DialogHeader>

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {step === 'form' && (
          <div className="space-y-3">
            {vaults && vaults.length > 1 && (
              <label className="block text-sm">
                Source account
                <select
                  className="mt-1 w-full rounded-md border px-3 py-2"
                  value={selectedVaultId}
                  onChange={(event) => {
                    const vault = vaults.find((item) => item.id === event.target.value);
                    setSelectedVaultId(event.target.value);
                    setDestination(vault?.address || address);
                  }}
                >
                  {vaults.map((vault) => (
                    <option key={vault.id} value={vault.id}>
                      {vault.name || vault.currency || vault.id} · {vault.type || 'account'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="block text-sm">Amount
              <Input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" className="mt-1" />
            </label>
            <label className="block text-sm">Currency
              <select className="mt-1 w-full rounded-md border px-3 py-2" value={currency} onChange={(event) => setCurrency(event.target.value)}>
                <option value="KES">KES</option>
                <option value="cUSD">cUSD</option>
                <option value="USDC">USDC</option>
              </select>
            </label>
            <label className="block text-sm">Destination
              <Input value={destination} onChange={(event) => setDestination(event.target.value)} className="mt-1" />
            </label>
            <label className="block text-sm">Provider
              <select className="mt-1 w-full rounded-md border px-3 py-2" value={provider} onChange={(event) => setProvider(event.target.value)}>
                <option value="mpesa">M-Pesa</option>
                <option value="bank">Bank</option>
                <option value="wallet">Wallet</option>
                <option value="crypto">Crypto</option>
              </select>
            </label>
            <p className="text-xs text-muted-foreground">
              Provider availability and delivery times are deployment-specific. Do not retry until provider status is confirmed.
            </p>
            <Button className="w-full" onClick={() => void initiate()} disabled={loading}>
              {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Initiating...</> : 'Initiate withdrawal'}
            </Button>
          </div>
        )}

        {step === 'pending_2fa' && (
          <div className="space-y-3" role="status" aria-live="polite">
            <p className="text-sm">{status}</p>
            <label className="block text-sm">2FA code
              <Input inputMode="numeric" value={otp} onChange={(event) => setOtp(event.target.value.replace(/\D/g, '').slice(0, 8))} className="mt-1" />
            </label>
            <Button className="w-full" onClick={() => void verifyTwoFA()} disabled={loading}>
              {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Verifying...</> : 'Verify 2FA'}
            </Button>
          </div>
        )}

        {step === 'pending_pin' && (
          <div className="space-y-3" role="status" aria-live="polite">
            <p className="text-sm">{status}</p>
            <label className="block text-sm">PIN
              <Input type="password" inputMode="numeric" value={pin} onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 8))} className="mt-1" />
            </label>
            <Button className="w-full" onClick={() => void completeWithdrawal()} disabled={loading}>
              {loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Submitting...</> : 'Complete withdrawal'}
            </Button>
          </div>
        )}

        {step === 'processing' && (
          <div className="space-y-3" role="status" aria-live="polite">
            <Alert>
              <CheckCircle2 className="h-4 w-4" />
              <AlertDescription>{status || 'Withdrawal submitted.'}</AlertDescription>
            </Alert>
            <Button variant="outline" className="w-full" onClick={() => void refreshStatus()} disabled={loading || !withdrawalId}>
              {loading ? 'Refreshing...' : 'Refresh withdrawal status'}
            </Button>
            <Button variant="outline" className="w-full" onClick={onClose}>Close</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
