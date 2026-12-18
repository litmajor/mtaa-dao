import { describe, it, expect, vi } from 'vitest';

// Minimal in-memory redis with an atomic setnx, like SET NX.
const store = new Map<string, string>();
vi.mock('../services/redis', () => ({
  redis: {
    set: async (k: string, v: string) => { store.set(k, v); },
    // Read first, then yield: every concurrent caller sees the value before any delete runs.
    get: async (k: string) => { const v = store.get(k) ?? null; await new Promise((r) => setTimeout(r, 5)); return v; },
    del: async (k: string) => { store.delete(k); },
    setnx: async (k: string, v: string) => { if (store.has(k)) return false; store.set(k, v); return true; },
  },
}));
vi.mock('../utils/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { pendingActionService } from '../services/pendingActionService';

describe('pending action tokens are single-use under concurrency', () => {
  it('lets exactly one of many simultaneous confirmations claim the action', async () => {
    const created: any = await pendingActionService.createPendingAction({ userId: 'u1', daoId: 'd1', actionType: 'cast_vote', payload: { v: 1 } });
    const token = created?.token ?? created;
    const results = await Promise.all(Array.from({ length: 10 }, () => pendingActionService.consumePendingAction(token)));
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('a consumed token cannot be claimed again', async () => {
    const created: any = await pendingActionService.createPendingAction({ userId: 'u1', daoId: 'd1', actionType: 'cast_vote', payload: {} });
    const token = created?.token ?? created;
    expect(await pendingActionService.consumePendingAction(token)).not.toBeNull();
    expect(await pendingActionService.consumePendingAction(token)).toBeNull();
  });
});
