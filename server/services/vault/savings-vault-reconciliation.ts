import { ethers } from 'ethers';
import { eq } from 'drizzle-orm';
import { db } from '../../db';
import { treasuryEventCursors, vaultTransactions } from '../../../shared/schema';
import { resolveRpcUrlForChain } from './vault-deployment-verifier';
import { DEFAULT_CONFIRMATIONS } from './savings-vault-indexer';

export type ReconciliationFreshnessState =
  | 'verified'
  | 'pending_confirmation'
  | 'stale'
  | 'reconciliation_required'
  | 'unavailable';

export type DiscrepancyCode =
  | 'INVALID_VAULT_REFERENCE'
  | 'UNSUPPORTED_ASSET'
  | 'MISSING_EVENTS'
  | 'PRINCIPAL_DISCREPANCY'
  | 'UNEXPECTED_DIRECT_TRANSFER'
  | 'TOKEN_BALANCE_DEFICIT'
  | 'DB_PROJECTION_DRIFT';

export interface ReconciliationDiscrepancy {
  code: DiscrepancyCode;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  expected?: string;
  actual?: string;
}

export interface CanonicalSavingsAccounting {
  vaultId: string;
  currency: string;
  decimals: number;
  totalPrincipalDeposited: string;
  totalPrincipalWithdrawn: string;
  activePrincipal: string;
  lockedPrincipal: string;
  maturedPrincipal: string;
  withdrawablePrincipal: string;
  pendingWithdrawals: string;
  failedWithdrawals: string;
  currentNav: string;
  realizedYield: string;
  accruedYield: string;
  withdrawalSources?: {
    completedEventCount: number;
    pendingSubmissionCount: number;
    pendingConfirmationCount: number;
    failedCount: number;
    orphanedCount: number;
  };
}

export interface SavingsVaultReconciliationReport {
  vaultId: string;
  contractAddress: string | null;
  chainId: number;
  freshnessState: ReconciliationFreshnessState;
  lastVerifiedBlock: number | null;
  lastVerifiedAt: string | null;
  onChainSnapshot: {
    activePrincipal: string;
    withdrawableAmount: string;
    tokenBalance: string;
    totalPrincipalDeposited: string;
    totalPrincipalWithdrawn: string;
    paused: boolean;
    isClosed: boolean;
    assetAddress: string;
  } | null;
  indexedSnapshot: {
    totalDeposited: string;
    totalWithdrawn: string;
    activePrincipal: string;
    pendingConfirmationCount: number;
  };
  databaseBalanceProjection: string;
  discrepancies: ReconciliationDiscrepancy[];
  accounting: CanonicalSavingsAccounting;
}

const RECONCILE_VAULT_ABI = [
  'function asset() view returns (address)',
  'function activePrincipal() view returns (uint256)',
  'function withdrawableAmount() view returns (uint256)',
  'function totalPrincipalDeposited() view returns (uint256)',
  'function totalPrincipalWithdrawn() view returns (uint256)',
  'function paused() view returns (bool)',
  'function isClosed() view returns (bool)',
];

const ERC20_BALANCE_ABI = ['function balanceOf(address account) view returns (uint256)'];

export interface ReconcileSavingsVaultInput {
  vaultId: string;
  contractAddress: string | null;
  chainId: number;
  currency: string;
  decimals?: number;
  expectedAssetAddress?: string;
  databaseBalance?: string | null;
  staleAfterMs?: number;
  confirmations?: number;
}

export interface ReconcileDataSource {
  getVaultTransactions(vaultId: string): Promise<Array<typeof vaultTransactions.$inferSelect>>;
  getCursor(contractAddress: string): Promise<{ lastProcessedBlock: number; updatedAt: Date } | null>;
}

const defaultReconcileSource: ReconcileDataSource = {
  async getVaultTransactions(vaultId: string) {
    return db.select().from(vaultTransactions).where(eq(vaultTransactions.vaultId, vaultId));
  },
  async getCursor(contractAddress: string) {
    const [row] = await db
      .select({
        lastProcessedBlock: treasuryEventCursors.lastProcessedBlock,
        updatedAt: treasuryEventCursors.updatedAt,
      })
      .from(treasuryEventCursors)
      .where(eq(treasuryEventCursors.contractAddress, contractAddress.toLowerCase()))
      .limit(1);
    return row
      ? { lastProcessedBlock: Number(row.lastProcessedBlock), updatedAt: row.updatedAt }
      : null;
  },
};

function toUnits(value: string | number | null | undefined, decimals: number): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  try {
    return ethers.parseUnits(String(value), decimals);
  } catch {
    return 0n;
  }
}

export function computeSavingsAccounting(params: {
  vaultId: string;
  currency: string;
  decimals: number;
  txs: Array<
    Pick<typeof vaultTransactions.$inferSelect, 'transactionType' | 'status' | 'amount'> & {
      transactionHash?: string | null;
    }
  >;
  onChainActivePrincipalWei?: bigint | null;
  onChainWithdrawableWei?: bigint | null;
  isPaused?: boolean;
}): CanonicalSavingsAccounting {
  const { vaultId, currency, decimals, txs } = params;

  let depositedWei = 0n;
  let withdrawnWei = 0n;
  let pendingWithdrawalsWei = 0n;
  let failedWithdrawalsWei = 0n;
  let completedEventCount = 0;
  let pendingSubmissionCount = 0;
  let pendingConfirmationCount = 0;
  let failedCount = 0;
  let orphanedCount = 0;

  // Track completed withdrawal txHashes so a pending submission record with the
  // same txHash is never double-counted after the on-chain event settles.
  const completedWithdrawalHashes = new Set<string>();
  for (const tx of txs) {
    if (tx.transactionType === 'withdrawal' && tx.status === 'completed' && tx.transactionHash) {
      completedWithdrawalHashes.add(tx.transactionHash.toLowerCase());
    }
  }

  for (const tx of txs) {
    if (tx.status === 'orphaned') {
      orphanedCount += 1;
      continue;
    }
    const amtWei = toUnits(tx.amount, decimals);
    if (tx.transactionType === 'deposit') {
      if (tx.status === 'completed') depositedWei += amtWei;
    } else if (tx.transactionType === 'withdrawal') {
      if (tx.status === 'completed') {
        withdrawnWei += amtWei;
        completedEventCount += 1;
      } else if (tx.status === 'pending' || tx.status === 'pending_confirmation') {
        const hashLower = tx.transactionHash ? tx.transactionHash.toLowerCase() : null;
        if (hashLower && completedWithdrawalHashes.has(hashLower)) {
          continue; // Superseded by settled on-chain withdrawal event
        }
        pendingWithdrawalsWei += amtWei;
        if (tx.status === 'pending_confirmation') pendingConfirmationCount += 1;
        else pendingSubmissionCount += 1;
      } else if (tx.status === 'failed') {
        failedWithdrawalsWei += amtWei;
        failedCount += 1;
      }
    }
  }

  const indexedActiveWei = depositedWei > withdrawnWei ? depositedWei - withdrawnWei : 0n;
  const authoritativeActiveWei =
    params.onChainActivePrincipalWei !== undefined && params.onChainActivePrincipalWei !== null
      ? params.onChainActivePrincipalWei
      : indexedActiveWei;

  // For idle SavingsVault: withdrawable respects contract maturity & pause rules;
  // maturedPrincipal = withdrawable when unpaused, lockedPrincipal = active - matured.
  const contractWithdrawableWei =
    params.onChainWithdrawableWei !== undefined && params.onChainWithdrawableWei !== null
      ? params.onChainWithdrawableWei
      : params.isPaused
      ? 0n
      : authoritativeActiveWei;

  const withdrawableAfterPendingWei =
    contractWithdrawableWei > pendingWithdrawalsWei
      ? contractWithdrawableWei - pendingWithdrawalsWei
      : 0n;

  const lockedWei =
    authoritativeActiveWei > contractWithdrawableWei
      ? authoritativeActiveWei - contractWithdrawableWei
      : 0n;

  return {
    vaultId,
    currency,
    decimals,
    totalPrincipalDeposited: ethers.formatUnits(depositedWei, decimals),
    totalPrincipalWithdrawn: ethers.formatUnits(withdrawnWei, decimals),
    activePrincipal: ethers.formatUnits(authoritativeActiveWei, decimals),
    lockedPrincipal: ethers.formatUnits(lockedWei, decimals),
    maturedPrincipal: ethers.formatUnits(contractWithdrawableWei, decimals),
    withdrawablePrincipal: ethers.formatUnits(withdrawableAfterPendingWei, decimals),
    pendingWithdrawals: ethers.formatUnits(pendingWithdrawalsWei, decimals),
    failedWithdrawals: ethers.formatUnits(failedWithdrawalsWei, decimals),
    // Idle SavingsVault: NAV equals verified active principal, yield is strictly 0
    currentNav: ethers.formatUnits(authoritativeActiveWei, decimals),
    realizedYield: '0',
    accruedYield: '0',
    withdrawalSources: {
      completedEventCount,
      pendingSubmissionCount,
      pendingConfirmationCount,
      failedCount,
      orphanedCount,
    },
  };
}

export async function reconcileSavingsVault(
  input: ReconcileSavingsVaultInput,
  deps?: { provider?: ethers.Provider; store?: ReconcileDataSource },
): Promise<SavingsVaultReconciliationReport> {
  const decimals = input.decimals ?? 18;
  const store = deps?.store ?? defaultReconcileSource;
  const txs = await store.getVaultTransactions(input.vaultId);
  const dbProjection = input.databaseBalance ?? '0';
  const discrepancies: ReconciliationDiscrepancy[] = [];

  const pendingConfirmationCount = txs.filter(
    (t) => t.status === 'pending_confirmation',
  ).length;

  const indexedAccounting = computeSavingsAccounting({
    vaultId: input.vaultId,
    currency: input.currency,
    decimals,
    txs,
  });

  if (!input.contractAddress || !/^0x[a-fA-F0-9]{40}$/.test(input.contractAddress)) {
    discrepancies.push({
      code: 'INVALID_VAULT_REFERENCE',
      severity: 'critical',
      message: 'Vault has no valid deployed contract address',
    });
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: null,
      lastVerifiedAt: null,
      onChainSnapshot: null,
      indexedSnapshot: {
        totalDeposited: indexedAccounting.totalPrincipalDeposited,
        totalWithdrawn: indexedAccounting.totalPrincipalWithdrawn,
        activePrincipal: indexedAccounting.activePrincipal,
        pendingConfirmationCount,
      },
      databaseBalanceProjection: dbProjection,
      discrepancies,
      accounting: indexedAccounting,
    };
  }

  let provider = deps?.provider;
  if (!provider) {
    const rpcUrl = resolveRpcUrlForChain(input.chainId);
    if (rpcUrl) {
      provider = new ethers.JsonRpcProvider(rpcUrl);
    }
  }

  const cursor = await store.getCursor(input.contractAddress);

  if (!provider) {
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: cursor?.lastProcessedBlock ?? null,
      lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : null,
      onChainSnapshot: null,
      indexedSnapshot: {
        totalDeposited: indexedAccounting.totalPrincipalDeposited,
        totalWithdrawn: indexedAccounting.totalPrincipalWithdrawn,
        activePrincipal: indexedAccounting.activePrincipal,
        pendingConfirmationCount,
      },
      databaseBalanceProjection: dbProjection,
      discrepancies,
      accounting: indexedAccounting,
    };
  }

  const vaultContract = new ethers.Contract(input.contractAddress, RECONCILE_VAULT_ABI, provider);
  let assetAddress: string;
  let onChainActiveWei: bigint;
  let onChainWithdrawableWei: bigint;
  let onChainDepositedWei: bigint;
  let onChainWithdrawnWei: bigint;
  let isPaused: boolean;
  let isClosed: boolean;
  let latestBlock: number;
  let tokenBalanceWei: bigint;

  try {
    [
      assetAddress,
      onChainActiveWei,
      onChainWithdrawableWei,
      onChainDepositedWei,
      onChainWithdrawnWei,
      isPaused,
      isClosed,
      latestBlock,
    ] = await Promise.all([
      vaultContract.asset() as Promise<string>,
      vaultContract.activePrincipal() as Promise<bigint>,
      vaultContract.withdrawableAmount() as Promise<bigint>,
      vaultContract.totalPrincipalDeposited() as Promise<bigint>,
      vaultContract.totalPrincipalWithdrawn() as Promise<bigint>,
      vaultContract.paused() as Promise<boolean>,
      vaultContract.isClosed() as Promise<boolean>,
      provider.getBlockNumber(),
    ]);

    const tokenContract = new ethers.Contract(assetAddress, ERC20_BALANCE_ABI, provider);
    tokenBalanceWei = (await tokenContract.balanceOf(input.contractAddress)) as bigint;
  } catch {
    return {
      vaultId: input.vaultId,
      contractAddress: input.contractAddress,
      chainId: input.chainId,
      freshnessState: 'unavailable',
      lastVerifiedBlock: cursor?.lastProcessedBlock ?? null,
      lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : null,
      onChainSnapshot: null,
      indexedSnapshot: {
        totalDeposited: indexedAccounting.totalPrincipalDeposited,
        totalWithdrawn: indexedAccounting.totalPrincipalWithdrawn,
        activePrincipal: indexedAccounting.activePrincipal,
        pendingConfirmationCount,
      },
      databaseBalanceProjection: dbProjection,
      discrepancies,
      accounting: indexedAccounting,
    };
  }

  if (
    input.expectedAssetAddress &&
    assetAddress.toLowerCase() !== input.expectedAssetAddress.toLowerCase()
  ) {
    discrepancies.push({
      code: 'UNSUPPORTED_ASSET',
      severity: 'critical',
      message: 'On-chain vault asset does not match configured vault asset',
      expected: input.expectedAssetAddress,
      actual: assetAddress,
    });
  }

  const indexedActiveWei = toUnits(indexedAccounting.activePrincipal, decimals);
  const dbProjectionWei = toUnits(dbProjection, decimals);

  if (indexedActiveWei !== onChainActiveWei) {
    discrepancies.push({
      code: indexedActiveWei < onChainActiveWei ? 'MISSING_EVENTS' : 'PRINCIPAL_DISCREPANCY',
      severity: 'critical',
      message: 'Indexed event principal does not match contract activePrincipal()',
      expected: ethers.formatUnits(onChainActiveWei, decimals),
      actual: ethers.formatUnits(indexedActiveWei, decimals),
    });
  }

  // Unexpected direct token transfers must NEVER be auto-credited as user deposits
  if (tokenBalanceWei > onChainActiveWei) {
    discrepancies.push({
      code: 'UNEXPECTED_DIRECT_TRANSFER',
      severity: 'warning',
      message:
        'Vault ERC20 balance exceeds contract activePrincipal(); direct transfers are not credited as user deposits',
      expected: ethers.formatUnits(onChainActiveWei, decimals),
      actual: ethers.formatUnits(tokenBalanceWei, decimals),
    });
  } else if (tokenBalanceWei < onChainActiveWei) {
    discrepancies.push({
      code: 'TOKEN_BALANCE_DEFICIT',
      severity: 'critical',
      message: 'Vault ERC20 balance is below contract activePrincipal()',
      expected: ethers.formatUnits(onChainActiveWei, decimals),
      actual: ethers.formatUnits(tokenBalanceWei, decimals),
    });
  }

  if (dbProjectionWei !== onChainActiveWei) {
    discrepancies.push({
      code: 'DB_PROJECTION_DRIFT',
      severity: 'warning',
      message: 'Database balance projection differs from contract activePrincipal()',
      expected: ethers.formatUnits(onChainActiveWei, decimals),
      actual: ethers.formatUnits(dbProjectionWei, decimals),
    });
  }

  const hasCritical = discrepancies.some((d) => d.severity === 'critical');
  const hasWarning = discrepancies.some((d) => d.severity === 'warning');
  const staleAfterMs = input.staleAfterMs ?? 5 * 60 * 1000;
  const confirmations = input.confirmations ?? DEFAULT_CONFIRMATIONS;
  const safeHead = Math.max(0, latestBlock - confirmations);
  const isBehindSafeHead = !cursor || cursor.lastProcessedBlock < safeHead;
  const isStale =
    isBehindSafeHead ||
    Date.now() - cursor.updatedAt.getTime() > staleAfterMs;

  let freshnessState: ReconciliationFreshnessState = 'verified';
  if (hasCritical || hasWarning) {
    freshnessState = 'reconciliation_required';
  } else if (pendingConfirmationCount > 0) {
    freshnessState = 'pending_confirmation';
  } else if (isStale) {
    freshnessState = 'stale';
  }

  const reconciledAccounting = computeSavingsAccounting({
    vaultId: input.vaultId,
    currency: input.currency,
    decimals,
    txs,
    onChainActivePrincipalWei: onChainActiveWei,
    onChainWithdrawableWei: onChainWithdrawableWei,
    isPaused,
  });

  return {
    vaultId: input.vaultId,
    contractAddress: input.contractAddress,
    chainId: input.chainId,
    freshnessState,
    lastVerifiedBlock: cursor?.lastProcessedBlock ?? latestBlock,
    lastVerifiedAt: cursor?.updatedAt ? cursor.updatedAt.toISOString() : new Date().toISOString(),
    onChainSnapshot: {
      activePrincipal: ethers.formatUnits(onChainActiveWei, decimals),
      withdrawableAmount: ethers.formatUnits(onChainWithdrawableWei, decimals),
      tokenBalance: ethers.formatUnits(tokenBalanceWei, decimals),
      totalPrincipalDeposited: ethers.formatUnits(onChainDepositedWei, decimals),
      totalPrincipalWithdrawn: ethers.formatUnits(onChainWithdrawnWei, decimals),
      paused: isPaused,
      isClosed,
      assetAddress,
    },
    indexedSnapshot: {
      totalDeposited: indexedAccounting.totalPrincipalDeposited,
      totalWithdrawn: indexedAccounting.totalPrincipalWithdrawn,
      activePrincipal: indexedAccounting.activePrincipal,
      pendingConfirmationCount,
    },
    databaseBalanceProjection: dbProjection,
    discrepancies,
    accounting: reconciledAccounting,
  };
}
