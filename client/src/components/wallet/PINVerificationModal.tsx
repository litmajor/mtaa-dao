import React, { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Loader2, AlertCircle, CheckCircle } from 'lucide-react';
import { toast } from 'sonner';
import { useSystemState } from '@/contexts/systemState';
import PinResetFlow from './PinResetFlow';
import { PinSlotTrack } from './PinSlotTrack';

interface PINVerificationModalProps {
  open: boolean;
  onClose: () => void;
  onVerified: (verificationToken: string) => void;
  loading?: boolean;
  title?: string;
  description?: string;
}

/**
 * Reusable PIN Verification Modal
 * Uses calm encrypted-session strip, 8-slot PIN track (4 required + 4 optional),
 * Show/Hide toggle, and clear inline error, cooldown, and recovery actions.
 */
export function PINVerificationModal({
  open,
  onClose,
  onVerified,
  loading = false,
  title = 'PIN Verification',
  description = 'Enter your PIN to confirm this action',
}: PINVerificationModalProps) {
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [attemptsRemaining, setAttemptsRemaining] = useState(3);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [showResetFlow, setShowResetFlow] = useState(false);

  let activeWalletId = '';
  try {
    const ctx = useSystemState();
    activeWalletId = ctx?.state?.activeWallet?.id || '';
  } catch {
    // ignore when provider missing
  }

  useEffect(() => {
    if (!open) {
      setPin('');
      setShowPin(false);
      setError('');
    }
  }, [open]);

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
  const isBusy = verifying || loading;

  const handleVerify = async () => {
    if (pin.length < 4) {
      setError('PIN must be at least 4 digits');
      return;
    }
    if (isLocked) return;

    setVerifying(true);
    setError('');

    try {
      const response = await fetch('/api/v1/wallets/security/pin/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pin }),
      });

      const data = await response.json();

      if (!response.ok) {
        const nextAttempts = Math.max(0, attemptsRemaining - 1);
        setAttemptsRemaining(nextAttempts);
        if (nextAttempts <= 0) {
          setCooldownRemaining(60);
          setError('Too many failed attempts. Please wait 60 seconds or reset your PIN.');
        } else {
          setError(data?.error || `Incorrect PIN. ${nextAttempts} attempt(s) remaining.`);
        }
        setPin('');
        return;
      }

      setAttemptsRemaining(3);
      setPin('');
      toast.success('PIN verified');
      onVerified(data.verificationToken);
    } catch {
      setError('Failed to verify PIN. Please try again.');
    } finally {
      setVerifying(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && pin.length >= 4 && !isBusy && !isLocked) {
      void handleVerify();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          <PinSlotTrack
            pin={pin}
            onPinChange={(val) => {
              setPin(val);
              if (error) setError('');
            }}
            showPin={showPin}
            onToggleShowPin={() => setShowPin((s) => !s)}
            disabled={isBusy || isLocked}
            onKeyDown={handleKeyDown}
            inputId="pin-verification-input"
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
                Too many failed attempts. Cooldown: {cooldownRemaining}s
              </AlertDescription>
            </Alert>
          )}
        </div>

        <div className="flex gap-3 justify-end pt-3 border-t border-border">
          <Button variant="outline" onClick={onClose} disabled={isBusy}>
            Cancel
          </Button>
          <Button
            onClick={handleVerify}
            disabled={isBusy || isLocked || pin.length < 4}
          >
            {isBusy ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden="true" />
                Verifying...
              </>
            ) : (
              <>
                <CheckCircle className="w-4 h-4 mr-2" aria-hidden="true" />
                Verify PIN
              </>
            )}
          </Button>
        </div>

        <div className="pt-3 border-t border-border flex items-center justify-between text-xs text-muted-foreground">
          <span>Forgot your PIN?</span>
          <button
            type="button"
            className="text-primary hover:underline font-medium"
            onClick={() => setShowResetFlow(true)}
          >
            Reset PIN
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
            toast.success('PIN reset completed');
          }}
          walletId={activeWalletId}
        />
      </DialogContent>
    </Dialog>
  );
}
