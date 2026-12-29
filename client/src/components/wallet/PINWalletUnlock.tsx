/**
 * PINWalletUnlock Component
 * Allows users to access their wallet with PIN instead of seedphrase
 * Creates a wallet session for the duration of the user's login
 */

import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { Lock, AlertCircle, Loader2 } from 'lucide-react';
import { PinSlotTrack } from './PinSlotTrack';
import PinResetFlow from './PinResetFlow';

interface PINWalletUnlockProps {
  walletId: string;
  onUnlocked?: (sessionToken: string) => void;
  onError?: (error: string) => void;
}

export default function PINWalletUnlock({ walletId, onUnlocked, onError }: PINWalletUnlockProps) {
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [loading, setLoading] = useState(false);
  const [attemptsRemaining, setAttemptsRemaining] = useState(3);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [error, setError] = useState('');
  const [showResetFlow, setShowResetFlow] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const id = window.setInterval(() => {
      setCooldownRemaining((prev) => {
        if (prev <= 1) {
          setAttemptsRemaining(3);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownRemaining]);

  const isLocked = attemptsRemaining <= 0 || cooldownRemaining > 0;

  const unlockWallet = async () => {
    if (pin.length < 4) {
      setError('PIN must be 4–8 digits');
      return;
    }

    if (isLocked) {
      setError(`Too many failed attempts. Try again in ${cooldownRemaining || 60}s.`);
      return;
    }

    setLoading(true);
    setError('');
    try {
      const response = await fetch('/api/v1/wallets/sessions/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          walletId,
          pin,
        }),
      });

      const data = await response.json();

      if (data.success) {
        toast({
          title: 'Success',
          description: 'Wallet unlocked successfully',
        });

        if (data.data?.sessionToken) {
          sessionStorage.setItem('walletSessionToken', data.data.sessionToken);
          sessionStorage.setItem('walletSessionExpires', data.data.expiresAt);
        }

        setPin('');
        setAttemptsRemaining(3);
        onUnlocked?.(data.data?.sessionToken);
      } else {
        const nextAttempts = Math.max(0, attemptsRemaining - 1);
        setAttemptsRemaining(nextAttempts);

        if (nextAttempts <= 0) {
          setCooldownRemaining(60);
          const lockMsg = 'Too many failed attempts. Wait 60 seconds or reset your PIN.';
          setError(lockMsg);
          onError?.(lockMsg);
        } else {
          const msg = data.error || `Invalid PIN. ${nextAttempts} attempt(s) remaining.`;
          setError(msg);
          onError?.(msg);
        }
        setPin('');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to unlock wallet';
      setError(message);
      onError?.(message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-foreground">
          <Lock className="h-5 w-5 text-primary" aria-hidden="true" />
          Unlock Wallet
        </CardTitle>
        <CardDescription>
          Enter your PIN to unlock your wallet for this session
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <PinSlotTrack
          pin={pin}
          onPinChange={(val) => {
            setPin(val);
            if (error) setError('');
          }}
          showPin={showPin}
          onToggleShowPin={() => setShowPin((s) => !s)}
          disabled={loading || isLocked}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && pin.length >= 4 && !loading && !isLocked) {
              void unlockWallet();
            }
          }}
          inputId="pin-wallet-unlock-input"
          helperText="Enter the 4–8 digit PIN you set up during wallet creation."
        />

        {error && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {cooldownRemaining > 0 && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" aria-hidden="true" />
            <AlertDescription>
              Cooldown active: try again in {cooldownRemaining}s
            </AlertDescription>
          </Alert>
        )}

        <Button
          onClick={unlockWallet}
          disabled={pin.length < 4 || loading || isLocked}
          className="w-full"
          size="lg"
        >
          {loading && <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />}
          {loading ? 'Unlocking...' : 'Unlock Wallet'}
        </Button>

        <div className="pt-2 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
          <span>Session stays unlocked for 24 hours.</span>
          <button
            type="button"
            className="text-primary hover:underline font-medium"
            onClick={() => setShowResetFlow(true)}
          >
            Forgot PIN?
          </button>
        </div>

        <PinResetFlow
          isOpen={showResetFlow}
          onClose={() => setShowResetFlow(false)}
          onSuccess={() => {
            setShowResetFlow(false);
            setAttemptsRemaining(3);
            setCooldownRemaining(0);
            setError('');
          }}
          walletId={walletId}
        />
      </CardContent>
    </Card>
  );
}
