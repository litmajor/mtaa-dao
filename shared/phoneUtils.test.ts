import { describe, expect, it } from 'vitest';
import { isPhoneNumberInput, normalizePhoneNumber } from './phoneUtils';

describe('Kenyan phone normalization', () => {
  it('normalizes 07... and 011.../010... local numbers to +254 E.164', () => {
    expect(normalizePhoneNumber('0712345678')).toBe('+254712345678');
    expect(normalizePhoneNumber('0112345678')).toBe('+254112345678');
    expect(normalizePhoneNumber('0102345678')).toBe('+254102345678');
    expect(normalizePhoneNumber('0712 345 678')).toBe('+254712345678');
  });

  it('normalizes 254..., +254..., and +2540... numbers consistently', () => {
    expect(normalizePhoneNumber('+254712345678')).toBe('+254712345678');
    expect(normalizePhoneNumber('+254112345678')).toBe('+254112345678');
    expect(normalizePhoneNumber('254712345678')).toBe('+254712345678');
    expect(normalizePhoneNumber('254112345678')).toBe('+254112345678');
    expect(normalizePhoneNumber('+2540712345678')).toBe('+254712345678');
    expect(normalizePhoneNumber('+2540112345678')).toBe('+254112345678');
  });

  it('distinguishes phone inputs from emails', () => {
    expect(isPhoneNumberInput('0712345678')).toBe(true);
    expect(isPhoneNumberInput('0112345678')).toBe(true);
    expect(isPhoneNumberInput('+254712345678')).toBe(true);
    expect(isPhoneNumberInput('254112345678')).toBe(true);
    expect(isPhoneNumberInput('user@example.com')).toBe(false);
  });
});
