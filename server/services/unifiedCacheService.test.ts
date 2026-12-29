import { beforeEach, describe, expect, it, vi } from 'vitest';

const { redis } = vi.hoisted(() => ({
  redis: {
    isReady: true,
    get: vi.fn(),
    setEx: vi.fn(),
  },
}));

vi.mock('../config/redisConnectionManager', () => ({
  getRedisInstance: () => redis,
  getRedisInstanceAsync: vi.fn(),
  REDIS_COMMAND_TIMEOUT_MS: 1500,
}));

vi.mock('../utils/logger', () => ({
  Logger: {
    getLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
  },
}));

import { UnifiedCacheService } from './unifiedCacheService';

describe('UnifiedCacheService Redis fallback', () => {
  beforeEach(() => {
    redis.get.mockReset();
    redis.setEx.mockReset().mockResolvedValue('OK');
    redis.isReady = true;
  });

  it('uses the in-memory fresh cache after a Redis timeout without retrying Redis', async () => {
    redis.get.mockRejectedValueOnce(
      new Error('Redis command get timed out after 1500ms (ETIMEDOUT)')
    );
    const fetcher = vi.fn().mockResolvedValue([
      { timestamp: 1000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
    ]);
    const cache = new UnifiedCacheService();

    const first = await cache.getOrFetchCandles('BTC/USDT', '1h', 24, 'binance', fetcher);
    const second = await cache.getOrFetchCandles('BTC/USDT', '1h', 24, 'binance', fetcher);

    expect(first.source).toBe('fresh');
    expect(second.source).toBe('cache');
    expect(second.data).toEqual(first.data);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(redis.get).toHaveBeenCalledTimes(1);
  });
});
