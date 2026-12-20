import { describe, it, expect } from 'vitest';
import { validateWithdrawalRequest } from '../utils/vaultTypeValidators';

describe('Vault Withdrawal Gates (Personal vs DAO)', () => {
  it('blocks personal savings vault withdrawal while still locked', () => {
    const futureLock = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const res = validateWithdrawalRequest(
      'savings',
      100,
      500,
      false,
      'member',
      futureLock,
      {}
    );
    expect(res.allowed).toBe(false);
  });

  it('allows personal savings vault withdrawal after lock expires without multisig', () => {
    const pastLock = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const res = validateWithdrawalRequest(
      'savings',
      100,
      500,
      false,
      'member',
      pastLock,
      {}
    );
    expect(res.allowed).toBe(true);
    expect(res.requiresMultisig).toBe(false);
  });

  it('requires multisig for DAO investment vault withdrawals by admin/elder', () => {
    const res = validateWithdrawalRequest(
      'investment',
      100,
      1000,
      true,
      'admin',
      undefined,
      {}
    );
    expect(res.allowed).toBe(true);
    expect(res.requiresMultisig).toBe(true);
  });
});
