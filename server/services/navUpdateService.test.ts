import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findVault: vi.fn(),
  findHoldings: vi.fn(),
  update: vi.fn(),
  getValuationPrices: vi.fn(),
  log: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../db', () => ({
  db: {
    query: {
      vaults: { findFirst: mocks.findVault },
      vaultTokenHoldings: { findMany: mocks.findHoldings },
    },
    transaction: vi.fn(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({ update: mocks.update })
    ),
  },
}));
vi.mock('./priceOracle', () => ({
  priceOracle: { getValuationPrices: mocks.getValuationPrices },
}));
vi.mock('../utils/logger', () => ({
  Logger: {
    getLogger: () => ({ info: mocks.log, warn: mocks.warn, error: mocks.error }),
  },
}));

import { NAVUpdateService } from './navUpdateService';

describe('NAV update exact valuation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findVault.mockResolvedValue({
      id: 'vault-1',
      totalValueLocked: '0',
    });
    mocks.findHoldings.mockResolvedValue([{
      id: 'holding-1',
      tokenSymbol: 'CUSD',
      balance: '3',
    }]);
    mocks.getValuationPrices.mockResolvedValue(new Map([[
      'CUSD',
      {
        priceUsd: 0.9998,
        priceUsdExact: '0.999800000000000001',
        haircutPriceUsd: 0.9998,
        haircutPriceUsdExact: '0.999800000000000001',
      },
    ]]));
    mocks.update.mockImplementation(() => ({
      set: vi.fn(() => ({ where: vi.fn().mockResolvedValue(undefined) })),
    }));
  });

  it('uses exact price and balance products for holding values and total NAV', async () => {
    const service = new NAVUpdateService();

    await service.updateVaultNAV('vault-1');

    expect(mocks.update).toHaveBeenCalledTimes(2);
    const holdingUpdate = mocks.update.mock.results[0].value.set;
    const vaultUpdate = mocks.update.mock.results[1].value.set;
    expect(holdingUpdate).toHaveBeenCalledWith(expect.objectContaining({
      valueUSD: '2.9994',
    }));
    expect(vaultUpdate).toHaveBeenCalledWith(expect.objectContaining({
      totalValueLocked: '2.9994',
    }));
  });

  it('rejects a valuation whose exact decimal does not match the compatibility number', async () => {
    mocks.getValuationPrices.mockResolvedValue(new Map([[
      'CUSD',
      {
        priceUsd: 1,
        priceUsdExact: '0.999800000000000001',
        haircutPriceUsd: 1,
        haircutPriceUsdExact: '0.999800000000000001',
      },
    ]]));
    const service = new NAVUpdateService();

    await expect(service.updateVaultNAV('vault-1')).rejects.toThrow(
      'Exact valuation price is invalid for CUSD',
    );
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
