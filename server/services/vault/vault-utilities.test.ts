import { describe, expect, it, vi } from 'vitest';

vi.mock('../priceOracle', () => ({
  priceOracle: {
    getValuationPrice: vi.fn(),
  },
}));

import { VaultUtilities } from './vault-utilities';

describe('VaultUtilities fallback prices', () => {
  const utilities = new VaultUtilities();

  it.each(['cUSD', 'CUSD', 'USDm'])(
    'does not assume a $1 peg for %s',
    (symbol) => {
      expect(utilities.getFallbackPrice(symbol)).toBeUndefined();
    }
  );
});
