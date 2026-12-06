import { describe, expect, it } from 'vitest';
import { assertDaoVaultCapacity } from '../services/vault/vault-creation';

describe('DAO vault capacity', () => {
  it('allows creation below the configured maximum', () => {
    expect(() => assertDaoVaultCapacity(19, 20)).not.toThrow();
  });

  it('rejects creation at the configured maximum', () => {
    expect(() => assertDaoVaultCapacity(20, 20)).toThrow('DAO vault limit reached (20/20)');
  });

  it('rejects invalid capacity counts instead of treating them as unlimited', () => {
    expect(() => assertDaoVaultCapacity(Number.NaN, 20)).toThrow('capacity values are invalid');
  });
});
