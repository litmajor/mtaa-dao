/**
 * Shared phone number normalization utilities.
 * Supports Kenyan local formats (07XXXXXXXX, 01XXXXXXXX including 011/010)
 * as well as E.164 (+2547..., +2541...) and unprefixed 254... formats.
 */

/**
 * Normalize a phone number string into E.164 format.
 * Examples (Kenya):
 * - "0712345678"      -> "+254712345678"
 * - "0112345678"      -> "+254112345678"
 * - "254712345678"    -> "+254712345678"
 * - "254112345678"    -> "+254112345678"
 * - "+2540712345678"  -> "+254712345678"
 * - "+2540112345678"  -> "+254112345678"
 */
export function normalizePhoneNumber(raw: string, defaultCountryCode = '+254'): string {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return '';

  // Handle +25407... or +25401... where user kept leading 0 after country code
  if (/^\+2540[17]\d{8}$/.test(cleaned)) {
    return `+254${cleaned.slice(5)}`;
  }

  // Handle generic +<countryCode>0... for Kenyan +254
  if (defaultCountryCode === '+254') {
    // 07XXXXXXXX or 01XXXXXXXX (covers 011..., 010..., etc.)
    if (/^0[17]\d{8}$/.test(cleaned)) {
      return `+254${cleaned.slice(1)}`;
    }
    // 2547XXXXXXXX or 2541XXXXXXXX without leading +
    if (/^254[17]\d{8}$/.test(cleaned)) {
      return `+${cleaned}`;
    }
    // 25407XXXXXXXX or 25401XXXXXXXX without leading +
    if (/^2540[17]\d{8}$/.test(cleaned)) {
      return `+254${cleaned.slice(5)}`;
    }
    // 9-digit local without leading 0 (e.g., 712345678 or 112345678)
    if (/^[17]\d{8}$/.test(cleaned)) {
      return `+254${cleaned}`;
    }
  }

  if (cleaned.startsWith('+')) {
    return cleaned;
  }

  // Fallback for other E.164 numbers missing '+'
  if (/^[1-9]\d{7,14}$/.test(cleaned)) {
    return `+${cleaned}`;
  }

  return cleaned;
}

/**
 * Determine whether an email-or-phone input looks like a phone number
 * (including local 07..., 011..., 254..., or +254... formats).
 */
export function isPhoneNumberInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('@')) return false;
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  return (
    /^\+[1-9]\d{6,14}$/.test(cleaned) ||
    /^0[17]\d{8}$/.test(cleaned) ||
    /^2540?[17]\d{8}$/.test(cleaned) ||
    /^[17]\d{8}$/.test(cleaned)
  );
}
