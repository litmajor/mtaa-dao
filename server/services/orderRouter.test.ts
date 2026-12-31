import { beforeEach, describe, expect, it, vi } from 'vitest';

const orderRouterMocks = vi.hoisted(() => ({
  getTickerFromExchange: vi.fn(),
  getSwapQuote: vi.fn(),
}));

vi.mock('./ccxtService', () => ({
  ccxtService: {
    getTickerFromExchange: orderRouterMocks.getTickerFromExchange,
  },
}));

vi.mock('./dexRoutingService', () => ({
  dexService: {
    getSwapQuote: orderRouterMocks.getSwapQuote,
  },
}));

vi.mock('./tokenService', () => ({ tokenService: {} }));
vi.mock('./executionEvents', () => ({ publishExecutionEvent: vi.fn() }));
vi.mock('./redis', () => ({ redis: { get: vi.fn().mockResolvedValue(null) } }));
vi.mock('../utils/logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { orderRouter } from './orderRouter';

describe('OrderRouter cUSD normalization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips DEX quotes when a current cUSD/USD price is unavailable', async () => {
    orderRouterMocks.getTickerFromExchange.mockResolvedValue(null);

    await expect(orderRouter['getDEXPrice']('BTC', 1, 'buy')).resolves.toBeNull();

    expect(orderRouterMocks.getTickerFromExchange).toHaveBeenCalledWith('coinbase', 'CUSD/USD');
    expect(orderRouterMocks.getSwapQuote).not.toHaveBeenCalled();
  });

  it('skips DEX quotes when the exchange returns an invalid cUSD/USD price', async () => {
    orderRouterMocks.getTickerFromExchange.mockResolvedValue({ last: 0 });

    await expect(orderRouter['getDEXPrice']('BTC', 1, 'buy')).resolves.toBeNull();

    expect(orderRouterMocks.getSwapQuote).not.toHaveBeenCalled();
  });
});
