import { describe, expect, it } from 'vitest';
import { getVaultArchitectureMeta, validateStrategyTransition } from './vaultArchitecture';

describe('Unified Vault Architecture & Strategy Transitions', () => {
  it('classifies Savings, Locked Savings, Yield, and Community Treasury accurately', () => {
    expect(getVaultArchitectureMeta('regular', null).category).toBe('personal_container');
    expect(getVaultArchitectureMeta('locked_savings', null).badgeLabel).toBe('Goal Container (Self-Custody)');
    expect(getVaultArchitectureMeta('locked_savings', '0x1234567890123456789012345678901234567890').badgeLabel).toBe('On-Chain Locked Vault');
    expect(getVaultArchitectureMeta('yield', null).requiresContract).toBe(true);
    expect(getVaultArchitectureMeta('dao_treasury', null).category).toBe('community_treasury');
  });

  it('requires explicit user authorization and deployed contract to switch Savings -> Yield', () => {
    const noAuth = validateStrategyTransition({
      purpose: 'savings',
      currentStrategy: 'idle',
      nextStrategy: 'lending',
      userAuthorized: false,
      hasDeployedContract: true,
    });
    expect(noAuth.allowed).toBe(false);

    const noContract = validateStrategyTransition({
      purpose: 'savings',
      currentStrategy: 'idle',
      nextStrategy: 'lending',
      userAuthorized: true,
      hasDeployedContract: false,
    });
    expect(noContract.allowed).toBe(false);

    const valid = validateStrategyTransition({
      purpose: 'savings',
      currentStrategy: 'idle',
      nextStrategy: 'lending',
      userAuthorized: true,
      hasDeployedContract: true,
    });
    expect(valid.allowed).toBe(true);
    expect(valid.liquidityNotice).toContain('strategy liquidity');
  });
});
