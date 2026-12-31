export interface OracleSourceMeta {
  rate: number | null;
  kind?: 'stable_peg' | 'fiat_per_usd' | 'usd_per_token';
  source?: string;
  confidence?: string;
  availability?: 'available' | 'unavailable';
  error?: string;
  frozen?: boolean;
  asOf?: string;
}

const USD_PEGGED_CODES = new Set(['USDC', 'USDT', 'DAI', 'BUSD']);

export function resolveUnitsPerUsd(
  rawRates: Record<string, number | null | { rate?: number }>,
  sources: Record<string, OracleSourceMeta>,
  code: string
): number | null {
  const normalizedCode = code.toUpperCase();
  const sourceMeta = sources[code] ?? sources[normalizedCode];
  const candidate = rawRates[code] ?? rawRates[normalizedCode];
  const num =
    typeof candidate === 'number'
      ? candidate
      : candidate && typeof candidate === 'object' && typeof candidate.rate === 'number'
        ? candidate.rate
        : NaN;

  if (normalizedCode === 'CUSD') {
    if (!Number.isFinite(num) || num <= 0) return null;
    return 1 / num;
  }

  if (USD_PEGGED_CODES.has(normalizedCode)) {
    return Number.isFinite(num) && num > 0 ? num : 1.0;
  }

  if (!Number.isFinite(num) || num <= 0) return null;

  // USD-per-token quotes invert to units per USD.
  if (sourceMeta?.kind === 'usd_per_token' || normalizedCode === 'CELO') {
    return 1 / num;
  }
  return num;
}
