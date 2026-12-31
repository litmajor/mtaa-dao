interface DecimalValue {
  coefficient: bigint;
  scale: number;
}

function parseDecimal(value: string): DecimalValue {
  const match = /^(-?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) {
    throw new Error(`Invalid plain decimal value: ${value}`);
  }
  const [, sign, wholeText, fractionText = '', exponentText = '0'] = match;
  if (!wholeText && !fractionText) throw new Error(`Invalid plain decimal value: ${value}`);
  const whole = wholeText || '0';
  const fraction = fractionText;
  const exponent = Number(exponentText);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 100) {
    throw new Error(`Unsupported decimal exponent: ${exponentText}`);
  }
  const digits = `${whole}${fraction}`;
  const initialScale = fraction.length - exponent;
  if (digits.length > 100 || Math.abs(initialScale) > 100) {
    throw new Error('Decimal value exceeds the supported precision');
  }
  const coefficient = BigInt(digits) * (sign === '-' ? -1n : 1n);
  return initialScale < 0
    ? { coefficient: coefficient * pow10(-initialScale), scale: 0 }
    : { coefficient, scale: initialScale };
}

function pow10(scale: number): bigint {
  if (!Number.isInteger(scale) || scale < 0 || scale > 100) {
    throw new Error(`Unsupported decimal scale: ${scale}`);
  }
  return 10n ** BigInt(scale);
}

function formatDecimal(coefficient: bigint, scale: number): string {
  const negative = coefficient < 0n;
  const absolute = negative ? -coefficient : coefficient;
  const digits = absolute.toString().padStart(scale + 1, '0');
  const whole = scale ? digits.slice(0, -scale) : digits;
  const fraction = scale ? digits.slice(-scale).replace(/0+$/, '') : '';
  const body = fraction ? `${whole}.${fraction}` : whole;
  return negative && absolute !== 0n ? `-${body}` : body;
}

export function normalizeDecimalString(value: string): string {
  const parsed = parseDecimal(value);
  return formatDecimal(parsed.coefficient, parsed.scale);
}

export function multiplyDecimalStrings(left: string, right: string): string {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  return formatDecimal(
    leftValue.coefficient * rightValue.coefficient,
    leftValue.scale + rightValue.scale,
  );
}

export function addDecimalStrings(left: string, right: string): string {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  const scale = Math.max(leftValue.scale, rightValue.scale);
  const leftCoefficient = leftValue.coefficient * pow10(scale - leftValue.scale);
  const rightCoefficient = rightValue.coefficient * pow10(scale - rightValue.scale);
  return formatDecimal(leftCoefficient + rightCoefficient, scale);
}

export function compareDecimalStrings(left: string, right: string): number {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  const scale = Math.max(leftValue.scale, rightValue.scale);
  const leftCoefficient = leftValue.coefficient * pow10(scale - leftValue.scale);
  const rightCoefficient = rightValue.coefficient * pow10(scale - rightValue.scale);
  return leftCoefficient < rightCoefficient ? -1 : leftCoefficient > rightCoefficient ? 1 : 0;
}

export function multiplyDecimalStringsAtScale(
  left: string,
  right: string,
  resultScale: number,
): string {
  const leftValue = parseDecimal(left);
  const rightValue = parseDecimal(right);
  const product = leftValue.coefficient * rightValue.coefficient;
  const productScale = leftValue.scale + rightValue.scale;
  if (productScale <= resultScale) {
    return formatDecimal(product * pow10(resultScale - productScale), resultScale);
  }

  const divisor = pow10(productScale - resultScale);
  const absolute = product < 0n ? -product : product;
  let rounded = absolute / divisor;
  if ((absolute % divisor) * 2n >= divisor) rounded += 1n;
  return formatDecimal(product < 0n ? -rounded : rounded, resultScale);
}

export function decimalToScaledInteger(value: string, resultScale: number): bigint {
  const parsed = parseDecimal(value);
  if (parsed.scale <= resultScale) {
    return parsed.coefficient * pow10(resultScale - parsed.scale);
  }
  const divisor = pow10(parsed.scale - resultScale);
  return parsed.coefficient / divisor;
}

export function applyPercentDiscount(value: string, percent: number): string {
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    throw new Error(`Invalid discount percentage: ${percent}`);
  }
  const parsedValue = parseDecimal(value);
  const parsedPercent = parseDecimal(String(percent));
  const percentScale = Math.max(2, parsedPercent.scale);
  const scaledPercent = parsedPercent.coefficient * pow10(percentScale - parsedPercent.scale);
  const hundred = 100n * pow10(percentScale);
  const factor = hundred - scaledPercent;
  return formatDecimal(
    parsedValue.coefficient * factor,
    parsedValue.scale + percentScale + 2,
  );
}

export function decimalStringToFiniteNumber(value: string): number | null {
  let normalized: string;
  try {
    normalized = normalizeDecimalString(value);
  } catch {
    return null;
  }
  const result = Number(normalized);
  return Number.isFinite(result) ? result : null;
}
