import { describe, expect, it } from 'vitest';
import { ExternalAPITracker } from '../externalAPITracker';
import { metricsCollector } from '../../monitoring/metricsCollector';

function metricValue(metrics: string, name: string, provider: string): number {
  const escapedProvider = provider.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = metrics.match(
    new RegExp(`^${name}\\{provider="${escapedProvider}"\\} (\\d+)$`, 'm')
  );
  return match ? Number(match[1]) : 0;
}

describe('ExternalAPITracker metrics', () => {
  it('records provider calls and failures in metrics', () => {
    const before = metricsCollector.getPrometheusMetrics();
    const tracker = new ExternalAPITracker();

    tracker.recordCall({
      timestamp: new Date().toISOString(),
      type: 'coingecko',
      service: 'coingecko',
      endpoint: '/simple/price',
      method: 'GET',
      statusCode: 429,
      duration: 125,
      error: 'rate limited',
    });

    const after = metricsCollector.getPrometheusMetrics();
    expect(metricValue(after, 'external_api_requests_total', 'coingecko')).toBe(
      metricValue(before, 'external_api_requests_total', 'coingecko') + 1
    );
    expect(metricValue(after, 'external_api_errors_total', 'coingecko')).toBe(
      metricValue(before, 'external_api_errors_total', 'coingecko') + 1
    );
  });

  it('exposes Redis memory and eviction policy gauges', () => {
    metricsCollector.reportRedisMemory(true, 1024, 4096, 'allkeys-lru');

    const metrics = metricsCollector.getPrometheusMetrics();
    expect(metrics).toContain('redis_connected 1');
    expect(metrics).toContain('redis_memory_used_bytes 1024');
    expect(metrics).toContain('redis_memory_max_bytes 4096');
    expect(metrics).toContain('redis_eviction_policy_noeviction 0');
  });
});
