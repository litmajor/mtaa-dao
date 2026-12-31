import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../storage', () => ({ db: {} }));
vi.mock('../services/kycService', () => ({
  KYC_TIERS: {},
  kycService: { getCurrentTier: vi.fn() },
}));
vi.mock('../services/exchangeRateService', () => ({
  exchangeRateService: { getUSDtoKESRate: vi.fn() },
}));

import { kycService } from '../services/kycService';
import { P2PTransferError, P2PTransferService } from '../services/p2pTransferService';
import { TransactionLimitService } from '../services/transactionLimitService';

function makeExecutor(dailyUsed: string, monthlyUsed: string) {
  const existingRow = {
    dailyTotalVolume: '0',
    lastResetDaily: new Date(),
    lastResetMonthly: new Date(),
  };
  const existingQuery = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([existingRow]),
  };
  const dailyQuery = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue([{ dailyTotalVolume: dailyUsed }]),
  };
  const monthlyQuery = {
    from: vi.fn().mockReturnThis(),
    where: vi.fn().mockResolvedValue([{ monthlyTotalVolume: monthlyUsed }]),
  };
  const queries = [existingQuery, dailyQuery, monthlyQuery];

  return {
    select: vi.fn(() => queries.shift()),
  } as never;
}

describe('TransactionLimitService monthly usage', () => {
  beforeEach(() => {
    vi.mocked(kycService.getCurrentTier).mockImplementation(async () => ({
      tier: 'basic',
      dailyLimit: 100,
      monthlyLimit: 100,
    } as never));
  });

  it('rejects a transfer that would exceed usage accumulated earlier in the month', async () => {
    const service = new TransactionLimitService();
    const result = await service.canTransact('sender-1', 1, 'p2p_send', makeExecutor('0', '100'));

    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('Monthly limit exceeded');
    expect(result.monthlyUsed).toBe(100);
  });

  it('allows a transfer when monthly aggregate usage remains under the tier limit', async () => {
    const service = new TransactionLimitService();
    const result = await service.canTransact('sender-1', 1, 'p2p_send', makeExecutor('0', '98'));

    expect(result.allowed).toBe(true);
    expect(result.monthlyUsed).toBe(98);
  });

  it('compares decimal-string P2P amounts without a binary floating-point false rejection', async () => {
    vi.mocked(kycService.getCurrentTier).mockImplementation(async () => ({
      tier: 'basic',
      dailyLimit: 0.3,
      monthlyLimit: 0.3,
    } as never));
    const service = new TransactionLimitService();

    const result = await service.canTransact(
      'sender-1',
      '0.2',
      'p2p_send',
      makeExecutor('0.1', '0.1'),
    );

    expect(result.allowed).toBe(true);
  });
});

describe('P2PTransferService', () => {
  it('rejects self-transfers before opening a database transaction', async () => {
    const service = new P2PTransferService();
    await expect(service.send('user-1', {
      receiverId: 'user-1',
      amountUSD: 1,
      currency: 'cUSD',
      idempotencyKey: 'key',
    })).rejects.toMatchObject({
      code: 'SELF_TRANSFER',
      statusCode: 400,
    } satisfies Partial<P2PTransferError>);
  });
});
