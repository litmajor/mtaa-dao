import { ethers } from 'ethers';
import { and, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import { db } from '../../db';
import { treasuryEventCursors, vaultTransactions } from '../../../shared/schema';
import { resolveRpcUrlForChain } from './vault-deployment-verifier';

export const SAVINGS_VAULT_EVENTS_ABI = [
  'event Deposited(address indexed depositor, uint256 indexed trancheId, uint256 amount, uint64 unlockAt, uint32 recordedContributions)',
  'event Withdrawn(address indexed recipient, uint256 amount, uint256 remainingPrincipal)',
  'event TrancheWithdrawn(uint256 indexed trancheId, address indexed recipient, uint256 amount, uint256 trancheRemaining)',
  'event EmergencyExited(address indexed recipient, uint256 amount)',
  'function asset() view returns (address)',
  'function owner() view returns (address)',
];

export const SAVINGS_FACTORY_EVENTS_ABI = [
  'event SavingsVaultDeployed(address indexed vault, address indexed owner, address indexed asset, bytes32 deploymentRef, uint8 withdrawalPolicy, uint256 chainId, uint256 timestamp)',
];

export const DEFAULT_CONFIRMATIONS = Math.max(
  0,
  Number(process.env.SAVINGS_VAULT_CONFIRMATIONS ?? 2) || 0,
);
export const DEFAULT_REORG_LOOKBACK = 2;

export function buildVaultEventKey(
  chainId: number,
  transactionHash: string,
  logIndex: number,
): string {
  return `${chainId}:${transactionHash.toLowerCase()}:${logIndex}`;
}

export interface IndexSavingsVaultInput {
  vaultId: string;
  userId: string;
  contractAddress: string;
  chainId: number;
  tokenSymbol: string;
  tokenDecimals?: number;
  tokenAddress?: string;
  fromBlock?: number;
  confirmations?: number;
  reorgLookback?: number;
}

export interface IndexedVaultEventSummary {
  eventKey: string;
  eventName: 'Deposited' | 'Withdrawn' | 'TrancheWithdrawn' | 'EmergencyExited';
  transactionType: 'deposit' | 'withdrawal';
  amount: string;
  transactionHash: string;
  blockNumber: number;
  blockHash: string | null;
  logIndex: number;
  status: 'completed' | 'pending_confirmation' | 'failed' | 'orphaned';
  trancheId?: string;
  unlockAt?: number;
}

export interface IndexSavingsVaultResult {
  vaultId: string;
  contractAddress: string;
  chainId: number;
  latestBlock: number;
  safeToBlock: number;
  cursorBefore: number;
  cursorAfter: number;
  processedEvents: number;
  newlyInserted: number;
  promotedToCompleted: number;
  orphanedCount: number;
  pendingConfirmation: number;
  events: IndexedVaultEventSummary[];
}

export interface StoredVaultEventRecord {
  id: string;
  eventKey: string;
  transactionHash: string | null;
  status: string;
  blockNumber: number | null;
  blockHash: string | null;
}

export interface IndexerStore {
  getCursor(contractAddress: string): Promise<number>;
  setCursor(contractAddress: string, lastProcessedBlock: number): Promise<void>;
  findByEventKey(eventKey: string): Promise<StoredVaultEventRecord | null>;
  getIndexedEventsInRange(
    vaultId: string,
    chainId: number,
    fromBlock: number,
    toBlock: number,
  ): Promise<StoredVaultEventRecord[]>;
  getPendingConfirmationEvents(
    vaultId: string,
    chainId: number,
  ): Promise<StoredVaultEventRecord[]>;
  insertTransaction(row: typeof vaultTransactions.$inferInsert): Promise<boolean>;
  markConfirmed(eventKey: string, blockNumber: number, blockHash: string | null): Promise<boolean>;
  markOrphaned(eventKey: string, reason: string): Promise<boolean>;
}

const defaultStore: IndexerStore = {
  async getCursor(contractAddress: string): Promise<number> {
    const [row] = await db
      .select({ lastProcessedBlock: treasuryEventCursors.lastProcessedBlock })
      .from(treasuryEventCursors)
      .where(eq(treasuryEventCursors.contractAddress, contractAddress.toLowerCase()))
      .limit(1);
    return row ? Number(row.lastProcessedBlock) : -1;
  },

  async setCursor(contractAddress: string, lastProcessedBlock: number): Promise<void> {
    const addr = contractAddress.toLowerCase();
    await db
      .insert(treasuryEventCursors)
      .values({
        contractAddress: addr,
        lastProcessedBlock,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: treasuryEventCursors.contractAddress,
        set: {
          lastProcessedBlock: sql`GREATEST(${treasuryEventCursors.lastProcessedBlock}, ${lastProcessedBlock})`,
          updatedAt: new Date(),
        },
      });
  },

  async findByEventKey(eventKey: string): Promise<StoredVaultEventRecord | null> {
    const [row] = await db
      .select({
        id: vaultTransactions.id,
        eventKey: vaultTransactions.eventKey,
        transactionHash: vaultTransactions.transactionHash,
        status: vaultTransactions.status,
        blockNumber: vaultTransactions.blockNumber,
        blockHash: vaultTransactions.blockHash,
      })
      .from(vaultTransactions)
      .where(eq(vaultTransactions.eventKey, eventKey))
      .limit(1);
    return row && row.eventKey
      ? {
          id: row.id,
          eventKey: row.eventKey,
          transactionHash: row.transactionHash,
          status: row.status || 'completed',
          blockNumber: row.blockNumber,
          blockHash: row.blockHash ?? null,
        }
      : null;
  },

  async getIndexedEventsInRange(
    vaultId: string,
    chainId: number,
    fromBlock: number,
    toBlock: number,
  ): Promise<StoredVaultEventRecord[]> {
    const rows = await db
      .select({
        id: vaultTransactions.id,
        eventKey: vaultTransactions.eventKey,
        transactionHash: vaultTransactions.transactionHash,
        status: vaultTransactions.status,
        blockNumber: vaultTransactions.blockNumber,
        blockHash: vaultTransactions.blockHash,
      })
      .from(vaultTransactions)
      .where(
        and(
          eq(vaultTransactions.vaultId, vaultId),
          eq(vaultTransactions.chainId, chainId),
          gte(vaultTransactions.blockNumber, fromBlock),
          lte(vaultTransactions.blockNumber, toBlock),
          inArray(vaultTransactions.status, ['pending_confirmation', 'completed']),
        ),
      );
    return rows
      .filter((r) => Boolean(r.eventKey))
      .map((r) => ({
        id: r.id,
        eventKey: r.eventKey!,
        transactionHash: r.transactionHash,
        status: r.status || 'completed',
        blockNumber: r.blockNumber,
        blockHash: r.blockHash ?? null,
      }));
  },

  async getPendingConfirmationEvents(
    vaultId: string,
    chainId: number,
  ): Promise<StoredVaultEventRecord[]> {
    const rows = await db
      .select({
        id: vaultTransactions.id,
        eventKey: vaultTransactions.eventKey,
        transactionHash: vaultTransactions.transactionHash,
        status: vaultTransactions.status,
        blockNumber: vaultTransactions.blockNumber,
        blockHash: vaultTransactions.blockHash,
      })
      .from(vaultTransactions)
      .where(
        and(
          eq(vaultTransactions.vaultId, vaultId),
          eq(vaultTransactions.chainId, chainId),
          eq(vaultTransactions.status, 'pending_confirmation'),
        ),
      );
    return rows
      .filter((r) => Boolean(r.eventKey))
      .map((r) => ({
        id: r.id,
        eventKey: r.eventKey!,
        transactionHash: r.transactionHash,
        status: r.status || 'pending_confirmation',
        blockNumber: r.blockNumber,
        blockHash: r.blockHash ?? null,
      }));
  },

  async insertTransaction(row: typeof vaultTransactions.$inferInsert): Promise<boolean> {
    const inserted = await db
      .insert(vaultTransactions)
      .values(row)
      .onConflictDoNothing({ target: vaultTransactions.eventKey })
      .returning({ id: vaultTransactions.id });
    return inserted.length > 0;
  },

  async markConfirmed(
    eventKey: string,
    blockNumber: number,
    blockHash: string | null,
  ): Promise<boolean> {
    // Only promote pending_confirmation -> completed; never downgrade completed or promote orphaned
    const updated = await db
      .update(vaultTransactions)
      .set({
        status: 'completed',
        blockNumber,
        ...(blockHash ? { blockHash } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(vaultTransactions.eventKey, eventKey),
          eq(vaultTransactions.status, 'pending_confirmation'),
        ),
      )
      .returning({ id: vaultTransactions.id });
    return updated.length > 0;
  },

  async markOrphaned(eventKey: string, reason: string): Promise<boolean> {
    const updated = await db
      .update(vaultTransactions)
      .set({
        status: 'orphaned',
        metadata: sql`COALESCE(${vaultTransactions.metadata}, '{}'::jsonb) || ${JSON.stringify({
          orphanedAt: new Date().toISOString(),
          orphanReason: reason,
        })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(vaultTransactions.eventKey, eventKey),
          ne(vaultTransactions.status, 'orphaned'),
        ),
      )
      .returning({ id: vaultTransactions.id });
    return updated.length > 0;
  },
};

export async function indexSavingsVaultEvents(
  input: IndexSavingsVaultInput,
  deps?: { provider?: ethers.Provider; store?: IndexerStore },
): Promise<IndexSavingsVaultResult> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.contractAddress)) {
    throw new Error(`Invalid SavingsVault contract address: ${input.contractAddress}`);
  }

  let provider = deps?.provider;
  if (!provider) {
    const rpcUrl = resolveRpcUrlForChain(input.chainId);
    if (!rpcUrl) {
      throw new Error(`No RPC provider configured for chainId ${input.chainId}`);
    }
    provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  const network = await provider.getNetwork();
  const actualChainId = Number(network.chainId);
  if (actualChainId !== input.chainId) {
    throw new Error(`Chain mismatch: expected ${input.chainId}, provider returned ${actualChainId}`);
  }

  const store = deps?.store ?? defaultStore;
  const confirmations = input.confirmations ?? DEFAULT_CONFIRMATIONS;
  const reorgLookback = input.reorgLookback ?? DEFAULT_REORG_LOOKBACK;
  const decimals = input.tokenDecimals ?? 18;

  const latestBlock = await provider.getBlockNumber();
  const safeToBlock = Math.max(-1, latestBlock - confirmations);
  const cursorBefore = await store.getCursor(input.contractAddress);

  const startBlock =
    cursorBefore >= 0
      ? Math.max(input.fromBlock ?? 0, cursorBefore - reorgLookback)
      : Math.max(0, input.fromBlock ?? 0);

  const iface = new ethers.Interface(SAVINGS_VAULT_EVENTS_ABI);
  const receiptCache = new Map<string, ethers.TransactionReceipt | null>();
  const blockCache = new Map<number, { hash: string | null; timestamp: Date }>();

  async function getReceiptCached(txHash: string): Promise<ethers.TransactionReceipt | null> {
    if (!receiptCache.has(txHash)) {
      receiptCache.set(txHash, await provider!.getTransactionReceipt(txHash));
    }
    return receiptCache.get(txHash) ?? null;
  }

  async function getBlockMetaCached(
    blockNumber: number,
  ): Promise<{ hash: string | null; timestamp: Date }> {
    if (!blockCache.has(blockNumber)) {
      const block = await provider!.getBlock(blockNumber);
      blockCache.set(blockNumber, {
        hash: block?.hash ?? null,
        timestamp: block ? new Date(Number(block.timestamp) * 1000) : new Date(),
      });
    }
    return blockCache.get(blockNumber)!;
  }

  let newlyInserted = 0;
  let promotedToCompleted = 0;
  let orphanedCount = 0;
  let pendingConfirmation = 0;
  const events: IndexedVaultEventSummary[] = [];

  // 1. Fetch canonical logs for [startBlock, latestBlock]
  const logs =
    latestBlock >= startBlock
      ? await provider.getLogs({
          address: input.contractAddress,
          fromBlock: startBlock,
          toBlock: latestBlock,
        })
      : [];

  // Track canonical events seen in [startBlock, latestBlock] by eventKey -> blockHash
  const canonicalEventKeys = new Map<string, { blockNumber: number; blockHash: string | null }>();

  for (const log of logs) {
    if (log.address.toLowerCase() !== input.contractAddress.toLowerCase()) {
      continue;
    }

    let parsed: ethers.LogDescription | null = null;
    try {
      parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (!parsed) continue;

    const eventName = parsed.name as IndexedVaultEventSummary['eventName'];
    if (!['Deposited', 'Withdrawn', 'TrancheWithdrawn', 'EmergencyExited'].includes(eventName)) {
      continue;
    }

    const txHash = log.transactionHash;
    const blockNumber = Number(log.blockNumber);
    const logIndex = Number(
      (log as { index?: number; logIndex?: number }).index ??
        (log as { logIndex?: number }).logIndex ??
        0,
    );
    const eventKey = buildVaultEventKey(input.chainId, txHash, logIndex);

    const receipt = await getReceiptCached(txHash);
    if (!receipt || receipt.status !== 1) {
      continue;
    }

    const blockMeta = await getBlockMetaCached(blockNumber);
    const logBlockHash =
      (log as { blockHash?: string }).blockHash ?? blockMeta.hash ?? null;

    canonicalEventKeys.set(eventKey, { blockNumber, blockHash: logBlockHash });

    const isConfirmed = blockNumber <= safeToBlock;
    const status: 'completed' | 'pending_confirmation' = isConfirmed
      ? 'completed'
      : 'pending_confirmation';

    const rawAmount = BigInt(parsed.args.amount);
    const formattedAmount = ethers.formatUnits(rawAmount, decimals);
    const transactionType: 'deposit' | 'withdrawal' =
      eventName === 'Deposited' ? 'deposit' : 'withdrawal';

    const trancheId =
      parsed.args.trancheId !== undefined ? String(parsed.args.trancheId) : undefined;
    const unlockAt =
      parsed.args.unlockAt !== undefined ? Number(parsed.args.unlockAt) : undefined;
    const fromAddress =
      eventName === 'Deposited'
        ? String(parsed.args.depositor)
        : String(parsed.args.recipient);

    const existing = await store.findByEventKey(eventKey);
    if (existing) {
      // Never promote orphaned or downgrade completed; only promote pending_confirmation -> completed
      if (existing.status === 'pending_confirmation' && isConfirmed) {
        const promoted = await store.markConfirmed(eventKey, blockNumber, logBlockHash);
        if (promoted) promotedToCompleted += 1;
      }
    } else {
      const inserted = await store.insertTransaction({
        vaultId: input.vaultId,
        userId: input.userId,
        transactionType,
        tokenSymbol: input.tokenSymbol,
        amount: formattedAmount,
        valueUSD: '0',
        transactionHash: txHash,
        chainId: input.chainId,
        blockNumber,
        blockHash: logBlockHash,
        logIndex,
        eventKey,
        status,
        provider: 'savings_vault_onchain',
        fromAddress,
        timestamp: blockMeta.timestamp,
        metadata: {
          eventName,
          contractAddress: input.contractAddress,
          tokenAddress: input.tokenAddress || null,
          rawAmount: rawAmount.toString(),
          ...(trancheId !== undefined ? { trancheId } : {}),
          ...(unlockAt !== undefined ? { unlockAt } : {}),
          ...(parsed.args.remainingPrincipal !== undefined
            ? { remainingPrincipal: String(parsed.args.remainingPrincipal) }
            : {}),
          ...(parsed.args.trancheRemaining !== undefined
            ? { trancheRemaining: String(parsed.args.trancheRemaining) }
            : {}),
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      if (inserted) newlyInserted += 1;
    }

    if (!isConfirmed) {
      pendingConfirmation += 1;
    }

    events.push({
      eventKey,
      eventName,
      transactionType,
      amount: formattedAmount,
      transactionHash: txHash,
      blockNumber,
      blockHash: logBlockHash,
      logIndex,
      status,
      trancheId,
      unlockAt,
    });
  }

  // 2. Reorg verification within [startBlock, latestBlock]:
  //    Any non-orphaned indexed event in this window that vanished from canonical logs
  //    or whose blockHash changed is marked 'orphaned' (never deleted).
  if (latestBlock >= startBlock) {
    const storedInRange = await store.getIndexedEventsInRange(
      input.vaultId,
      input.chainId,
      startBlock,
      latestBlock,
    );
    for (const stored of storedInRange) {
      const canonical = canonicalEventKeys.get(stored.eventKey);
      if (!canonical) {
        const marked = await store.markOrphaned(
          stored.eventKey,
          'Event missing from canonical chain logs during reorg check',
        );
        if (marked) orphanedCount += 1;
      } else if (
        stored.blockHash &&
        canonical.blockHash &&
        stored.blockHash.toLowerCase() !== canonical.blockHash.toLowerCase()
      ) {
        const marked = await store.markOrphaned(
          stored.eventKey,
          `Block hash mismatch (stored ${stored.blockHash}, canonical ${canonical.blockHash})`,
        );
        if (marked) orphanedCount += 1;
      }
    }
  }

  // 3. Revisit ALL remaining pending_confirmation events (even if older than startBlock)
  //    so restarts or fast block bursts never strand pending events.
  const pendingRows = await store.getPendingConfirmationEvents(input.vaultId, input.chainId);
  for (const pending of pendingRows) {
    if (canonicalEventKeys.has(pending.eventKey)) {
      // Already handled in step 1 & 2 above
      continue;
    }
    const blk = pending.blockNumber;
    if (blk === null || !pending.transactionHash) continue;

    const [receipt, blockMeta] = await Promise.all([
      getReceiptCached(pending.transactionHash),
      getBlockMetaCached(blk),
    ]);

    const hashMismatch =
      Boolean(pending.blockHash) &&
      Boolean(blockMeta.hash) &&
      pending.blockHash!.toLowerCase() !== blockMeta.hash!.toLowerCase();

    if (!receipt || receipt.status !== 1 || hashMismatch) {
      const marked = await store.markOrphaned(
        pending.eventKey,
        hashMismatch
          ? 'Pending event orphaned by block hash change'
          : 'Pending event transaction missing or failed on canonical chain',
      );
      if (marked) orphanedCount += 1;
      continue;
    }

    if (blk <= safeToBlock) {
      const promoted = await store.markConfirmed(
        pending.eventKey,
        blk,
        blockMeta.hash ?? pending.blockHash,
      );
      if (promoted) promotedToCompleted += 1;
    } else {
      pendingConfirmation += 1;
    }
  }

  // 4. Only advance durable cursor up to safeToBlock after all inserts/promotions/reorg checks succeed
  const cursorAfter = safeToBlock >= 0 ? Math.max(cursorBefore, safeToBlock) : cursorBefore;
  if (cursorAfter > cursorBefore) {
    await store.setCursor(input.contractAddress, cursorAfter);
  }

  return {
    vaultId: input.vaultId,
    contractAddress: input.contractAddress,
    chainId: input.chainId,
    latestBlock,
    safeToBlock,
    cursorBefore,
    cursorAfter,
    processedEvents: events.length,
    newlyInserted,
    promotedToCompleted,
    orphanedCount,
    pendingConfirmation,
    events,
  };
}
