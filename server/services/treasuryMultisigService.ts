
import { currencyMatchesAsset, displaySymbol } from './assetRegistry';
import { ethers } from 'ethers';
import { db } from '../db';
import { 
  daos, 
  treasuryMultisigTransactions, 
  treasuryBudgetAllocations,
  treasuryAuditLog,
  daoMemberships,
  users,
  wallets,
  multisigWallets,
  proposalExecutionQueue
} from '../../shared/schema';
import { eq, and, desc, gte, lte, inArray, or, sql } from 'drizzle-orm';
import { Logger } from '../utils/logger';
import { AppError, ValidationError, NotFoundError } from '../middleware/errorHandler';
import { TreasuryService } from './treasuryService';
import { TreasuryOnchainService, treasuryOnchainService } from './treasuryOnchainService';
import { TreasuryValidationService } from './treasuryValidationService';

export class TreasuryMultisigService {
  
  /**
   * CRITICAL: Propose a treasury withdrawal with multi-sig requirements
   */
  async proposeWithdrawal(
    daoId: string,
    proposedBy: string,
    amount: string | number,
    recipient: string,
    purpose: string,
    currency: string = 'cUSD',
    proposalId?: string,
    requestedProposerAddress?: string,
  ) {
    try {
      const amountText = typeof amount === 'number' ? amount.toFixed(2) : amount.trim();
      if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(amountText)) {
        throw new ValidationError('Withdrawal amount must be a positive decimal with at most 2 places');
      }
      const [wholeAmount, fractionalAmount = ''] = amountText.split('.');
      const amountCents = BigInt(wholeAmount) * 100n + BigInt(fractionalAmount.padEnd(2, '0'));
      if (amountCents <= 0n || amountCents > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new ValidationError('Withdrawal amount is outside the supported range');
      }
      const amountNumber = Number(amountText);

      // Get DAO treasury settings
      const dao = await db.select().from(daos).where(eq(daos.id, daoId)).limit(1);
      if (!dao.length) throw new NotFoundError('DAO not found');

      const daoData = dao[0];

      let linkedExecution: typeof proposalExecutionQueue.$inferSelect | undefined;
      if (proposalId) {
        [linkedExecution] = await db.select()
          .from(proposalExecutionQueue)
          .where(and(
            eq(proposalExecutionQueue.daoId, daoId),
            eq(proposalExecutionQueue.proposalId, proposalId),
            eq(proposalExecutionQueue.status, 'settlement_pending'),
          ))
          .limit(1);
        const executionData = (linkedExecution?.executionData || {}) as Record<string, unknown>;
        if (!linkedExecution ||
            linkedExecution.executionType !== 'treasury_transfer' ||
            String(executionData.recipient || '').toLowerCase() !== recipient.toLowerCase() ||
            Number(executionData.amount) !== amountNumber ||
            String(executionData.currency || 'cUSD').toUpperCase() !== currency.toUpperCase()) {
          throw new ValidationError('Proposal does not have a matching approved treasury transfer awaiting settlement');
        }

        const [existingLink] = await db.select({ id: treasuryMultisigTransactions.id })
          .from(treasuryMultisigTransactions)
          .where(and(
            eq(treasuryMultisigTransactions.daoId, daoId),
            sql`${treasuryMultisigTransactions.metadata}->>'governanceProposalId' = ${proposalId}`,
          ))
          .limit(1);
        if (existingLink) throw new ValidationError('A multisig transaction is already linked to this proposal');
      }

      // CRITICAL: Check if proposer is elder or admin
      const membership = await db.select().from(daoMemberships)
        .where(and(
          eq(daoMemberships.daoId, daoId),
          eq(daoMemberships.userId, proposedBy),
          eq(daoMemberships.status, 'approved'),
          eq(daoMemberships.isBanned, false)
        ))
        .limit(1);

      if (!membership.length || !['elder', 'admin', 'owner', 'creator'].includes(membership[0].role || '')) {
        throw new ValidationError('Only elders and admins can propose treasury withdrawals');
      }

      if (await TreasuryService.isFrozen(daoId)) {
        throw new ValidationError('Treasury is frozen; new withdrawal proposals are temporarily blocked');
      }

      if (!daoData.chamaTreasuryAddress) {
        throw new ValidationError('A deployed ChamaTreasury contract is required before withdrawals can be proposed');
      }
      if (!ethers.isAddress(recipient)) {
        throw new ValidationError('Withdrawal recipient must be a valid wallet address');
      }

      const wallet = await db.select({
        id: multisigWallets.id,
        contractAddress: multisigWallets.contractAddress,
        chainId: multisigWallets.chainId,
        requiredSignatures: multisigWallets.requiredSignatures,
      })
        .from(multisigWallets)
        .where(and(
          eq(multisigWallets.daoId, daoId),
          eq(multisigWallets.isActive, true),
          sql`lower(${multisigWallets.contractAddress}) = lower(${daoData.chamaTreasuryAddress})`
        ))
        .limit(1);
      if (!wallet.length) {
        throw new ValidationError('The DAO treasury contract is not registered as an active multisig wallet');
      }
      const network = await treasuryOnchainService.getNetworkInfo();
      if (network.chainId !== wallet[0].chainId) {
        throw new ValidationError('Registered treasury wallet chain does not match the configured RPC network');
      }

      if (!daoData.treasuryMultisigEnabled) {
        throw new ValidationError('Treasury multisig must remain enabled for contract withdrawals');
      }

      const runtimeConfig = await treasuryOnchainService.getTreasuryRuntimeConfig(wallet[0].contractAddress);
      if (!currencyMatchesAsset(currency, runtimeConfig.stablecoin)) {
        throw new ValidationError(`This treasury holds ${displaySymbol(runtimeConfig.stablecoin)}; withdrawals must be in that asset`);
      }
      const amountWei = BigInt(TreasuryOnchainService.parseAmount(amountText, runtimeConfig.stablecoinDecimals));
      if (runtimeConfig.mode !== 1) {
        throw new ValidationError('Treasury must be activated in LIVE_VAULT mode before withdrawals can be proposed');
      }
      if (
        runtimeConfig.requiredSignatures < 2 ||
        runtimeConfig.requiredSignatures !== wallet[0].requiredSignatures ||
        runtimeConfig.signers.length < runtimeConfig.requiredSignatures
      ) {
        throw new ValidationError('On-chain multisig configuration is invalid or differs from the registered wallet');
      }

      const proposerWallets = await db.select({ address: wallets.address })
        .from(wallets)
        .where(and(eq(wallets.userId, proposedBy), eq(wallets.isActive, true)));
      const proposerAddress = proposerWallets
        .map((entry) => entry.address)
        .find((address) =>
          (!requestedProposerAddress ||
            address.toLowerCase() === requestedProposerAddress.toLowerCase()) &&
          runtimeConfig.signers.some(
            (signer) => signer.toLowerCase() === address.toLowerCase()
          )
        );
      if (!proposerAddress) {
        throw new ValidationError('Your account does not have a linked wallet that is an on-chain treasury signer');
      }

      const treasuryBalance = BigInt(
        await treasuryOnchainService.getTreasuryStablecoinBalance(wallet[0].contractAddress)
      );
      if (amountWei > treasuryBalance) {
        throw new ValidationError('Treasury has insufficient on-chain stablecoin balance');
      }

      // Apply the persisted DAO policy against the live contract balance.
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const dailySpent = await this.getDailySpending(daoId, today);
      const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      const monthlySpent = await this.getMonthlySpending(daoId, monthStart);
      const amountValidation = await TreasuryValidationService.validateTransferAmount(
        daoId,
        amountNumber,
        {
          treasuryBalanceUSD: Number(ethers.formatUnits(treasuryBalance, runtimeConfig.stablecoinDecimals)),
          dailySpentUSD: dailySpent,
          monthlySpentUSD: monthlySpent,
        },
      );
      if (!amountValidation.valid) {
        throw new ValidationError(amountValidation.reason || 'Treasury spending limit exceeded');
      }

      // Create multi-sig transaction
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

      const [transaction] = await db.insert(treasuryMultisigTransactions).values({
        daoId,
        multisigWalletId: wallet[0].id,
        proposedBy,
        transactionType: 'withdrawal',
        amount: amountNumber.toFixed(2),
        currency,
        recipient,
        purpose,
        requiredSignatures: runtimeConfig.requiredSignatures,
        currentSignatures: 0,
        signers: [],
        status: 'pending',
        metadata: {
          proposerAddress,
          ...(proposalId ? {
            governanceProposalId: proposalId,
            proposalExecutionQueueId: linkedExecution?.id,
          } : {}),
        },
        expiresAt
      }).returning();

      // Audit log
      await this.logAudit({
        daoId,
        actorId: proposedBy,
        action: 'withdrawal_proposed',
        amount: amountNumber,
        reason: purpose,
        multisigTxId: transaction.id,
        severity: amountNumber > 5000 ? 'high' : 'medium'
      });

      Logger.getLogger().info(`Treasury withdrawal proposed: ${transaction.id}, amount: ${amountText}, requires ${transaction.requiredSignatures} signatures`);

      return transaction;
    } catch (error: any) {
      Logger.getLogger().error('Treasury withdrawal proposal failed:', error);
      throw error;
    }
  }

  /**
   * Legacy detached signing is not supported by ChamaTreasury.
   */
  async signTransaction(txId: string, signerId: string) {
    void txId;
    void signerId;
    throw new ValidationError(
      'Treasury approvals must be confirmed by an authorized wallet on-chain; detached database signatures are not accepted'
    );
  }

  /**
   * Execute approved multi-sig transaction
   */
  async executeTransaction(
    txId: string,
    executorId: string,
  ): Promise<{ status: 'submitted'; transactionId: string; submittedTxHash: string }> {
    try {
      const tx = await db.select().from(treasuryMultisigTransactions)
        .where(eq(treasuryMultisigTransactions.id, txId))
        .limit(1);

      if (!tx.length) throw new NotFoundError('Transaction not found');
      const transaction = tx[0];

      if (transaction.status !== 'approved') {
        throw new ValidationError('Transaction is not approved');
      }

      throw new ValidationError(
        'On-chain treasury execution is not configured; the approved withdrawal remains pending until verified settlement is available',
      );
    } catch (error: any) {
      Logger.getLogger().error('Transaction execution failed:', error);
      throw error;
    }
  }

  /**
   * Budget enforcement - check spending against allocation
   */
  async checkBudgetCompliance(daoId: string, category: string, amount: number) {
    try {
      const now = new Date();
      
      const allocations = await db.select().from(treasuryBudgetAllocations)
        .where(and(
          eq(treasuryBudgetAllocations.daoId, daoId),
          eq(treasuryBudgetAllocations.category, category),
          eq(treasuryBudgetAllocations.isActive, true),
          lte(treasuryBudgetAllocations.periodStart, now),
          gte(treasuryBudgetAllocations.periodEnd, now)
        ))
        .limit(1);

      if (!allocations.length) {
        return { 
          compliant: false, 
          reason: `No active budget allocation for category: ${category}` 
        };
      }

      const allocation = allocations[0];
      const remaining = parseFloat(allocation.remainingAmount);

      if (amount > remaining) {
        return {
          compliant: false,
          reason: `Budget exceeded. Available: ${remaining}, Requested: ${amount}`,
          allocation
        };
      }

      return { compliant: true, allocation };
    } catch (error: any) {
      Logger.getLogger().error('Budget compliance check failed:', error);
      throw error;
    }
  }

  /**
   * Comprehensive audit logging
   */
  private async logAudit(data: {
    daoId: string;
    actorId: string;
    action: string;
    amount?: number;
    previousBalance?: number;
    newBalance?: number;
    category?: string;
    reason: string;
    multisigTxId?: string;
    transactionHash?: string;
    severity?: string;
  }) {
    await db.insert(treasuryAuditLog).values({
      ...data,
      amount: data.amount?.toString(),
      previousBalance: data.previousBalance?.toString(),
      newBalance: data.newBalance?.toString(),
      ipAddress: 'system', // Add actual IP if available
      metadata: { timestamp: new Date().toISOString() }
    });
  }

  /**
   * Get daily spending
   */
  private async getDailySpending(daoId: string, date: Date): Promise<number> {
    const endOfDay = new Date(date);
    endOfDay.setHours(23, 59, 59, 999);
    const now = new Date();

    const result = await db.select({
      total: sql<number>`COALESCE(SUM(CAST(${treasuryMultisigTransactions.amount} AS DECIMAL)), 0)`
    })
    .from(treasuryMultisigTransactions)
    .where(and(
      eq(treasuryMultisigTransactions.daoId, daoId),
      or(
        and(
          eq(treasuryMultisigTransactions.status, 'executed'),
          gte(treasuryMultisigTransactions.executedAt, date),
          lte(treasuryMultisigTransactions.executedAt, endOfDay),
        ),
        and(
          inArray(treasuryMultisigTransactions.status, ['pending', 'approved', 'submitted']),
          gte(treasuryMultisigTransactions.createdAt, date),
          gte(treasuryMultisigTransactions.expiresAt, now),
        ),
      ),
    ));

    return Number(result[0]?.total ?? 0);
  }

  private async getMonthlySpending(daoId: string, monthStart: Date): Promise<number> {
    const now = new Date();
    const result = await db.select({
      total: sql<number>`COALESCE(SUM(CAST(${treasuryMultisigTransactions.amount} AS DECIMAL)), 0)`,
    })
      .from(treasuryMultisigTransactions)
      .where(and(
        eq(treasuryMultisigTransactions.daoId, daoId),
        or(
          and(
            eq(treasuryMultisigTransactions.status, 'executed'),
            gte(treasuryMultisigTransactions.executedAt, monthStart),
            lte(treasuryMultisigTransactions.executedAt, now),
          ),
          and(
            inArray(treasuryMultisigTransactions.status, ['pending', 'approved', 'submitted']),
            gte(treasuryMultisigTransactions.createdAt, monthStart),
            gte(treasuryMultisigTransactions.expiresAt, now),
          ),
        ),
      ));

    return Number(result[0]?.total ?? 0);
  }

  /**
   * PHASE 3: Get transaction with approval details (for UI display)
   * Includes timelock status, approval count, remaining approvals
   */
  async getTransactionWithDetails(txId: string) {
    try {
      const tx = await db.select().from(treasuryMultisigTransactions)
        .where(eq(treasuryMultisigTransactions.id, txId))
        .limit(1);

      if (!tx.length) throw new NotFoundError('Transaction not found');
      
      const transaction = tx[0];
      const signers = (transaction.signers as any[]) || [];
      
      const now = new Date();
      const isExpired = new Date(transaction.expiresAt!) < now;
      const isExecutable = transaction.status === 'approved' && !isExpired;

      return {
        ...transaction,
        approvalCount: signers.length,
        remainingApprovals: Math.max(0, transaction.requiredSignatures - signers.length),
        isExecutable,
        isExpired,
        approvers: signers.map((s: any) => s.userId),
        timeUntilExpiry: Math.max(0, new Date(transaction.expiresAt!).getTime() - now.getTime())
      };
    } catch (error: any) {
      Logger.getLogger().error('Failed to get transaction details:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Get all transactions for a DAO with pagination
   */
  async getTransactions(daoId: string, status?: string, limit: number = 50, offset: number = 0) {
    try {
      const where = status 
        ? and(
            eq(treasuryMultisigTransactions.daoId, daoId),
            eq(treasuryMultisigTransactions.status, status)
          )
        : eq(treasuryMultisigTransactions.daoId, daoId);

      const transactions = await db.select()
        .from(treasuryMultisigTransactions)
        .where(where)
        .orderBy(desc(treasuryMultisigTransactions.createdAt))
        .limit(limit)
        .offset(offset);

      return transactions.map(tx => ({
        ...tx,
        approvalCount: ((tx.signers as any) || []).length,
        remainingApprovals: Math.max(0, tx.requiredSignatures - ((tx.signers as any) || []).length)
      }));
    } catch (error: any) {
      Logger.getLogger().error('Failed to get transactions:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Check if transaction can be executed (timelock elapsed + approvals met)
   */
  async canExecuteTransaction(txId: string): Promise<{ canExecute: boolean; reason?: string; timeRemaining?: number }> {
    try {
      const tx = await db.select().from(treasuryMultisigTransactions)
        .where(eq(treasuryMultisigTransactions.id, txId))
        .limit(1);

      if (!tx.length) return { canExecute: false, reason: 'Transaction not found' };

      const transaction = tx[0];
      const signers = (transaction.signers as any[]) || [];
      const now = new Date();

      // Check approval count
      if (signers.length < transaction.requiredSignatures) {
        return { 
          canExecute: false, 
          reason: `Insufficient approvals. Have ${signers.length}, need ${transaction.requiredSignatures}` 
        };
      }

      // Check status
      if (transaction.status !== 'approved') {
        return { canExecute: false, reason: `Transaction is ${transaction.status}` };
      }

      // Check expiry
      const expiresAt = new Date(transaction.expiresAt!);
      if (now > expiresAt) {
        return { canExecute: false, reason: 'Transaction has expired' };
      }

      // Check for smart contract timelock (from metadata if Phase 3 enabled)
      const metadata = transaction.metadata as any || {};
      if (metadata.smartContractTimelock) {
        const timelockEnd = new Date(metadata.smartContractTimelockEnd);
        if (now < timelockEnd) {
          const remaining = timelockEnd.getTime() - now.getTime();
          return { 
            canExecute: false, 
            reason: `Smart contract timelock active. ${Math.ceil(remaining / 1000)} seconds remaining`,
            timeRemaining: remaining
          };
        }
      }

      return { canExecute: true };
    } catch (error: any) {
      Logger.getLogger().error('Failed to check transaction executability:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Get audit log for a DAO with filtering
   */
  async getAuditLog(daoId: string, actionType?: string, limit: number = 50, offset: number = 0) {
    try {
      const where = actionType
        ? and(
            eq(treasuryAuditLog.daoId, daoId),
            eq(treasuryAuditLog.action, actionType)
          )
        : eq(treasuryAuditLog.daoId, daoId);

      const entries = await db.select()
        .from(treasuryAuditLog)
        .where(where)
        .orderBy(desc(treasuryAuditLog.timestamp))
        .limit(limit)
        .offset(offset);

      return entries;
    } catch (error: any) {
      Logger.getLogger().error('Failed to get audit log:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Enable smart contract features for a transaction
   * Adds smart contract metadata: timelock, block number, voting snapshot ID
   */
  async enableSmartContractFeatures(
    txId: string, 
    timelockDays: number = 2,
    votingSnapshotId?: string,
    blockNumber?: number
  ) {
    try {
      const tx = await db.select().from(treasuryMultisigTransactions)
        .where(eq(treasuryMultisigTransactions.id, txId))
        .limit(1);

      if (!tx.length) throw new NotFoundError('Transaction not found');

      const transaction = tx[0];
      const metadata = (transaction.metadata as any) || {};
      
      const now = new Date();
      const timelockEnd = new Date(now.getTime() + timelockDays * 24 * 60 * 60 * 1000);

      // Update with smart contract metadata
      await db.update(treasuryMultisigTransactions)
        .set({
          metadata: {
            ...metadata,
            smartContractEnabled: true,
            smartContractTimelock: true,
            smartContractTimelockEnd: timelockEnd.toISOString(),
            timelockDays,
            votingSnapshotId,
            blockNumber,
            enabledAt: now.toISOString()
          } as any,
          updatedAt: new Date()
        })
        .where(eq(treasuryMultisigTransactions.id, txId));

      Logger.getLogger().info(`Smart contract features enabled for transaction ${txId}. Timelock: ${timelockDays} days`);

      return { success: true, timelockEnd };
    } catch (error: any) {
      Logger.getLogger().error('Failed to enable smart contract features:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Record blockchain execution
   * Stores tx hash and block number when transaction is executed on-chain
   */
  async recordBlockchainExecution(txId: string, txHash: string, blockNumber: number) {
    try {
      const tx = await db.select().from(treasuryMultisigTransactions)
        .where(eq(treasuryMultisigTransactions.id, txId))
        .limit(1);

      if (!tx.length) throw new NotFoundError('Transaction not found');

      const transaction = tx[0];

      await db.update(treasuryMultisigTransactions)
        .set({
          executionTxHash: txHash,
          metadata: {
            ...(transaction.metadata as any),
            blockNumber,
            blockchainExecutedAt: new Date().toISOString()
          } as any,
          updatedAt: new Date()
        })
        .where(eq(treasuryMultisigTransactions.id, txId));

      // Audit log for blockchain execution
      await this.logAudit({
        daoId: transaction.daoId,
        actorId: 'smart_contract',
        action: 'blockchain_execution',
        amount: parseFloat(transaction.amount),
        reason: `On-chain execution: ${txHash}`,
        transactionHash: txHash,
        multisigTxId: txId,
        severity: 'high'
      });

      Logger.getLogger().info(`Blockchain execution recorded for transaction ${txId}. TxHash: ${txHash}, Block: ${blockNumber}`);

      return { success: true, txHash, blockNumber };
    } catch (error: any) {
      Logger.getLogger().error('Failed to record blockchain execution:', error);
      throw error;
    }
  }

  /**
   * PHASE 3: Get pending approvals for a DAO
   */
  async getPendingApprovals(daoId: string) {
    try {
      const transactions = await db.select()
        .from(treasuryMultisigTransactions)
        .where(and(
          eq(treasuryMultisigTransactions.daoId, daoId),
          eq(treasuryMultisigTransactions.status, 'pending')
        ))
        .orderBy(desc(treasuryMultisigTransactions.createdAt));

      return transactions.map(tx => {
        const signers = (tx.signers as any[]) || [];
        return {
          ...tx,
          approvalCount: signers.length,
          remainingApprovals: Math.max(0, tx.requiredSignatures - signers.length),
          approvers: signers.map((s: any) => s.userId)
        };
      });
    } catch (error: any) {
      Logger.getLogger().error('Failed to get pending approvals:', error);
      throw error;
    }
  }
}

export const treasuryMultisigService = new TreasuryMultisigService();
