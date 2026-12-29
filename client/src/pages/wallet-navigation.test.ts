import { describe, expect, it } from 'vitest';
import { getWalletFundingIntent } from './wallet';

describe('Wallet funding intent', () => {
  it('maps Deposit and Receive to the deposit ramp tab', () => {
    expect(getWalletFundingIntent('?fund=deposit')).toEqual({ mode: 'deposit', tab: 'funding' });
    expect(getWalletFundingIntent('?fund=receive')).toEqual({ mode: 'deposit', tab: 'funding' });
  });

  it('maps Withdraw to the withdraw ramp tab', () => {
    expect(getWalletFundingIntent('?fund=withdraw')).toEqual({ mode: 'withdraw', tab: 'funding' });
  });

  it('maps Send and internal transfer to funding transfer context', () => {
    expect(getWalletFundingIntent('?fund=send')).toEqual({ mode: 'deposit', tab: 'funding' });
    expect(getWalletFundingIntent('?fund=transfer')).toEqual({ mode: 'deposit', tab: 'funding' });
  });

  it('returns no funding intent for ordinary Wallet routes', () => {
    expect(getWalletFundingIntent('?tab=accounts')).toBeNull();
  });
});
