import { describe, expect, it, vi } from 'vitest';
import { GatewayAgent } from '../core/agents/gateway';
import { BaseAdapter } from '../core/agents/gateway/adapters/base-adapter';
import type {
  AdapterResponse,
  BaseAdapterConfig,
  GatewayConfig,
  GatewayMessage,
  NormalizedData,
} from '../core/agents/gateway/types';

class TestAdapter extends BaseAdapter {
  constructor(
    config: BaseAdapterConfig,
    private readonly supportedTypes: string[],
    private readonly fetchMock: ReturnType<typeof vi.fn>,
  ) {
    super(config.name, config);
  }

  supportsDataType(dataType: string): boolean {
    return this.supportedTypes.includes(dataType);
  }

  async fetch(
    _dataType: string,
    _params: any,
  ): Promise<AdapterResponse<NormalizedData | NormalizedData[]>> {
    this.fetchMock(_dataType, _params);
    return {
      success: true,
      data: [{
        id: 'test:BTC',
        source: 'test',
        timestamp: new Date().toISOString(),
        dataType: 'price',
        asset: { symbol: 'BTC', chain: 'multi', address: 'bitcoin' },
        value: 100,
      }],
      timestamp: new Date(),
      latencyMs: 1,
    };
  }
}

const gatewayConfig: GatewayConfig = {
  enabled: true,
  adapters: {},
  cache: { enabled: false },
  circuitBreaker: { failureThreshold: 2, successThreshold: 1, timeout: 1000 },
  priorityOrder: ['unsupported', 'supported'],
  fallbackOrder: [],
  maxConcurrentRequests: 10,
  requestTimeout: 1000,
  enableMetrics: false,
  metricsInterval: 60_000,
};

describe('Gateway adapter dispatch', () => {
  it('skips unsupported adapters and supplies both singular and plural price parameters', async () => {
    const unsupportedFetch = vi.fn();
    const supportedFetch = vi.fn();
    const agent = new GatewayAgent(gatewayConfig);

    await agent.initialize(new Map([
      ['unsupported', new TestAdapter({ name: 'unsupported' }, [], unsupportedFetch)],
      ['supported', new TestAdapter({ name: 'supported' }, ['price'], supportedFetch)],
    ]));

    const request: GatewayMessage = {
      type: 'gateway:price_request',
      from: 'test',
      timestamp: new Date(),
      payload: { symbols: ['BTC'], requestId: 'req:price:1' },
    };
    const response = await agent.handleMessage(request);

    expect(unsupportedFetch).not.toHaveBeenCalled();
    expect(supportedFetch).toHaveBeenCalledWith(
      'price',
      expect.objectContaining({ symbol: 'BTC', symbols: ['BTC'] }),
    );
    expect(response?.payload?.requestId).toBe('req:price:1');
  });
});
