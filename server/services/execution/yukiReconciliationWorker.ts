import { and, inArray, lt } from 'drizzle-orm';
import { ethers } from 'ethers';
import { db } from '../../db';
import { financialOperations } from '../../../shared/schema';
import { logger } from '../../utils/logger';
import { FinancialOperationService } from '../financialOperationService';
import { financialReconciliationService } from '../financialReconciliationService';
import { ccxtService } from '../ccxtService';

export interface YukiReconciliationStats {
  scanned: number;
  settled: number;
  failed: number;
  findingsOpened: number;
  errors: number;
}

export interface YukiReconciliationDeps {
  findPendingOperations: (cutoff: Date, limit: number) => Promise<Array<typeof financialOperations.$inferSelect>>;
  getEvmReceipt: (chainId: number, txHash: string) => Promise<{ status: number; blockNumber: number } | null>;
  getCexOrderStatus: (credentialId: string, userId: string, exchange: string, orderId: string) => Promise<{
    status: string;
    filled?: number;
    average?: number;
  } | null>;
  transitionOperation: FinancialOperationService['transitionOperation'];
  recordFinding: typeof financialReconciliationService.recordFinding;
}

const DEFAULT_MAX_BATCH = 50;
const STALE_PENDING_AGE_MS = 2 * 60 * 1000;

function getRpcUrlForChainId(chainId: number): string | undefined {
  switch (chainId) {
    case 42220:
      return process.env.CELO_RPC_URL || 'https://forno.celo.org';
    case 1:
      return process.env.ETHEREUM_RPC_URL;
    case 137:
      return process.env.POLYGON_RPC_URL;
    case 42161:
      return process.env.ARBITRUM_RPC_URL;
    case 10:
      return process.env.OPTIMISM_RPC_URL;
    case 56:
      return process.env.BSC_RPC_URL;
    default:
      return undefined;
  }
}

export class YukiReconciliationWorker {
  private readonly deps: YukiReconciliationDeps;

  constructor(deps?: Partial<YukiReconciliationDeps>) {
    const finOps = new FinancialOperationService();

    this.deps = {
      findPendingOperations:
        deps?.findPendingOperations ??
        (async (cutoff, limit) => {
          return db
            .select()
            .from(financialOperations)
            .where(
              and(
                inArray(financialOperations.status, ['settlement_pending', 'reconciliation_required']),
                inArray(financialOperations.destinationDomain, ['dex_swap', 'cex_order', 'bridge_transfer']),
                lt(financialOperations.updatedAt, cutoff)
              )
            )
            .limit(limit);
        }),
      getEvmReceipt:
        deps?.getEvmReceipt ??
        (async (chainId, txHash) => {
          const rpc = getRpcUrlForChainId(chainId);
          if (!rpc) return null;
          const provider = new ethers.JsonRpcProvider(rpc);
          const receipt = await provider.getTransactionReceipt(txHash);
          if (!receipt) return null;
          return { status: receipt.status ?? 0, blockNumber: receipt.blockNumber };
        }),
      getCexOrderStatus:
        deps?.getCexOrderStatus ??
        (async (credentialId, userId, _exchange, orderId) => {
          try {
            const client = await (await import('../cexCredentialManager')).cexCredentialManager.getClientForCredential(
              credentialId,
              userId
            );
            const order = await client.fetchOrder(orderId);
            return {
              status: String(order?.status || 'open'),
              filled: typeof order?.filled === 'number' ? order.filled : undefined,
              average: typeof order?.average === 'number' ? order.average : undefined,
            };
          } catch (error) {
            logger.warn('[YukiReconciliationWorker] CEX fetchOrder failed', { credentialId, orderId, error });
            return null;
          }
        }),
      transitionOperation: deps?.transitionOperation ?? finOps.transitionOperation.bind(finOps),
      recordFinding: deps?.recordFinding ?? financialReconciliationService.recordFinding.bind(financialReconciliationService),
    };
  }

  async runOnce(limit: number = DEFAULT_MAX_BATCH): Promise<YukiReconciliationStats> {
    const stats: YukiReconciliationStats = {
      scanned: 0,
      settled: 0,
      failed: 0,
      findingsOpened: 0,
      errors: 0,
    };

    const cutoff = new Date(Date.now() - STALE_PENDING_AGE_MS);
    const pending = await this.deps.findPendingOperations(cutoff, limit);
    stats.scanned = pending.length;

    for (const op of pending) {
      try {
        if (op.destinationDomain === 'dex_swap' && op.externalReference?.startsWith('0x')) {
          const chainId = Number((op as any).metadata?.chainId || 42220);
          const receipt = await this.deps.getEvmReceipt(chainId, op.externalReference);
          if (!receipt) {
            await this.deps.recordFinding({
              findingKey: `yuki:dex:missing_receipt:${op.id}`,
              domain: 'yuki_dex',
              ruleId: 'dex_receipt_missing',
              severity: 'high',
              operationId: op.id,
              expectedState: { status: 'settled', txHash: op.externalReference },
              observedState: { receipt: null },
              evidenceReferences: [op.externalReference],
              actor: 'yuki-reconciliation-worker',
            });
            stats.findingsOpened++;
            continue;
          }

          if (receipt.status === 1) {
            await this.deps.transitionOperation(op.id, 'settled', {
              actor: 'yuki-reconciliation-worker',
              externalReference: op.externalReference,
              details: {
                evidenceType: 'blockchain',
                evidenceReference: op.externalReference,
                blockNumber: receipt.blockNumber,
              },
            });
            stats.settled++;
          } else {
            await this.deps.transitionOperation(op.id, 'failed', {
              actor: 'yuki-reconciliation-worker',
              details: { reason: 'onchain_reverted', blockNumber: receipt.blockNumber },
            });
            stats.failed++;
          }
        } else if (op.destinationDomain === 'cex_order' && op.externalReference) {
          const meta = ((op as any).metadata || {}) as Record<string, any>;
          if (!meta.credentialId || !meta.userId) continue;

          const order = await this.deps.getCexOrderStatus(
            String(meta.credentialId),
            String(meta.userId),
            String(meta.exchange || ''),
            op.externalReference
          );
          if (!order) {
            await this.deps.recordFinding({
              findingKey: `yuki:cex:unverified_order:${op.id}`,
              domain: 'yuki_cex',
              ruleId: 'cex_order_unverified',
              severity: 'high',
              operationId: op.id,
              expectedState: { orderId: op.externalReference },
              observedState: { order: null },
              evidenceReferences: [op.externalReference],
              actor: 'yuki-reconciliation-worker',
            });
            stats.findingsOpened++;
            continue;
          }

          if (order.status === 'closed') {
            await this.deps.transitionOperation(op.id, 'settled', {
              actor: 'yuki-reconciliation-worker',
              externalReference: op.externalReference,
              details: {
                evidenceType: 'provider',
                evidenceReference: op.externalReference,
                filled: order.filled,
                average: order.average,
              },
            });
            stats.settled++;
          } else if (order.status === 'open' && typeof order.filled === 'number' && order.filled > 0) {
            await this.deps.recordFinding({
              findingKey: `yuki:cex:partial_fill:${op.id}:${String(order.filled)}`,
              domain: 'yuki_cex',
              ruleId: 'cex_order_partial_fill',
              severity: 'medium',
              operationId: op.id,
              expectedState: { orderId: op.externalReference, status: 'closed' },
              observedState: {
                status: order.status,
                filled: order.filled,
                average: order.average,
              },
              evidenceReferences: [op.externalReference],
              actor: 'yuki-reconciliation-worker',
            });
            stats.findingsOpened++;
          } else if (['canceled', 'cancelled', 'rejected', 'expired'].includes(order.status)) {
            await this.deps.transitionOperation(op.id, 'failed', {
              actor: 'yuki-reconciliation-worker',
              details: { reason: `exchange_order_${order.status}` },
            });
            stats.failed++;
          }
        }
      } catch (error) {
        stats.errors++;
        logger.error('[YukiReconciliationWorker] Error reconciling operation', {
          operationId: op.id,
          error,
        });
      }
    }

    return stats;
  }
}

export const yukiReconciliationWorker = new YukiReconciliationWorker();
