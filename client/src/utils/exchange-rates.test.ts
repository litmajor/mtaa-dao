import { describe, expect, it } from 'vitest';
import { resolveUnitsPerUsd } from './exchange-rates';

describe('resolveUnitsPerUsd', () => {
  it('keeps cUSD unavailable when the oracle rate is null', () => {
    expect(resolveUnitsPerUsd({ cUSD: null }, {}, 'cUSD')).toBeNull();
  });

  it('inverts the verified USD-per-cUSD rate', () => {
    expect(resolveUnitsPerUsd({ cUSD: 0.98 }, { cUSD: { rate: 0.98, kind: 'usd_per_token' } }, 'cUSD')).toBeCloseTo(
      1 / 0.98
    );
  });
});
