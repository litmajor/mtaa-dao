import { describe, expect, it } from 'vitest';
import {
  addDecimalStrings,
  applyPercentDiscount,
  decimalToScaledInteger,
  multiplyDecimalStrings,
  multiplyDecimalStringsAtScale,
} from './exactDecimal';

describe('exact decimal arithmetic', () => {
  it('multiplies and aggregates decimal strings without binary floating-point loss', () => {
    const first = multiplyDecimalStrings('3', '0.999800000000000001');
    const second = multiplyDecimalStrings('2', '0.999800000000000001');

    expect(first).toBe('2.999400000000000003');
    expect(addDecimalStrings(first, second)).toBe('4.999000000000000005');
  });

  it('rounds USD persistence values at the requested scale using half-up rounding', () => {
    expect(multiplyDecimalStringsAtScale('10', '0.999800019', 8)).toBe('9.99800019');
    expect(multiplyDecimalStringsAtScale('1', '1.000000005', 8)).toBe('1.00000001');
  });

  it('applies discounts exactly and scales fixed-point prices without intermediate float rounding', () => {
    expect(applyPercentDiscount('0.999800000000000001', 2.5)).toBe('0.974805000000000000975');
    expect(decimalToScaledInteger('0.123456789012345678', 18)).toBe(123456789012345678n);
  });
});
