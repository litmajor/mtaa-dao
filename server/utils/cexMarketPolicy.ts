const CELO_SYMBOLS = new Set(['CELO', 'CGLD']);
const EXCLUDED_CEX_PAIRS = new Set(['CCOP/USD']);

export function isCeloPair(symbol: string): boolean {
  const [base, quote] = symbol.trim().toUpperCase().split('/');
  const baseAsset = base?.split(':')[0] ?? '';
  const quoteAsset = quote?.split(':')[0] ?? '';

  return CELO_SYMBOLS.has(baseAsset) || CELO_SYMBOLS.has(quoteAsset);
}

export function isExcludedCexPair(symbol: string): boolean {
  const normalized = symbol.trim().toUpperCase();
  return isCeloPair(normalized) || EXCLUDED_CEX_PAIRS.has(normalized);
}
