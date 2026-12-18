import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ethers } from 'ethers';

const RECIPIENT = '0x00000000000000000000000000000000000000Aa';
const TOKEN = '0x765DE816845861e75A25fCA122bb6898B8B1282a';
const swap = vi.fn();
let registryToken: any = { symbol: 'CUSD', address: TOKEN, decimals: 18 };

vi.mock('../services/gatewayAggregator', () => ({ gatewayAggregator: { executeSwap: (...a: any[]) => swap(...a) } }));
vi.mock('../services/tokenRegistry', () => ({ tokenRegistry: { filterTokens: () => (registryToken ? [registryToken] : []) } }));
vi.mock('../core/nuru/market_integration', () => ({ getMarketSnapshot: vi.fn() }));

import { TreasuryOperationExecutor, type ReceiptSource } from '../core/kwetu/execution_bridge';

const TRANSFER = ethers.id('Transfer(address,address,uint256)');
const pad = (a: string) => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const log = (amount: string, to = RECIPIENT, addr = TOKEN) => ({
  address: addr, topics: [TRANSFER, pad('0x1'), pad(to)], data: ethers.toBeHex(ethers.parseUnits(amount, 18), 32),
});

const plan: any = {
  transactionId: 'tx-1', fromAsset: 'CELO', toAsset: 'cUSD', amount: '1000000000000000000', amountDecimals: 18,
  recipient: RECIPIENT, estimatedOutput: '100', selectedVenue: 'ubeswap', estimatedSlippage: 0.5, status: 'ready',
  liquidityScore: 1, executionScore: 1, estimatedGas: '0', riskScore: 1,
};

function source(over: Partial<{ receipt: any; head: number; throws: boolean }> = {}): ReceiptSource {
  return {
    getReceipt: async () => { if (over.throws) throw new Error('rpc down'); return over.receipt === undefined ? null : over.receipt; },
    getBlockNumber: async () => over.head ?? 110,
  };
}
const receipt = (logs: any[], status = 1, blockNumber = 100) => ({ status, blockNumber, logs });

async function run(src: ReceiptSource | undefined, opts: { hash?: string | null } = {}) {
  swap.mockResolvedValue({ success: true, transactionHash: opts.hash === null ? undefined : (opts.hash ?? '0xabc') });
  const ex = new TreasuryOperationExecutor({ receipts: src, minConfirmations: 3 });
  await ex.executeOperation(plan);
  return ex;
}

describe('KWETU monitorExecution verifies the chain', () => {
  beforeEach(() => { swap.mockReset(); registryToken = { symbol: 'CUSD', address: TOKEN, decimals: 18 }; delete process.env.CELO_RPC_URL; delete process.env.CELO_ALFAJORES_RPC_URL; });

  it('is pending when no transaction hash was recorded', async () => {
    const ex = await run(source(), { hash: null });
    expect((await ex.monitorExecution('tx-1', '100')).status).toBe('pending');
  });

  it('is pending until the transaction is included, and again until confirmed', async () => {
    expect((await (await run(source({ receipt: null }))).monitorExecution('tx-1', '100')).status).toBe('pending');
    const r = await (await run(source({ receipt: receipt([log('100')]), head: 101 }))).monitorExecution('tx-1', '100');
    expect(r.status).toBe('pending');
    expect(r.confirmations).toBe(2);
  });

  it('reports a reverted transaction as failed', async () => {
    const r = await (await run(source({ receipt: receipt([], 0) }))).monitorExecution('tx-1', '100');
    expect(r.status).toBe('failed');
  });

  it('completes only when the recipient really received the expected amount', async () => {
    const r = await (await run(source({ receipt: receipt([log('100')]) }))).monitorExecution('tx-1', '100');
    expect(r).toMatchObject({ status: 'completed', actualOutput: '100', txHash: '0xabc' });
  });

  it('flags an output that deviates beyond tolerance', async () => {
    const r = await (await run(source({ receipt: receipt([log('80')]) }))).monitorExecution('tx-1', '100', 5);
    expect(r.status).toBe('anomaly');
  });

  it('flags a confirmed transaction that paid the recipient nothing', async () => {
    const wrongRecipient = log('100', '0x00000000000000000000000000000000000000Bb');
    const wrongToken = log('100', RECIPIENT, '0x00000000000000000000000000000000000000Cc');
    const r = await (await run(source({ receipt: receipt([wrongRecipient, wrongToken]) }))).monitorExecution('tx-1', '100');
    expect(r.status).toBe('anomaly');
    expect(r.actualOutput).toBe('0');
  });

  it('does not claim completion when the output token cannot be resolved', async () => {
    registryToken = null;
    const r = await (await run(source({ receipt: receipt([log('100')]) }))).monitorExecution('tx-1', '100');
    expect(r.status).toBe('unverified');
  });

  it('never reports completed without a chain connection, and tolerates RPC errors', async () => {
    expect((await (await run(undefined)).monitorExecution('tx-1', '100')).status).toBe('pending');
    expect((await (await run(source({ throws: true }))).monitorExecution('tx-1', '100')).status).toBe('pending');
  });

  it('is deterministic: no random outcomes', async () => {
    const ex = await run(source({ receipt: receipt([log('100')]) }));
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) seen.add((await ex.monitorExecution('tx-1', '100')).status);
    expect([...seen]).toEqual(['completed']);
  });
});
