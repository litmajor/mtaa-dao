import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/redis', () => ({
  redis: {
    setnx: vi.fn().mockResolvedValue(true),
    del: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(true),
  },
}));

vi.mock('../core/agents/gateway/service', () => ({
  getGatewayAgentService: () => ({
    isHealthy: () => true,
    requestPrices: vi.fn().mockResolvedValue({ payload: { data: [] } }),
  }),
}));

vi.mock('../services/ccxtService', () => ({
  ccxtService: {
    getTickerFromExchange: vi.fn().mockResolvedValue(null),
    getBestPrice: vi.fn().mockResolvedValue({
      best: { last: 42, volume: 99, timestamp: Date.now() },
    }),
  },
}));

vi.mock('../services/dexscreenerClient', () => ({
  dexscreenerClient: {
    getTokenPairsOnChain: vi.fn().mockResolvedValue([
      { priceUsd: '7.5', liquidity: { usd: 1000 }, volume: { h24: 600 }, priceChange: { h24: 1.2 } },
    ]),
  },
}));

vi.mock('../services/tokenRegistry', async () => {
  const actual = await vi.importActual<typeof import('../services/tokenRegistry')>('../services/tokenRegistry');
  return {
    ...actual,
    tokenRegistry: {
      getAllTokens: () => [
        { symbol: 'BTC', address: '0x1', chain: 'celo', name: 'Bitcoin', decimals: 18, category: 'native' },
      ],
    },
  };
});

import { PriceOracleService } from '../services/priceOracle';
import { dexscreenerClient } from '../services/dexscreenerClient';

const dex = dexscreenerClient as unknown as { getTokenPairsOnChain: ReturnType<typeof vi.fn> };
const CUSD = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const CELO_USDC = '0xceba9300f2b948710d2653dd7b07f33a8b32118c';
const CELO_TOKEN = '0x471EcE3750Da237f93B8E339c536989b8978a438';

const pair = (base: string, quote: string, priceUsd: string, priceNative: string, liq = 100_000) => ({
  chainId: 'celo', pairAddress: '0xpair' + base.slice(2, 8), dexId: 'uniswap',
  baseToken: { address: base, symbol: 'B' }, quoteToken: { address: quote, symbol: 'Q' },
  priceUsd, priceNative, liquidity: { usd: liq },
});
const geckoOk = (usd = 1.0, ageSec = 5) =>
  vi.fn().mockResolvedValue({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ 'celo-dollar': { usd, last_updated_at: Math.floor(Date.now() / 1000) - ageSec } }),
  });

function oracle() {
  const o = new PriceOracleService();
  (o as any).valuationAllowlist.set('CUSD', { coingeckoId: 'celo-dollar', assetClass: 'stable', maxDeviationPct: 0.75, haircutPct: 0, chain: 'celo', contractAddress: CUSD });
  return o;
}
const row = (d: any, source: string) => d.sources.find((s: any) => s.source === source);

describe('valuation manipulation: what a thin or controlled market can and cannot do', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.VALUATION_DEX_ACCEPT_QUOTE_SIDE;
    vi.stubGlobal('fetch', geckoOk(1.0));
  });

  const dexRow = (d: any) => row(d, 'dexscreener');

  it('a pool below the liquidity floor cannot set the price, however extreme its quote', async () => {
    // an attacker seeds a tiny pool and trades it to a 5x price
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CUSD, CELO_USDC, '5.0', '5.0', 1_000)]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(dexRow(d).countsTowardQuorum).toBe(false);
    expect(d.sourcesInAgreement).toBeLessThan(2);
    expect(d.wouldPass).toBe(false);
  });

  it('a deep pool pushed away from the reference is an outlier, so the valuation fails closed', async () => {
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CUSD, CELO_USDC, '1.20', '1.20', 500_000)]); // +20%
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(d.sourcesInAgreement).toBeLessThan(2);
    expect(d.wouldPass).toBe(false);
  });

  it('in-band market quotes without a trusted source remain unavailable', async () => {
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CUSD, CELO_USDC, '1.004', '1.004', 500_000)]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(d.sourcesInAgreement).toBe(2);
    expect(d.hasTrustedSource).toBe(false);
    expect(d.wouldPass).toBe(false);
  });

  it('many pools from one provider are one vote, not many', async () => {
    dex.getTokenPairsOnChain.mockResolvedValue([
      pair(CUSD, CELO_USDC, '1.0', '1.0', 500_000),
      { ...pair(CUSD, CELO_TOKEN, '1.0', '1.0', 400_000), pairAddress: '0xother1' },
      { ...pair(CUSD, CELO_TOKEN, '1.0', '1.0', 300_000), pairAddress: '0xother2' },
    ]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    const providers = new Set(d.sources.filter((s: any) => s.countsTowardQuorum).map((s: any) => s.source));
    expect(d.sourcesInAgreement).toBe(providers.size);
    expect(d.sourcesInAgreement).toBeLessThanOrEqual(2);
  });

  it('with the reference down, one controlled pool alone never forms a quorum', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500, headers: { get: () => null } }));
    dex.getTokenPairsOnChain.mockResolvedValue([pair(CUSD, CELO_USDC, '1.0', '1.0', 900_000)]);
    const d: any = await oracle().diagnoseValuation('CUSD');
    expect(d.sourcesInAgreement).toBeLessThan(d.requiredSources);
    expect(d.wouldPass).toBe(false);
  });

  it('an internally issued token is not valued at all unless it is deliberately allowlisted', async () => {
    dex.getTokenPairsOnChain.mockResolvedValue([pair('0xdeadbeef00000000000000000000000000000001', CELO_USDC, '9.0', '9.0', 900_000)]);
    const d: any = await oracle().diagnoseValuation('MTAA');
    expect(d.allowlisted).toBe(false);
    expect(d.wouldPass).toBeFalsy(); // not valued: no sources are even consulted
    expect(d.sources).toBeUndefined();
  });
});
