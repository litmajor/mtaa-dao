import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const executeSwap = vi.fn();
const executeMultipleSwaps = vi.fn();
const clearCacheHandler = vi.fn((_req: any, res: any) => res.json({ cleared: true }));

vi.mock('../services/dexRoutingService', () => ({
  dexService: new Proxy({}, {
    get: (_t, k) => (k === 'executeSwap' ? executeSwap : k === 'executeMultipleSwaps' ? executeMultipleSwaps : vi.fn()),
  }),
}));
vi.mock('../api/dex-screener', () => ({
  getDexHealth: (_q: any, r: any) => r.json({ ok: true }),
  searchPairs: vi.fn(), getPairDetails: vi.fn(), getTokenPairs: vi.fn(), getTrendingPairs: vi.fn(),
  syncSymbolUniverse: vi.fn(),
  clearCache: clearCacheHandler,
  getCacheStats: (_q: any, r: any) => r.json({ stats: true }),
}));
vi.mock('../services/priceOracle', () => ({ priceOracle: {} }));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }, default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

// Signed in only when the test says so; role comes from a header.
vi.mock('../auth', () => ({
  isAuthenticated: (req: any, res: any, next: any) => {
    if (req.headers['x-test-user'] !== '1') return res.status(401).json({ error: 'unauthenticated' });
    req.user = { userId: 'u1' };
    next();
  },
}));
vi.mock('../middleware/rbac', () => ({
  requireRole: (...roles: string[]) => (req: any, res: any, next: any) =>
    roles.includes(req.headers['x-test-role'] as string) ? next() : res.status(403).json({ error: 'forbidden' }),
}));

const batch = { swaps: [{ fromAsset: 'CELO', toAsset: 'cUSD', amount: 1, recipientAddress: '0x000000000000000000000000000000000000dEaD' }] };

async function app() {
  const { default: router } = await import('../routes/v1/yuki/dex');
  const a = express();
  a.use(express.json());
  a.use('/dex', router);
  return a;
}

describe('YUKI DEX execution routes', () => {
  beforeEach(() => { executeSwap.mockClear(); executeMultipleSwaps.mockClear(); clearCacheHandler.mockClear(); });

  it('rejects anonymous batch and single swaps with 401 and never reaches the executor', async () => {
    const a = await app();
    expect((await request(a).post('/dex/swap/batch').send(batch)).status).toBe(401);
    expect((await request(a).post('/dex/swap').send({ fromAsset: 'CELO', toAsset: 'cUSD', amountIn: 1 })).status).toBe(401);
    expect(executeMultipleSwaps).not.toHaveBeenCalled();
    expect(executeSwap).not.toHaveBeenCalled();
  });

  it('refuses signed-in callers too: being authenticated does not authorise spending', async () => {
    const a = await app();
    const r1 = await request(a).post('/dex/swap/batch').set('x-test-user', '1').set('x-test-role', 'super_admin').send(batch);
    const r2 = await request(a).post('/dex/swap').set('x-test-user', '1').set('x-test-role', 'super_admin').send({ fromAsset: 'CELO', toAsset: 'cUSD', amountIn: 1 });
    expect(r1.status).toBe(403);
    expect(r1.body.code).toBe('ROUTE_DISABLED');
    expect(r2.status).toBe(403);
    expect(executeMultipleSwaps).not.toHaveBeenCalled();
    expect(executeSwap).not.toHaveBeenCalled();
  });

  it('limits cache inspection and clearing to super_admin', async () => {
    const a = await app();
    expect((await request(a).delete('/dex/cache')).status).toBe(401);
    expect((await request(a).delete('/dex/cache').set('x-test-user', '1').set('x-test-role', 'user')).status).toBe(403);
    expect((await request(a).get('/dex/cache').set('x-test-user', '1').set('x-test-role', 'user')).status).toBe(403);
    expect(clearCacheHandler).not.toHaveBeenCalled();
    expect((await request(a).delete('/dex/cache').set('x-test-user', '1').set('x-test-role', 'super_admin')).status).toBe(200);
  });

  it('keeps read-only endpoints public', async () => {
    const a = await app();
    expect((await request(a).get('/dex/health')).status).toBe(200);
  });
});
