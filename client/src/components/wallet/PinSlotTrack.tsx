import React from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { ShieldCheck, Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/utils';

interface PinSlotTrackProps {
  pin: string;
  onPinChange: (value: string) => void;
  showPin: boolean;
  onToggleShowPin: () => void;
  disabled?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  inputId?: string;
  helperText?: string;
}

/**
 * Shared calm encrypted-session strip + 8-slot PIN track (4 required + 4 optional)
 * with Show/Hide toggle for consistent PIN verification and wallet unlock UX.
 */
export function PinSlotTrack({
  pin,
  onPinChange,
  showPin,
  onToggleShowPin,
  disabled = false,
  onKeyDown,
  inputId = 'pin-slot-input',
  helperText = 'Enter your 4–8 digit PIN (4 required, up to 4 optional). Your PIN is never stored or shared.',
}: PinSlotTrackProps) {
  return (
    <div className="space-y-4">
      {/* Calm encrypted-session strip */}
      <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5 font-medium text-foreground">
          <ShieldCheck className="h-4 w-4 text-emerald-500" aria-hidden="true" />
          Encrypted session
        </span>
        <span>Local verification</span>
      </div>

      {/* 8-slot PIN track: 4 required slots + 4 optional slots */}
      <div className="flex items-center justify-center gap-1.5 py-2" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((index) => {
          const filled = index < pin.length;
          const isOptional = index >= 4;
          const char = filled ? (showPin ? pin[index] : '•') : '';
          return (
            <div
              key={index}
              className={cn(
                'flex h-10 w-9 items-center justify-center rounded-lg border text-base font-semibold transition-colors',
                filled
                  ? 'border-primary bg-primary/15 text-foreground'
                  : isOptional
                    ? 'border-dashed border-border/70 bg-muted/20 text-muted-foreground/50'
                    : 'border-border bg-background text-muted-foreground',
              )}
            >
              {char}
            </div>
          );
        })}
      </div>

      {/* Input + Show/Hide toggle */}
      <div className="space-y-1.5">
        <div className="relative flex items-center gap-2">
          <Input
            id={inputId}
            type={showPin ? 'text' : 'password'}
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="4–8 digit PIN"
            value={pin}
            onChange={(e) => onPinChange(e.target.value.replace(/\D/g, '').slice(0, 8))}
            onKeyDown={onKeyDown}
            maxLength={8}
            disabled={disabled}
            aria-label="Enter 4 to 8 digit PIN"
            className="text-center text-lg tracking-widest pr-16"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onToggleShowPin}
            disabled={disabled}
            aria-label={showPin ? 'Hide PIN' : 'Show PIN'}
            className="absolute right-1 h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            {showPin ? (
              <>
                <EyeOff className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                Hide
              </>
            ) : (
              <>
                <Eye className="h-3.5 w-3.5 mr-1" aria-hidden="true" />
                Show
              </>
            )}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">{helperText}</p>
      </div>
    </div>
  );
}
