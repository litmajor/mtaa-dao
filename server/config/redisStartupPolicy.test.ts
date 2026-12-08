import { describe, expect, it } from 'vitest';
import { redisUnavailableIsFatal } from './redisStartupPolicy';

describe('Redis startup policy', () => {
  it('requires Redis for production deployments, including deployment-mode overrides', () => {
    expect(redisUnavailableIsFatal({ nodeEnv: 'production' })).toBe(true);
    expect(redisUnavailableIsFatal({ nodeEnv: 'development', deploymentEnv: 'production' })).toBe(true);
  });

  it('preserves the development fallback when Redis is unavailable', () => {
    expect(redisUnavailableIsFatal({ nodeEnv: 'development' })).toBe(false);
  });
});
