import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('../db', () => ({
  db: { select: vi.fn() },
  pool: { query: vi.fn() },
}));

import { YukiReconciliationWorker } from '../services/execution/yukiReconciliationWorker';

describe('Phase 3 YUKI Reconciliation Worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('settles confirmed DEX swaps, fails reverted swaps, and opens findings for missing receipts', async () => {
    const transitionOperation = vi.fn().mockResolvedValue({});
    const recordFinding = vi.fn().mockResolvedValue({});

    const worker = new YukiReconciliationWorker({
      findPendingOperations: vi.fn().mockResolvedValue([
        {
          id: 'op-dex-ok',
          destinationDomain: 'dex_swap',
          externalReference: '0x' + '1'.repeat(64),
          metadata: { chainId: 42220 },
        } as any,
        {
          id: 'op-dex-revert',
          destinationDomain: 'dex_swap',
          externalReference: '0x' + '2'.repeat(64),
          metadata: { chainId: 42220 },
        } as any,
        {
          id: 'op-dex-missing',
          destinationDomain: 'dex_swap',
          externalReference: '0x' + '3'.repeat(64),
          metadata: { chainId: 42220 },
        } as any,
      ]),
      getEvmReceipt: vi.fn(async (_chainId, txHash) => {
        if (txHash.startsWith('0x1111')) return { status: 1, blockNumber: 100 };
        if (txHash.startsWith('0x2222')) return { status: 0, blockNumber: 101 };
        return null;
      }),
      transitionOperation,
      recordFinding,
    });

    const stats = await worker.runOnce();

    expect(stats).toEqual({
      scanned: 3,
      settled: 1,
      failed: 1,
      findingsOpened: 1,
      errors: 0,
    });
    expect(transitionOperation).toHaveBeenCalledWith(
      'op-dex-ok',
      'settled',
      expect.objectContaining({ externalReference: '0x' + '1'.repeat(64) })
    );
    expect(transitionOperation).toHaveBeenCalledWith(
      'op-dex-revert',
      'failed',
      expect.objectContaining({ details: expect.objectContaining({ reason: 'onchain_reverted' }) })
    );
    expect(recordFinding).toHaveBeenCalledWith(
      expect.objectContaining({
        findingKey: 'yuki:dex:missing_receipt:op-dex-missing',
        operationId: 'op-dex-missing',
      })
    );
  });

  it('settles closed CEX orders, fails canceled orders, and opens findings for unverified orders', async () => {
    const transitionOperation = vi.fn().mockResolvedValue({});
    const recordFinding = vi.fn().mockResolvedValue({});

    const worker = new YukiReconciliationWorker({
      findPendingOperations: vi.fn().mockResolvedValue([
        {
          id: 'op-cex-closed',
          destinationDomain: 'cex_order',
          externalReference: 'ord-1',
          metadata: { credentialId: 'cred-1', userId: 'user-1', exchange: 'binance' },
        } as any,
        {
          id: 'op-cex-canceled',
          destinationDomain: 'cex_order',
          externalReference: 'ord-2',
          metadata: { credentialId: 'cred-1', userId: 'user-1', exchange: 'binance' },
        } as any,
        {
          id: 'op-cex-missing',
          destinationDomain: 'cex_order',
          externalReference: 'ord-3',
          metadata: { credentialId: 'cred-1', userId: 'user-1', exchange: 'binance' },
        } as any,
      ]),
      getCexOrderStatus: vi.fn(async (_cred, _user, _ex, orderId) => {
        if (orderId === 'ord-1') return { status: 'closed', filled: 5, average: 1.2 };
        if (orderId === 'ord-2') return { status: 'canceled' };
        return null;
      }),
      transitionOperation,
      recordFinding,
    });

    const stats = await worker.runOnce();

    expect(stats).toEqual({
      scanned: 3,
      settled: 1,
      failed: 1,
      findingsOpened: 1,
      errors: 0,
    });
    expect(transitionOperation).toHaveBeenCalledWith(
      'op-cex-closed',
      'settled',
      expect.objectContaining({ externalReference: 'ord-1' })
    );
    expect(transitionOperation).toHaveBeenCalledWith(
      'op-cex-canceled',
      'failed',
      expect.objectContaining({ details: { reason: 'exchange_order_canceled' } })
    );
    expect(recordFinding).toHaveBeenCalledWith(
      expect.objectContaining({
        findingKey: 'yuki:cex:unverified_order:op-cex-missing',
        operationId: 'op-cex-missing',
      })
    );
  });
});
