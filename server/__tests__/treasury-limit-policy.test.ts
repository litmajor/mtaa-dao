import { describe, expect, it } from 'vitest';
import {
  evaluateTransferLimits,
  type DaoTreasuryLimits,
} from '../services/treasuryValidationService';

const limits: DaoTreasuryLimits = {
  daoId: 'dao-1',
  dailyCapPercentage: 10,
  dailyCapUSD: 500,
  monthlyCapUSD: 1200,
  singleTransferMaxPercentage: 5,
  singleTransferMaxUSD: 200,
  multisigThreshold: 10000,
  multisigRequiredSignatures: 2,
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('treasury transfer limit policy', () => {
  it('enforces the lower of absolute and percentage daily caps', () => {
    const result = evaluateTransferLimits(501, {
      ...limits,
      singleTransferMaxPercentage: 100,
      singleTransferMaxUSD: 1000,
    }, {
      treasuryBalanceUSD: 10000,
      dailySpentUSD: 0,
      monthlySpentUSD: 0,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Daily transfer limit exceeded');
  });

  it('enforces the lower of absolute and percentage single-transfer caps', () => {
    const result = evaluateTransferLimits(201, limits, {
      treasuryBalanceUSD: 10000,
      dailySpentUSD: 0,
      monthlySpentUSD: 0,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toContain('single transfer limit');
  });

  it('enforces an optional monthly ceiling while allowing transfers below it', () => {
    const result = evaluateTransferLimits(101, limits, {
      treasuryBalanceUSD: 10000,
      dailySpentUSD: 0,
      monthlySpentUSD: 1100,
    });

    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Monthly transfer limit exceeded');
  });

  it('rejects spending when the balance or usage data is invalid', () => {
    expect(evaluateTransferLimits(1, limits, {
      treasuryBalanceUSD: 0,
      dailySpentUSD: 0,
      monthlySpentUSD: 0,
    }).valid).toBe(false);
    expect(evaluateTransferLimits(1, limits, {
      treasuryBalanceUSD: 10000,
      dailySpentUSD: Number.NaN,
      monthlySpentUSD: 0,
    }).valid).toBe(false);
  });
});
