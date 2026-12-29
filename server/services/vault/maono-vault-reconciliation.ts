import { ethers } from 'ethers';
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { treasuryEventCursors, vaultTransactions } from '../../../shared/schema';
import { resolveRpcUrlForChain } from './vault-deployment-verifier';
import {
  buildVaultEventKey,
  DEFAULT_CONFIRMATIONS,
  DEFAULT_REORG_LOOKBACK,
  type IndexerStore,
} from './savings-vault-indexer';
import type { ReconciliationFreshnessState, ReconciliationDiscrepancy } from './savings-vault-reconciliation';

export const MAONO_VAULT_EVENTS_ABI = [
  'event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares)',
  'event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares)',
  'event UpkeepCollected(address indexed payer, uint256 upkeepAmount, uint256 burnAmount, uint256 treasuryAmount, uint256 timestamp)',
  'event VaultHibernated(uint256 timestamp, string reason)',
  'event VaultReactivated(uint256 reactivationFee, uint256 burnAmount, uint256 treasuryAmount, uint256 timestamp)',
  'event MtaaStaked(uint256 amount, uint256 totalStaked, uint256 stakedSince)',
  'event MtaaUnstaked(uint256 amount, uint256 totalStaked)',
];

export const MAONO_VAULT_READ_ABI = [
  'function asset() view returns (address)',
  'function decimals() view returns (uint8)',
  'function totalAssets() view returns (uint256)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address account) view returns (uint256)',
  'function convertToAssets(uint256 shares) view returns (uint256)',
  'function convertToShares(uint256 assets) view returns (uint256)',
  'function previewRedeem(uint256 shares) view returns (uint256)',
  'function maxDeposit(address receiver) view returns (uint256)',
  'function maxRedeem(address owner) view returns (uint256)',
  'function paused() view returns (bool)',
  'function pauseStartTime() view returns (uint256)',
  'function EXIT_GRACE_PERIOD() view returns (uint256)',
  'function exitsOpen() view returns (bool)',
  'function getVaultStatus() view returns (uint8)',
  'function getMonthlyUpkeepCost() view returns (uint256)',
  'function getUpkeepDiscountPct() view returns (uint256)',
  'function getVaultMetrics() view returns (uint8 status, uint256 nextUpkeepDue, uint256 totalUpkeepPaid, uint256 totalBurned, uint256 totalToTreasury)',
  'function mtaaStaked() view returns (uint256)',
  'function eligibleStakedMtaa() view returns (uint256)',
];

const ERC20_BALANCE_ABI = ['function balanceOf(address account) view returns (uint256)'];

export interface YieldVaultAccounting {
  vaultId: string;
  currency: string;
  assetDecimals: number;
  shareDecimals: number;
  depositedCapital: string;
  withdrawnCapital: string;
  netContributedCapital: string;
  shareBalance: string;
  totalSupply: string;
  sharePrice: string;
  userPositionNav: string;
  totalVaultNav: string;
  currentNav: string;
  totalVaultAssets: string;
  realizedYield: string;
  unrealizedNavChange: string;
  redeemableShares: string;
  redeemableAssets: string;
  fees: {
    feeAsset: string;
    monthlyUpkeepMtaa: string;
    upkeepDiscountPct: number;
    totalUpkeepPaidMtaa: string;
    totalBurnedMtaa: string;
    totalToTreasuryMtaa: string;
    nextUpkeepDueAt: string | null;
    mtaaStaked: string;
    eligibleStakedMtaa: string;
  };
  restrictions: {
    vaultStatus: 'ACTIVE' | 'HIBERNATING' | 'CLOSED';
    paused: boolean;
    exitsOpen: boolean;
    exitGracePeriodSeconds: number;
    pauseStartTime: number;
  };
  strategy: {
    protocol: string;
    status: 'active_idle_erc4626' | 'external_adapters_unavailable';
    disclosure: string;
  };
}

export interface MaonoVaultReconciliationReport {
  vaultId: string;
  contractAddress: string | null;
  chainId: number;
  freshnessState: ReconciliationFreshnessState;
  lastVerifiedBlock: number | null;
  lastVerifiedAt: string | null;
  discrepancies: ReconciliationDiscrepancy[];
  accounting: YieldVaultAccounting;
}

export interface IndexMaonoVaultInput {
  vaultId: string;
  userId: string;
  contractAddress: string;
  chainId: number;
  tokenSymbol: string;
  assetDecimals?: number;
  shareDecimals?: number;
  fromBlock?: number;
  confirmations?: number;
  reorgLookback?: number;
}

export interface IndexMaonoVaultResult {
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
}

const defaultPgStore: IndexerStore = {
  async getCursor(contractAddress: string) {
    const [row] = await db
      .select({ lastProcessedBlock: treasuryEventCursors.lastProcessedBlock })
      .from(treasuryEventCursors)
      .where(eq(treasuryEventCursors.contractAddress, contractAddress.toLowerCase()))
      .limit(1);
    return row ? Number(row.lastProcessedBlock) : -1;
  },
  async setCursor(contractAddress: string, lastProcessedBlock: number) {
    const { sql } = await import('drizzle-orm');
    await db
      .insert(treasuryEventCursors)
      .values({ contractAddress: contractAddress.toLowerCase(), lastProcessedBlock, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: treasuryEventCursors.contractAddress,
        set: {
          lastProcessedBlock: sql`GREATEST(${treasuryEventCursors.lastProcessedBlock}, ${lastProcessedBlock})`,
          updatedAt: new Date(),
        },
      });
  },
  async findByEventKey(eventKey: string) {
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
  async getIndexedEventsInRange(vaultId, chainId, fromBlock, toBlock) {
    const { and, gte, inArray, lte } = await import('drizzle-orm');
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
  async getPendingConfirmationEvents(vaultId, chainId) {
    const { and } = await import('drizzle-orm');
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
  async insertTransaction(row) {
    const inserted = await db
      .insert(vaultTransactions)
      .values(row)
      .onConflictDoNothing({ target: vaultTransactions.eventKey })
      .returning({ id: vaultTransactions.id });
    return inserted.length > 0;
  },
  async markConfirmed(eventKey, blockNumber, blockHash) {
    const { and } = await import('drizzle-orm');
    const updated = await db
      .update(vaultTransactions)
      .set({ status: 'completed', blockNumber, ...(blockHash ? { blockHash } : {}), updatedAt: new Date() })
      .where(and(eq(vaultTransactions.eventKey, eventKey), eq(vaultTransactions.status, 'pending_confirmation')))
      .returning({ id: vaultTransactions.id });
    return updated.length > 0;
  },
  async markOrphaned(eventKey, reason) {
    const { and, ne, sql } = await import('drizzle-orm');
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
      .where(and(eq(vaultTransactions.eventKey, eventKey), ne(vaultTransactions.status, 'orphaned')))
      .returning({ id: vaultTransactions.id });
    return updated.length > 0;
  },
};

export async function indexMaonoVaultEvents(
  input: IndexMaonoVaultInput,
  deps?: { provider?: ethers.Provider; store?: IndexerStore },
): Promise<IndexMaonoVaultResult> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(input.contractAddress)) {
    throw new Error(`Invalid MaonoVault contract address: ${input.contractAddress}`);
  }

  let provider = deps?.provider;
  if (!provider) {
    const rpcUrl = resolveRpcUrlForChain(input.chainId);
    if (!rpcUrl) throw new Error(`No RPC provider configured for chainId ${input.chainId}`);
    provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  const network = await provider.getNetwork();
  if (Number(network.chainId) !== input.chainId) {
    throw new Error(`Chain mismatch: expected ${input.chainId}, got ${Number(network.chainId)}`);
  }

  const store = deps?.store ?? defaultPgStore;
  const confirmations = input.confirmations ?? DEFAULT_CONFIRMATIONS;
  const reorgLookback = input.reorgLookback ?? DEFAULT_REORG_LOOKBACK;
  const assetDecimals = input.assetDecimals ?? 18;
  const shareDecimals = input.shareDecimals ?? assetDecimals + 3; // MaonoVault _decimalsOffset() = 3

  const latestBlock = await provider.getBlockNumber();
  const safeToBlock = Math.max(-1, latestBlock - confirmations);
  const cursorBefore = await store.getCursor(input.contractAddress);
  const startBlock =
    cursorBefore >= 0
      ? Math.max(input.fromBlock ?? 0, cursorBefore - reorgLookback)
      : Math.max(0, input.fromBlock ?? 0);

  const iface = new ethers.Interface(MAONO_VAULT_EVENTS_ABI);
  const receiptCache = new Map<string, ethers.TransactionReceipt | null>();
  const blockCache = new Map<number, { hash: string | null; timestamp: Date }>();

  async function getReceiptCached(txHash: string) {
    if (!receiptCache.has(txHash)) {
      receiptCache.set(txHash, await provider!.getTransactionReceipt(txHash));
    }
    return receiptCache.get(txHash) ?? null;
  }

  async function getBlockCached(blockNumber: number) {
    if (!blockCache.has(blockNumber)) {
      const b = await provider!.getBlock(blockNumber);
      blockCache.set(blockNumber, {
        hash: b?.hash ?? null,
        timestamp: b ? new Date(Number(b.timestamp) * 1000) : new Date(),
      });
    }
    return blockCache.get(blockNumber)!;
  }

  const logs =
    latestBlock >= startBlock
      ? await provider.getLogs({
          address: input.contractAddress,
          fromBlock: startBlock,
          toBlock: latestBlock,
        })
      : [];

  const canonicalEventKeys = new Map<string, { blockNumber: number; blockHash: string | null }>();
  let processedEvents = 0;
  let newlyInserted = 0;
  let promotedToCompleted = 0;
  let orphanedCount = 0;
  let pendingConfirmation = 0;

  for (const log of logs) {
    if (log.address.toLowerCase() !== input.contractAddress.toLowerCase()) continue;
    let parsed: ethers.LogDescription | null = null;
    try {
      parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
    } catch {
      continue;
    }
    if (!parsed) continue;

    const eventName = parsed.name;
    if (!['Deposit', 'Withdraw', 'UpkeepCollected', 'MtaaStaked', 'MtaaUnstaked'].includes(eventName)) {
      continue;
    }

    const txHash = log.transactionHash;
    const blockNumber = Number(log.blockNumber);
    const logIndex = Number((log as { index?: number; logIndex?: number }).index ?? (log as { logIndex?: number }).logIndex ?? 0);
    const eventKey = buildVaultEventKey(input.chainId, txHash, logIndex);

    const receipt = await getReceiptCached(txHash);
    if (!receipt || receipt.status !== 1) continue;

    const blockMeta = await getBlockCached(blockNumber);
    const logBlockHash = (log as { blockHash?: string }).blockHash ?? blockMeta.hash ?? null;
    canonicalEventKeys.set(eventKey, { blockNumber, blockHash: logBlockHash });

    const isConfirmed = blockNumber <= safeToBlock;
    const status: 'completed' | 'pending_confirmation' = isConfirmed ? 'completed' : 'pending_confirmation';
    if (!isConfirmed) pendingConfirmation += 1;
    processedEvents += 1;

    let transactionType: string = 'deposit';
    let tokenSymbol = input.tokenSymbol;
    let amount = '0';
    let sharesMinted: string | null = null;
    let sharesBurned: string | null = null;
    let fromAddress = '';

    if (eventName === 'Deposit') {
      transactionType = 'deposit';
      amount = ethers.formatUnits(BigInt(parsed.args.assets), assetDecimals);
      sharesMinted = ethers.formatUnits(BigInt(parsed.args.shares), shareDecimals);
      fromAddress = String(parsed.args.sender);
    } else if (eventName === 'Withdraw') {
      transactionType = 'withdrawal';
      amount = ethers.formatUnits(BigInt(parsed.args.assets), assetDecimals);
      sharesBurned = ethers.formatUnits(BigInt(parsed.args.shares), shareDecimals);
      fromAddress = String(parsed.args.receiver);
    } else if (eventName === 'UpkeepCollected') {
      transactionType = 'fee_collection';
      tokenSymbol = 'MTAA';
      amount = ethers.formatUnits(BigInt(parsed.args.upkeepAmount), 18);
      fromAddress = String(parsed.args.payer);
    } else if (eventName === 'MtaaStaked') {
      transactionType = 'mtaa_stake';
      tokenSymbol = 'MTAA';
      amount = ethers.formatUnits(BigInt(parsed.args.amount), 18);
    } else if (eventName === 'MtaaUnstaked') {
      transactionType = 'mtaa_unstake';
      tokenSymbol = 'MTAA';
      amount = ethers.formatUnits(BigInt(parsed.args.amount), 18);
    }

    const existing = await store.findByEventKey(eventKey);
    if (existing) {
      if (existing.status === 'pending_confirmation' && isConfirmed) {
        if (await store.markConfirmed(eventKey, blockNumber, logBlockHash)) {
          promotedToCompleted += 1;
        }
      }
    } else {
      const inserted = await store.insertTransaction({
        vaultId: input.vaultId,
        userId: input.userId,
        transactionType,
        tokenSymbol,
        amount,
        valueUSD: '0',
        transactionHash: txHash,
        chainId: input.chainId,
        blockNumber,
        blockHash: logBlockHash,
        logIndex,
        eventKey,
        sharesMinted,
        sharesBurned,
        status,
        provider: 'maono_vault_onchain',
        fromAddress,
        timestamp: blockMeta.timestamp,
        metadata: {
          eventName,
          contractAddress: input.contractAddress,
        },
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      if (inserted) newlyInserted += 1;
    }
  }

  if (latestBlock >= startBlock) {
    const storedInRange = await store.getIndexedEventsInRange(input.vaultId, input.chainId, startBlock, latestBlock);
    for (const stored of storedInRange) {
      const canonical = canonicalEventKeys.get(stored.eventKey);
      if (
        !canonical ||
        (stored.blockHash && canonical.blockHash && stored.blockHash.toLowerCase() !== canonical.blockHash.toLowerCase())
      ) {
        if (await store.markOrphaned(stored.eventKey, 'MaonoVault event orphaned during reorg verification')) {
          orphanedCount += 1;
        }
      }
    }
  }

  const pendingRows = await store.getPendingConfirmationEvents(input.vaultId, input.chainId);
  for (const pending of pendingRows) {
    if (canonicalEventKeys.has(pending.eventKey) || pending.blockNumber === null || !pending.transactionHash) {
      continue;
    }
    const [receipt, blockMeta] = await Promise.all([
      getReceiptCached(pending.transactionHash),
      getBlockCached(pending.blockNumber),
    ]);
    const hashMismatch =
      Boolean(pending.blockHash) &&
      Boolean(blockMeta.hash) &&
      pending.blockHash!.toLowerCase() !== blockMeta.hash!.toLowerCase();

    if (!receipt || receipt.status !== 1 || hashMismatch) {
      if (await store.markOrphaned(pending.eventKey, 'Pending MaonoVault event orphaned')) {
        orphanedCount += 1;
      }
      continue;
    }
    if (pending.blockNumber <= safeToBlock) {
      if (await store.markConfirmed(pending.eventKey, pending.blockNumber, blockMeta.hash ?? pending.blockHash)) {
        promotedToCompleted += 1;
      }
    } else {
      pendingConfirmation += 1;
    }
  }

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
    processedEvents,
    newlyInserted,
    promotedToCompleted,
    orphanedCount,
    pendingConfirmation,
  };
}

export async function reconcileMaonoVault(
  input: {
    vaultId: string;
    contractAddress: string | null;
    chainId: number;
    currency: string;
    assetDecimals?: number;
    ownerWalletAddress?: string | null;
    databaseBalance?: string | null;
    staleAfterMs?: number;
    confirmations?: number;
  },
  deps?: {
    provider?: ethers.Provider;
    getVaultTransactions?: (vaultId: string) => Promise<Array<typeof vaultTransactions.$inferSelect>>;
    getCursor?: (contractAddress: string) => Promise<{ lastProcessedBlock: number; updatedAt: Date } | null>;
  },
): Promise<MaonoVaultReconciliationReport> {
  const assetDecimals = input.assetDecimals ?? 18;
  const shareDecimals = assetDecimals + 3;
  const discrepancies: ReconciliationDiscrepancy[] = [];

  const txs = deps?.getVaultTransactions
    ? await deps.getVaultTransactions(input.vaultId)
    : await db.select().from(vaultTransactions).where(eq(vaultTransactions.vaultId, input.vaultId));

  let depositedWei = 0n;
  let withdrawnWei = 0n;
  let indexedSharesMintedWei = 0n;
  let indexedSharesBurnedWei = 0n;
  let pendingCount = 0;

  for (const tx of txs) {
    if (tx.status === 'orphaned') continue;
    if (tx.status === 'pending_confirmation') pendingCount += 1;
    if (tx.status !== 'completed') continue;

    if (tx.transactionType === 'deposit') {
      depositedWei += ethers.parseUnits(String(tx.amount || '0'), assetDecimals);
      if (tx.sharesMinted) indexedSharesMintedWei += ethers.parseUnits(String(tx.sharesMinted), shareDecimals);
    } else if (tx.transactionType === 'withdrawal') {
      withdrawnWei += ethers.parseUnits(String(tx.amount || '0'), assetDecimals);
      if (tx.sharesBurned) indexedSharesBurnedWei += ethers.parseUnits(String(tx.sharesBurned), shareDecimals);
    }
  }

  const netContributedWei = depositedWei > withdrawnWei ? depositedWei - withdrawnWei : 0n;
  const indexedNetSharesWei =
    indexedSharesMintedWei > indexedSharesBurnedWei ? indexedSharesMintedWei - indexedSharesBurnedWei : 0n;

  const emptyAccounting: YieldVaultAccounting = {
    vaultId: input.vaultId,
    currency: input.currency,
    assetDecimals,
    shareDecimals,
    depositedCapital: ethers.formatUnits(depositedWei, assetDecimals),
    withdrawnCapital: ethers.formatUnits(withdrawnWei, assetDecimals),
    netContributedCapital: ethers.formatUnits(netContributedWei, assetDecimals),
    shareBalance: ethers.formatUnits(indexedNetSharesWei, shareDecimals),
    totalSupply: '0',
    sharePrice: '1.0',
    userPositionNav: '0',
    totalVaultNav: '0',
    currentNav: '0',
    totalVaultAssets: '0',
    realizedYield: '0',
    unrealizedNavChange: '0',
    redeemableShares: '0',
    redeemableAssets: '0',
    fees: {
      feeAsset: 'MTAA',
      monthlyUpkeepMtaa: '0',
      upkeepDiscountPct: 0,
      totalUpkeepPaidMtaa: '0',
      totalBurnedMtaa: '0',
      totalToTreasuryMtaa: '0',
      nextUpkeepDueAt: null,
      mtaaStaked: '0',
      eligibleStakedMtaa: '0',
    },
    restrictions: {
      vaultStatus: 'ACTIVE',
      paused: false,
      exitsOpen: true,
      exitGracePeriodSeconds: 90 * 86400,
      pauseStartTime: 0,
    },
    strategy: {
      protocol: 'MaonoVault (Self-contained ERC-4626)',
      status: 'external_adapters_unavailable',
      disclosure:
        'MaonoVault holds underlying assets inside the ERC-4626 contract. External DeFi yield adapters are not yet connected on-chain.',
    },
  };

  if (!input.contractAddress || !/^0x[a-fA-F0-9]{40}$/.test(input.contractAddress)) {
    discrepancies.push({
      code: 'INVALID_VAULT_REFERENCE',
      severity: 'critical',
      message: 'Yield vault has no deployed contract address',
    });
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: null,
      lastVerifiedAt: null,
      discrepancies,
      accounting: emptyAccounting,
    };
  }

  let provider = deps?.provider;
  if (!provider) {
    const rpcUrl = resolveRpcUrlForChain(input.chainId);
    if (rpcUrl) provider = new ethers.JsonRpcProvider(rpcUrl);
  }

  const cursor = deps?.getCursor
    ? await deps.getCursor(input.contractAddress)
    : await (async () => {
        const [row] = await db
          .select({ lastProcessedBlock: treasuryEventCursors.lastProcessedBlock, updatedAt: treasuryEventCursors.updatedAt })
          .from(treasuryEventCursors)
          .where(eq(treasuryEventCursors.contractAddress, input.contractAddress!.toLowerCase()))
          .limit(1);
        return row ? { lastProcessedBlock: Number(row.lastProcessedBlock), updatedAt: row.updatedAt } : null;
      })();

  if (!provider) {
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: cursor?.lastProcessedBlock ?? null,
      lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : null,
      discrepancies,
      accounting: emptyAccounting,
    };
  }

  try {
    const vaultContract = new ethers.Contract(input.contractAddress, MAONO_VAULT_READ_ABI, provider);
    const holder = input.ownerWalletAddress && /^0x[a-fA-F0-9]{40}$/.test(input.ownerWalletAddress)
      ? input.ownerWalletAddress
      : ethers.ZeroAddress;

    const [
      assetAddr,
      onChainShareDecimals,
      totalAssetsWei,
      totalSupplyWei,
      holderSharesWei,
      oneShareAssetsWei,
      maxRedeemWei,
      isPaused,
      pauseStart,
      gracePeriod,
      exitsOpen,
      monthlyUpkeepWei,
      discountPct,
      metrics,
      mtaaStakedWei,
      eligibleMtaaWei,
      latestBlock,
    ] = await Promise.all([
      vaultContract.asset() as Promise<string>,
      vaultContract.decimals() as Promise<bigint>,
      vaultContract.totalAssets() as Promise<bigint>,
      vaultContract.totalSupply() as Promise<bigint>,
      holder !== ethers.ZeroAddress ? (vaultContract.balanceOf(holder) as Promise<bigint>) : Promise.resolve(0n),
      vaultContract.convertToAssets(10n ** BigInt(shareDecimals)) as Promise<bigint>,
      holder !== ethers.ZeroAddress ? (vaultContract.maxRedeem(holder) as Promise<bigint>) : Promise.resolve(0n),
      vaultContract.paused() as Promise<boolean>,
      vaultContract.pauseStartTime() as Promise<bigint>,
      vaultContract.EXIT_GRACE_PERIOD() as Promise<bigint>,
      vaultContract.exitsOpen() as Promise<boolean>,
      vaultContract.getMonthlyUpkeepCost() as Promise<bigint>,
      vaultContract.getUpkeepDiscountPct() as Promise<bigint>,
      vaultContract.getVaultMetrics() as Promise<[bigint, bigint, bigint, bigint, bigint]>,
      vaultContract.mtaaStaked() as Promise<bigint>,
      vaultContract.eligibleStakedMtaa() as Promise<bigint>,
      provider.getBlockNumber(),
    ]);

    const actualShareDec = Number(onChainShareDecimals);
    const [holderNavWei, redeemableAssetsWei, tokenBalanceWei] = await Promise.all([
      holderSharesWei > 0n ? (vaultContract.convertToAssets(holderSharesWei) as Promise<bigint>) : Promise.resolve(0n),
      maxRedeemWei > 0n ? (vaultContract.previewRedeem(maxRedeemWei) as Promise<bigint>) : Promise.resolve(0n),
      new ethers.Contract(assetAddr, ERC20_BALANCE_ABI, provider).balanceOf(input.contractAddress) as Promise<bigint>,
    ]);

    if (tokenBalanceWei !== totalAssetsWei) {
      discrepancies.push({
        code: tokenBalanceWei < totalAssetsWei ? 'TOKEN_BALANCE_DEFICIT' : 'UNEXPECTED_DIRECT_TRANSFER',
        severity: tokenBalanceWei < totalAssetsWei ? 'critical' : 'warning',
        message: 'ERC20 balance differs from MaonoVault totalAssets()',
        expected: ethers.formatUnits(totalAssetsWei, assetDecimals),
        actual: ethers.formatUnits(tokenBalanceWei, assetDecimals),
      });
    }

    if (holder !== ethers.ZeroAddress && indexedNetSharesWei !== holderSharesWei) {
      discrepancies.push({
        code: 'MISSING_EVENTS',
        severity: 'critical',
        message: 'Indexed ERC-4626 shares do not match on-chain balanceOf(owner)',
        expected: ethers.formatUnits(holderSharesWei, actualShareDec),
        actual: ethers.formatUnits(indexedNetSharesWei, actualShareDec),
      });
    }

    // Signed unrealized NAV change (currentNav - netContributedCapital); NOT treated as realizedYield
    const unrealizedSignedWei = holderNavWei - (depositedWei - withdrawnWei);
    const unrealizedStr =
      unrealizedSignedWei < 0n
        ? `-${ethers.formatUnits(-unrealizedSignedWei, assetDecimals)}`
        : ethers.formatUnits(unrealizedSignedWei, assetDecimals);

    const statusIdx = Number(metrics[0]);
    const vaultStatus = statusIdx === 1 ? 'HIBERNATING' : statusIdx === 2 ? 'CLOSED' : 'ACTIVE';

    const confirmations = input.confirmations ?? DEFAULT_CONFIRMATIONS;
    const staleAfterMs = input.staleAfterMs ?? 5 * 60 * 1000;
    const safeHead = Math.max(0, latestBlock - confirmations);
    const isStale = !cursor || cursor.lastProcessedBlock < safeHead || Date.now() - cursor.updatedAt.getTime() > staleAfterMs;

    let freshnessState: ReconciliationFreshnessState = 'verified';
    if (discrepancies.length > 0) freshnessState = 'reconciliation_required';
    else if (pendingCount > 0) freshnessState = 'pending_confirmation';
    else if (isStale) freshnessState = 'stale';

    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState,
      lastVerifiedBlock: cursor?.lastProcessedBlock ?? latestBlock,
      lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : new Date().toISOString(),
      discrepancies,
      accounting: {
        vaultId: input.vaultId,
        currency: input.currency,
        assetDecimals,
        shareDecimals: actualShareDec,
        depositedCapital: ethers.formatUnits(depositedWei, assetDecimals),
        withdrawnCapital: ethers.formatUnits(withdrawnWei, assetDecimals),
        netContributedCapital: ethers.formatUnits(netContributedWei, assetDecimals),
        shareBalance: ethers.formatUnits(holderSharesWei, actualShareDec),
        totalSupply: ethers.formatUnits(totalSupplyWei, actualShareDec),
        sharePrice: ethers.formatUnits(oneShareAssetsWei, assetDecimals),
        userPositionNav: ethers.formatUnits(holderNavWei, assetDecimals),
        totalVaultNav: ethers.formatUnits(totalAssetsWei, assetDecimals),
        currentNav: ethers.formatUnits(holderNavWei, assetDecimals),
        totalVaultAssets: ethers.formatUnits(totalAssetsWei, assetDecimals),
        realizedYield: '0',
        unrealizedNavChange: unrealizedStr,
        redeemableShares: ethers.formatUnits(maxRedeemWei, actualShareDec),
        redeemableAssets: ethers.formatUnits(redeemableAssetsWei, assetDecimals),
        fees: {
          feeAsset: 'MTAA',
          monthlyUpkeepMtaa: ethers.formatUnits(monthlyUpkeepWei, 18),
          upkeepDiscountPct: Number(discountPct),
          totalUpkeepPaidMtaa: ethers.formatUnits(metrics[2], 18),
          totalBurnedMtaa: ethers.formatUnits(metrics[3], 18),
          totalToTreasuryMtaa: ethers.formatUnits(metrics[4], 18),
          nextUpkeepDueAt: new Date(Number(metrics[1]) * 1000).toISOString(),
          mtaaStaked: ethers.formatUnits(mtaaStakedWei, 18),
          eligibleStakedMtaa: ethers.formatUnits(eligibleMtaaWei, 18),
        },
        restrictions: {
          vaultStatus,
          paused: isPaused,
          exitsOpen,
          exitGracePeriodSeconds: Number(gracePeriod),
          pauseStartTime: Number(pauseStart),
        },
        strategy: {
          protocol: 'MaonoVault (Self-contained ERC-4626)',
          status: 'active_idle_erc4626',
          disclosure:
            'Shares represent proportional claims on ERC-4626 vault assets. External DeFi yield adapters are not yet attached on-chain.',
        },
      },
    };
  } catch {
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: cursor?.lastProcessedBlock ?? null,
      lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : null,
      discrepancies,
      accounting: emptyAccounting,
    };
  }
}
