import { describe, expect, it, vi } from 'vitest';

const { poolQueryMock } = vi.hoisted(() => ({
  poolQueryMock: vi.fn(),
}));

vi.mock('../db', () => ({
  pool: { query: poolQueryMock },
}));

vi.mock('./priceOracle', () => ({
  priceOracle: { getPrice: vi.fn() },
}));

vi.mock('./orderRouter', () => ({
  orderRouter: { placeOrder: vi.fn() },
}));

vi.mock('./unifiedStatsUpdater', () => ({
  unifiedStatsUpdater: { emitTradeEvent: vi.fn() },
}));

vi.mock('../utils/logger', () => ({
  Logger: {
    getLogger: () => ({
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    }),
  },
}));

describe('AdvancedOrderMonitor', () => {
  it('skips a tick while a previous order query is still running', async () => {
    let resolveQuery!: (result: { rows: never[] }) => void;
    poolQueryMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveQuery = resolve; })
    );
    poolQueryMock.mockResolvedValueOnce({ rows: [] });

    const { AdvancedOrderMonitor } = await import('./advancedOrderMonitor');
    const monitor = new AdvancedOrderMonitor();
    const processOrders = (
      monitor as unknown as { processOrders: () => Promise<void> }
    ).processOrders;

    const firstTick = processOrders.call(monitor);
    await Promise.resolve();
    await processOrders.call(monitor);
    expect(poolQueryMock).toHaveBeenCalledOnce();

    resolveQuery({ rows: [] });
    await firstTick;
    await processOrders.call(monitor);
    expect(poolQueryMock).toHaveBeenCalledTimes(2);
  });
});
