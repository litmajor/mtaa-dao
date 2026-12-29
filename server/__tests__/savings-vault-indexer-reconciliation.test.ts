import { describe, it, expect } from 'vitest';
import { ethers } from 'ethers';
import {
  indexSavingsVaultEvents,
  SAVINGS_VAULT_EVENTS_ABI,
  type IndexerStore,
} from '../services/vault/savings-vault-indexer';
import {
  computeSavingsAccounting,
  reconcileSavingsVault,
  type ReconcileDataSource,
} from '../services/vault/savings-vault-reconciliation';

const VAULT_ID = 'vault-uuid-1';
const USER_ID = 'user-1';
const VAULT_ADDR = '0x2222222222222222222222222222222222222222';
const OWNER_ADDR = '0x3333333333333333333333333333333333333333';
const ASSET_ADDR = '0x4444444444444444444444444444444444444444';
const OTHER_ASSET = '0x5555555555555555555555555555555555555555';

const iface = new ethers.Interface(SAVINGS_VAULT_EVENTS_ABI);

function makeInMemoryStore(failOnInsert?: () => boolean): IndexerStore & {
  rows: Map<string, any>;
  cursor: number;
} {
  const rows = new Map<string, any>();
  let cursor = -1;
  return {
    rows,
    get cursor() {
      return cursor;
    },
    set cursor(val: number) {
      cursor = val;
    },
    async getCursor() {
      return cursor;
    },
    async setCursor(_addr: string, block: number) {
      cursor = Math.max(cursor, block);
    },
    async findByEventKey(eventKey: string) {
      const r = rows.get(eventKey);
      return r
        ? {
            id: r.eventKey,
            eventKey: r.eventKey,
            transactionHash: r.transactionHash ?? null,
            status: r.status,
            blockNumber: r.blockNumber,
            blockHash: r.blockHash ?? null,
          }
        : null;
    },
    async getIndexedEventsInRange(vaultId: string, chainId: number, fromBlock: number, toBlock: number) {
      return Array.from(rows.values())
        .filter(
          (r) =>
            r.vaultId === vaultId &&
            r.chainId === chainId &&
            r.blockNumber >= fromBlock &&
            r.blockNumber <= toBlock &&
            (r.status === 'pending_confirmation' || r.status === 'completed'),
        )
        .map((r) => ({
          id: r.eventKey,
          eventKey: r.eventKey,
          transactionHash: r.transactionHash ?? null,
          status: r.status,
          blockNumber: r.blockNumber,
          blockHash: r.blockHash ?? null,
        }));
    },
    async getPendingConfirmationEvents(vaultId: string, chainId: number) {
      return Array.from(rows.values())
        .filter(
          (r) =>
            r.vaultId === vaultId &&
            r.chainId === chainId &&
            r.status === 'pending_confirmation',
        )
        .map((r) => ({
          id: r.eventKey,
          eventKey: r.eventKey,
          transactionHash: r.transactionHash ?? null,
          status: r.status,
          blockNumber: r.blockNumber,
          blockHash: r.blockHash ?? null,
        }));
    },
    async insertTransaction(row: any) {
      if (failOnInsert?.()) {
        throw new Error('Simulated DB write failure');
      }
      if (rows.has(row.eventKey)) return false;
      rows.set(row.eventKey, row);
      return true;
    },
    async markConfirmed(eventKey: string, blockNumber: number, blockHash: string | null) {
      const r = rows.get(eventKey);
      if (r && r.status === 'pending_confirmation') {
        r.status = 'completed';
        r.blockNumber = blockNumber;
        if (blockHash) r.blockHash = blockHash;
        return true;
      }
      return false;
    },
    async markOrphaned(eventKey: string, reason: string) {
      const r = rows.get(eventKey);
      if (r && r.status !== 'orphaned') {
        r.status = 'orphaned';
        r.metadata = { ...(r.metadata || {}), orphanReason: reason };
        return true;
      }
      return false;
    },
  };
}

function encodeEvent(
  name: 'Deposited' | 'Withdrawn' | 'TrancheWithdrawn' | 'EmergencyExited',
  args: any[],
  opts: { txHash: string; blockNumber: number; logIndex: number; blockHash?: string },
) {
  const encoded = iface.encodeEventLog(iface.getEvent(name)!, args);
  return {
    address: VAULT_ADDR,
    topics: encoded.topics,
    data: encoded.data,
    transactionHash: opts.txHash,
    blockNumber: opts.blockNumber,
    ...(opts.blockHash ? { blockHash: opts.blockHash } : {}),
    index: opts.logIndex,
  };
}

function makeMockProvider(opts: {
  chainId?: bigint;
  latestBlock: number;
  logs: any[];
  receiptStatusByHash?: Record<string, number>;
  activePrincipalWei?: bigint;
  withdrawableWei?: bigint;
  tokenBalanceWei?: bigint;
  depositedWei?: bigint;
  withdrawnWei?: bigint;
  paused?: boolean;
  isClosed?: boolean;
  assetAddr?: string;
}) {
  const reconcileIface = new ethers.Interface([
    'function asset() view returns (address)',
    'function activePrincipal() view returns (uint256)',
    'function withdrawableAmount() view returns (uint256)',
    'function totalPrincipalDeposited() view returns (uint256)',
    'function totalPrincipalWithdrawn() view returns (uint256)',
    'function paused() view returns (bool)',
    'function isClosed() view returns (bool)',
  ]);
  const erc20Iface = new ethers.Interface(['function balanceOf(address) view returns (uint256)']);

  return {
    getNetwork: async () => ({ chainId: opts.chainId ?? 42220n }),
    getBlockNumber: async () => opts.latestBlock,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: number; toBlock: number }) =>
      opts.logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock),
    getTransactionReceipt: async (txHash: string) => ({
      status: opts.receiptStatusByHash?.[txHash] ?? 1,
      blockNumber: 100,
    }),
    getBlock: async (blockNumber: number) => ({
      number: blockNumber,
      hash: `0x${blockNumber.toString(16).padStart(64, '0')}`,
      timestamp: 1700000000 + blockNumber * 5,
    }),
    call: async (txReq: { to: string; data: string }) => {
      const to = String(txReq.to).toLowerCase();
      const data = String(txReq.data);
      if (to === VAULT_ADDR.toLowerCase()) {
        if (data.startsWith(reconcileIface.getFunction('asset')!.selector)) {
          return reconcileIface.encodeFunctionResult('asset', [opts.assetAddr ?? ASSET_ADDR]);
        }
        if (data.startsWith(reconcileIface.getFunction('activePrincipal')!.selector)) {
          return reconcileIface.encodeFunctionResult('activePrincipal', [
            opts.activePrincipalWei ?? 0n,
          ]);
        }
        if (data.startsWith(reconcileIface.getFunction('withdrawableAmount')!.selector)) {
          return reconcileIface.encodeFunctionResult('withdrawableAmount', [
            opts.withdrawableWei ?? 0n,
          ]);
        }
        if (data.startsWith(reconcileIface.getFunction('totalPrincipalDeposited')!.selector)) {
          return reconcileIface.encodeFunctionResult('totalPrincipalDeposited', [
            opts.depositedWei ?? 0n,
          ]);
        }
        if (data.startsWith(reconcileIface.getFunction('totalPrincipalWithdrawn')!.selector)) {
          return reconcileIface.encodeFunctionResult('totalPrincipalWithdrawn', [
            opts.withdrawnWei ?? 0n,
          ]);
        }
        if (data.startsWith(reconcileIface.getFunction('paused')!.selector)) {
          return reconcileIface.encodeFunctionResult('paused', [opts.paused ?? false]);
        }
        if (data.startsWith(reconcileIface.getFunction('isClosed')!.selector)) {
          return reconcileIface.encodeFunctionResult('isClosed', [opts.isClosed ?? false]);
        }
      }
      if (to === (opts.assetAddr ?? ASSET_ADDR).toLowerCase()) {
        return erc20Iface.encodeFunctionResult('balanceOf', [opts.tokenBalanceWei ?? 0n]);
      }
      throw new Error(`Unexpected call to ${to}`);
    },
  } as unknown as ethers.Provider;
}

describe('SavingsVault Event Indexer', () => {
  it('indexes Deposited, Withdrawn, TrancheWithdrawn, and EmergencyExited with replay safety', async () => {
    const tx1 = '0x' + '11'.repeat(32);
    const tx2 = '0x' + '22'.repeat(32);
    const tx3 = '0x' + '33'.repeat(32);
    const logs = [
      encodeEvent('Deposited', [OWNER_ADDR, 0n, ethers.parseUnits('100', 18), 0n, 1], {
        txHash: tx1,
        blockNumber: 100,
        logIndex: 0,
      }),
      // Two events in the same transaction tx2 (partial tranche withdrawal + general withdrawal)
      encodeEvent('TrancheWithdrawn', [0n, OWNER_ADDR, ethers.parseUnits('30', 18), ethers.parseUnits('70', 18)], {
        txHash: tx2,
        blockNumber: 101,
        logIndex: 0,
      }),
      encodeEvent('Withdrawn', [OWNER_ADDR, ethers.parseUnits('20', 18), ethers.parseUnits('50', 18)], {
        txHash: tx2,
        blockNumber: 101,
        logIndex: 1,
      }),
      encodeEvent('EmergencyExited', [OWNER_ADDR, ethers.parseUnits('50', 18)], {
        txHash: tx3,
        blockNumber: 102,
        logIndex: 0,
      }),
    ];

    const provider = makeMockProvider({ latestBlock: 110, logs });
    const store = makeInMemoryStore();

    const first = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider, store },
    );

    expect(first.processedEvents).toBe(4);
    expect(first.newlyInserted).toBe(4);
    expect(first.cursorAfter).toBe(108);
    expect(store.rows.size).toBe(4);

    // Duplicate polling / indexer restart: 0 new rows inserted
    const second = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider, store },
    );
    expect(second.newlyInserted).toBe(0);
    expect(store.rows.size).toBe(4);
  });

  it('rejects failed transactions, wrong chain, and invalid contract address', async () => {
    const failedTx = '0x' + 'aa'.repeat(32);
    const logs = [
      encodeEvent('Deposited', [OWNER_ADDR, 0n, ethers.parseUnits('50', 18), 0n, 1], {
        txHash: failedTx,
        blockNumber: 100,
        logIndex: 0,
      }),
    ];

    const store = makeInMemoryStore();
    const res = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
      },
      {
        provider: makeMockProvider({
          latestBlock: 105,
          logs,
          receiptStatusByHash: { [failedTx]: 0 },
        }),
        store,
      },
    );
    expect(res.newlyInserted).toBe(0);
    expect(store.rows.size).toBe(0);

    await expect(
      indexSavingsVaultEvents(
        {
          vaultId: VAULT_ID,
          userId: USER_ID,
          contractAddress: 'invalid',
          chainId: 42220,
          tokenSymbol: 'cUSD',
        },
        { provider: makeMockProvider({ latestBlock: 105, logs: [] }), store },
      ),
    ).rejects.toThrow(/Invalid SavingsVault contract address/);

    await expect(
      indexSavingsVaultEvents(
        {
          vaultId: VAULT_ID,
          userId: USER_ID,
          contractAddress: VAULT_ADDR,
          chainId: 8453,
          tokenSymbol: 'cUSD',
        },
        { provider: makeMockProvider({ chainId: 42220n, latestBlock: 105, logs: [] }), store },
      ),
    ).rejects.toThrow(/Chain mismatch/);
  });

  it('holds unconfirmed events as pending_confirmation until finality and recovers from DB write failures', async () => {
    const txHash = '0x' + 'bb'.repeat(32);
    const logs = [
      encodeEvent('Deposited', [OWNER_ADDR, 0n, ethers.parseUnits('75', 18), 0n, 1], {
        txHash,
        blockNumber: 100,
        logIndex: 0,
      }),
    ];

    // Simulate DB failure on first attempt -> cursor must NOT advance
    const failingStore = makeInMemoryStore(() => true);
    await expect(
      indexSavingsVaultEvents(
        {
          vaultId: VAULT_ID,
          userId: USER_ID,
          contractAddress: VAULT_ADDR,
          chainId: 42220,
          tokenSymbol: 'cUSD',
          confirmations: 2,
        },
        { provider: makeMockProvider({ latestBlock: 105, logs }), store: failingStore },
      ),
    ).rejects.toThrow(/Simulated DB write failure/);
    expect(failingStore.cursor).toBe(-1);

    // At latestBlock=101 with confirmations=2, safeToBlock=99 -> block 100 is pending_confirmation
    const store = makeInMemoryStore();
    const unconfirmed = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 101, logs }), store },
    );
    expect(unconfirmed.pendingConfirmation).toBe(1);
    const row = Array.from(store.rows.values())[0];
    expect(row.status).toBe('pending_confirmation');

    // Once latestBlock advances to 102 (safeToBlock=100), event upgrades to completed
    const confirmed = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 102, logs }), store },
    );
    expect(confirmed.pendingConfirmation).toBe(0);
    expect(Array.from(store.rows.values())[0].status).toBe('completed');
  });

  it('revisits and promotes pending_confirmation events even when cursor has jumped past reorgLookback', async () => {
    const txHash = '0x' + 'ff'.repeat(32);
    const store = makeInMemoryStore();
    const block100Hash = `0x${(100).toString(16).padStart(64, '0')}`;
    const eventKey = `42220:${txHash}:0`;
    store.rows.set(eventKey, {
      vaultId: VAULT_ID,
      userId: USER_ID,
      chainId: 42220,
      transactionType: 'deposit',
      amount: '42.0',
      transactionHash: txHash,
      blockNumber: 100,
      blockHash: block100Hash,
      logIndex: 0,
      eventKey,
      status: 'pending_confirmation',
    });
    // Cursor jumped to 105 (so startBlock = 103 > 100)
    store.cursor = 105;

    const res = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 108, logs: [] }), store },
    );

    expect(res.promotedToCompleted).toBe(1);
    expect(store.rows.get(eventKey).status).toBe('completed');
  });
});

describe('SavingsVault Accounting & Reconciliation', () => {
  it('computes verified reconciliation with zero yield for idle SavingsVault', async () => {
    const txs: any[] = [
      { transactionType: 'deposit', status: 'completed', amount: '100' },
      { transactionType: 'withdrawal', status: 'completed', amount: '25' },
      { transactionType: 'withdrawal', status: 'pending', amount: '10' },
      { transactionType: 'withdrawal', status: 'failed', amount: '5' },
    ];
    const store: ReconcileDataSource = {
      getVaultTransactions: async () => txs,
      getCursor: async () => ({ lastProcessedBlock: 108, updatedAt: new Date() }),
    };
    const provider = makeMockProvider({
      latestBlock: 110,
      logs: [],
      activePrincipalWei: ethers.parseUnits('75', 18),
      withdrawableWei: ethers.parseUnits('50', 18), // 25 locked
      tokenBalanceWei: ethers.parseUnits('75', 18),
      depositedWei: ethers.parseUnits('100', 18),
      withdrawnWei: ethers.parseUnits('25', 18),
    });

    const report = await reconcileSavingsVault(
      {
        vaultId: VAULT_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        currency: 'cUSD',
        expectedAssetAddress: ASSET_ADDR,
        databaseBalance: '75',
      },
      { provider, store },
    );

    expect(report.freshnessState).toBe('verified');
    expect(report.discrepancies).toHaveLength(0);
    expect(report.accounting).toMatchObject({
      totalPrincipalDeposited: '100.0',
      totalPrincipalWithdrawn: '25.0',
      activePrincipal: '75.0',
      lockedPrincipal: '25.0',
      maturedPrincipal: '50.0',
      withdrawablePrincipal: '40.0', // 50 matured - 10 pending
      pendingWithdrawals: '10.0',
      failedWithdrawals: '5.0',
      currentNav: '75.0',
      realizedYield: '0',
      accruedYield: '0',
    });
  });

  it('detects missing events, unexpected direct transfers, token deficits, DB drift, and unsupported asset without overwriting', async () => {
    const txs: any[] = [{ transactionType: 'deposit', status: 'completed', amount: '50' }];
    const store: ReconcileDataSource = {
      getVaultTransactions: async () => txs,
      getCursor: async () => ({ lastProcessedBlock: 100, updatedAt: new Date() }),
    };

    const provider = makeMockProvider({
      latestBlock: 102,
      logs: [],
      activePrincipalWei: ethers.parseUnits('100', 18), // > indexed 50 -> MISSING_EVENTS
      withdrawableWei: ethers.parseUnits('100', 18),
      tokenBalanceWei: ethers.parseUnits('120', 18), // > 100 -> UNEXPECTED_DIRECT_TRANSFER
      assetAddr: OTHER_ASSET, // != ASSET_ADDR -> UNSUPPORTED_ASSET
    });

    const report = await reconcileSavingsVault(
      {
        vaultId: VAULT_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        currency: 'cUSD',
        expectedAssetAddress: ASSET_ADDR,
        databaseBalance: '50', // != 100 -> DB_PROJECTION_DRIFT
      },
      { provider, store },
    );

    expect(report.freshnessState).toBe('reconciliation_required');
    const codes = report.discrepancies.map((d) => d.code);
    expect(codes).toContain('UNSUPPORTED_ASSET');
    expect(codes).toContain('MISSING_EVENTS');
    expect(codes).toContain('UNEXPECTED_DIRECT_TRANSFER');
    expect(codes).toContain('DB_PROJECTION_DRIFT');
    // Direct transfer (120) must NOT inflate activePrincipal / NAV above contract activePrincipal (100)
    expect(report.accounting.activePrincipal).toBe('100.0');
    expect(report.accounting.currentNav).toBe('100.0');

    // Invalid contract address -> unavailable
    const invalidReport = await reconcileSavingsVault(
      {
        vaultId: VAULT_ID,
        contractAddress: null,
        chainId: 42220,
        currency: 'cUSD',
      },
      { provider, store },
    );
    expect(invalidReport.freshnessState).toBe('unavailable');
    expect(invalidReport.discrepancies[0].code).toBe('INVALID_VAULT_REFERENCE');

    // Zero yield invariant check on computeSavingsAccounting
    const zeroYield = computeSavingsAccounting({
      vaultId: VAULT_ID,
      currency: 'cUSD',
      decimals: 18,
      txs,
    });
    expect(zeroYield.realizedYield).toBe('0');
    expect(zeroYield.accruedYield).toBe('0');
  });

  it('promotes pending_confirmation -> completed idempotently even across cursor jumps and handles reorgs + replacement events', async () => {
    const forkTx = '0x' + 'cc'.repeat(32);
    const canonicalTx = '0x' + 'dd'.repeat(32);
    const forkBlockHash = '0x' + 'aa'.repeat(32);
    const canonicalBlockHash = '0x' + 'bb'.repeat(32);

    const store = makeInMemoryStore();

    // 1. Initial discovery at block 100 with latestBlock=101 (confirmations=2 -> pending_confirmation)
    const forkLogs = [
      encodeEvent('Deposited', [OWNER_ADDR, 0n, ethers.parseUnits('40', 18), 0n, 1], {
        txHash: forkTx,
        blockNumber: 100,
        logIndex: 0,
        blockHash: forkBlockHash,
      }),
    ];
    const r1 = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 101, logs: forkLogs }), store },
    );
    expect(r1.newlyInserted).toBe(1);
    expect(r1.promotedToCompleted).toBe(0);
    expect(Array.from(store.rows.values())[0].status).toBe('pending_confirmation');

    // 2. Reorg replaces block 100 with canonicalTx (different txHash & blockHash) at latestBlock=103
    const canonicalLogs = [
      encodeEvent('Deposited', [OWNER_ADDR, 0n, ethers.parseUnits('60', 18), 0n, 1], {
        txHash: canonicalTx,
        blockNumber: 100,
        logIndex: 0,
        blockHash: canonicalBlockHash,
      }),
    ];
    const r2 = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 103, logs: canonicalLogs }), store },
    );
    expect(r2.orphanedCount).toBe(1);
    expect(r2.newlyInserted).toBe(1);

    const rows = Array.from(store.rows.values());
    const orphanedRow = rows.find((r) => r.transactionHash === forkTx)!;
    const canonicalRow = rows.find((r) => r.transactionHash === canonicalTx)!;
    expect(orphanedRow.status).toBe('orphaned'); // history preserved, never deleted
    expect(canonicalRow.status).toBe('completed');

    // 3. Repeated reorg poll / restart is idempotent (orphanedCount=0, promotedToCompleted=0)
    const r3 = await indexSavingsVaultEvents(
      {
        vaultId: VAULT_ID,
        userId: USER_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        tokenSymbol: 'cUSD',
        confirmations: 2,
      },
      { provider: makeMockProvider({ latestBlock: 105, logs: canonicalLogs }), store },
    );
    expect(r3.orphanedCount).toBe(0);
    expect(r3.promotedToCompleted).toBe(0);
    expect(r3.newlyInserted).toBe(0);
    expect(orphanedRow.status).toBe('orphaned'); // never promoted

    // 4. Accounting excludes orphaned event and includes only canonical 60.0
    const acct = computeSavingsAccounting({
      vaultId: VAULT_ID,
      currency: 'cUSD',
      decimals: 18,
      txs: rows,
    });
    expect(acct.totalPrincipalDeposited).toBe('60.0');
    expect(acct.activePrincipal).toBe('60.0');
    expect(acct.withdrawalSources?.orphanedCount).toBe(1);
  });

  it('detects token balance deficit, behind-safe-head staleness, and prevents withdrawal double-counting', async () => {
    const settledTxHash = '0x' + 'ee'.repeat(32);
    const txs: any[] = [
      { transactionType: 'deposit', status: 'completed', amount: '100' },
      // Pending submission row with same txHash as completed withdrawal event -> superseded
      { transactionType: 'withdrawal', status: 'pending', amount: '20', transactionHash: settledTxHash },
      { transactionType: 'withdrawal', status: 'completed', amount: '20', transactionHash: settledTxHash },
      { transactionType: 'withdrawal', status: 'failed', amount: '15' },
      { transactionType: 'deposit', status: 'orphaned', amount: '50' },
    ];

    const acct = computeSavingsAccounting({
      vaultId: VAULT_ID,
      currency: 'cUSD',
      decimals: 18,
      txs,
    });
    expect(acct.totalPrincipalDeposited).toBe('100.0');
    expect(acct.totalPrincipalWithdrawn).toBe('20.0');
    expect(acct.pendingWithdrawals).toBe('0.0'); // not double-counted
    expect(acct.failedWithdrawals).toBe('15.0');
    expect(acct.activePrincipal).toBe('80.0');

    // Behind safe head (latestBlock=110, confirmations=2 -> safeHead=108, cursor=105) -> stale
    const staleStore: ReconcileDataSource = {
      getVaultTransactions: async () => txs,
      getCursor: async () => ({ lastProcessedBlock: 105, updatedAt: new Date() }),
    };
    const staleReport = await reconcileSavingsVault(
      {
        vaultId: VAULT_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        currency: 'cUSD',
        expectedAssetAddress: ASSET_ADDR,
        databaseBalance: '80',
      },
      {
        provider: makeMockProvider({
          latestBlock: 110,
          logs: [],
          activePrincipalWei: ethers.parseUnits('80', 18),
          withdrawableWei: ethers.parseUnits('80', 18),
          tokenBalanceWei: ethers.parseUnits('80', 18),
        }),
        store: staleStore,
      },
    );
    expect(staleReport.freshnessState).toBe('stale');

    // Token balance deficit (tokenBalanceWei=60 < activePrincipalWei=80) -> TOKEN_BALANCE_DEFICIT
    const caughtUpStore: ReconcileDataSource = {
      getVaultTransactions: async () => txs,
      getCursor: async () => ({ lastProcessedBlock: 108, updatedAt: new Date() }),
    };
    const deficitReport = await reconcileSavingsVault(
      {
        vaultId: VAULT_ID,
        contractAddress: VAULT_ADDR,
        chainId: 42220,
        currency: 'cUSD',
        expectedAssetAddress: ASSET_ADDR,
        databaseBalance: '80',
      },
      {
        provider: makeMockProvider({
          latestBlock: 110,
          logs: [],
          activePrincipalWei: ethers.parseUnits('80', 18),
          withdrawableWei: ethers.parseUnits('80', 18),
          tokenBalanceWei: ethers.parseUnits('60', 18),
        }),
        store: caughtUpStore,
      },
    );
    expect(deficitReport.freshnessState).toBe('reconciliation_required');
    expect(deficitReport.discrepancies.map((d) => d.code)).toContain('TOKEN_BALANCE_DEFICIT');
  });
});
