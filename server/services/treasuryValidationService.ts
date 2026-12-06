/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * TREASURY VALIDATION SERVICE
 * ═══════════════════════════════════════════════════════════════════════════════
 * 
 * Enforces treasury controls:
 * ✅ Recipient whitelisting (by address and category)
 * ✅ Amount limits (daily caps and single transfer max)
 * ✅ Multisig approval for large transfers
 * ✅ Admin approval for new whitelist recipients
 */

import { db } from '../storage';
import { daos, daoMemberships, treasuryWhitelist, treasuryLimits, treasuryApprovals, treasuryPositions, treasuryTransactions } from '../../shared/schema';
import { eq, and, desc, gte, lte, sql } from 'drizzle-orm';
import { Logger } from '../utils/logger';

const logger = Logger.getLogger();

export interface WhitelistEntry {
  id: string;
  daoId: string;
  walletAddress: string;
  recipientName?: string;
  category: 'charity' | 'payments' | 'team' | 'disbursements' | 'other';
  approvedBy: string; // Admin user ID who approved
  isApproved: boolean;
  createdAt: Date;
  approvedAt?: Date;
}

export interface DaoTreasuryLimits {
  daoId: string;
  dailyCapPercentage: number; // % of treasury (e.g., 10 = 10%)
  dailyCapUSD: number;
  monthlyCapUSD: number | null;
  singleTransferMaxPercentage: number; // % of treasury (e.g., 5 = 5%)
  singleTransferMaxUSD: number | null;
  multisigThreshold: number; // Amount in USD (e.g., 10000)
  multisigRequiredSignatures: number; // Number of sigs needed (e.g., 2/3 = 2)
  updatedAt: Date;
}

export interface TransferLimitUsage {
  treasuryBalanceUSD: number;
  dailySpentUSD: number;
  monthlySpentUSD: number;
}

type TreasuryLimitsRow = typeof treasuryLimits.$inferSelect;

function parsePersistedLimit(value: string | null, field: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid persisted treasury limit: ${field}`);
  }
  return parsed;
}

function mapTreasuryLimits(row: TreasuryLimitsRow, daoId: string): DaoTreasuryLimits {
  return {
    daoId,
    dailyCapPercentage: parsePersistedLimit(row.dailyCapPercentage, 'dailyCapPercentage'),
    dailyCapUSD: parsePersistedLimit(row.dailyCapUSD, 'dailyCapUSD'),
    monthlyCapUSD: row.monthlyCapUSD === null
      ? null
      : parsePersistedLimit(row.monthlyCapUSD, 'monthlyCapUSD'),
    singleTransferMaxPercentage: parsePersistedLimit(
      row.singleTransferMaxPercentage,
      'singleTransferMaxPercentage',
    ),
    singleTransferMaxUSD: row.singleTransferMaxUSD === null
      ? null
      : parsePersistedLimit(row.singleTransferMaxUSD, 'singleTransferMaxUSD'),
    multisigThreshold: parsePersistedLimit(row.multisigThresholdUSD, 'multisigThresholdUSD'),
    multisigRequiredSignatures: row.multisigRequiredSignatures,
    updatedAt: row.updatedAt || new Date(),
  };
}

export class TreasuryLimitValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TreasuryLimitValidationError';
  }
}

export function evaluateTransferLimits(
  transferAmount: number,
  limits: DaoTreasuryLimits,
  usage: TransferLimitUsage,
): { valid: boolean; reason?: string } {
  if (!Number.isFinite(transferAmount) || transferAmount <= 0) {
    return { valid: false, reason: 'Transfer amount must be a positive finite number' };
  }
  if (
    !Number.isFinite(usage.dailySpentUSD) ||
    usage.dailySpentUSD < 0 ||
    !Number.isFinite(usage.monthlySpentUSD) ||
    usage.monthlySpentUSD < 0
  ) {
    return { valid: false, reason: 'Treasury spending totals are invalid' };
  }
  if (!Number.isFinite(usage.treasuryBalanceUSD) || usage.treasuryBalanceUSD <= 0) {
    return { valid: false, reason: 'Treasury balance is unavailable or empty' };
  }
  if (
    !Number.isFinite(limits.dailyCapPercentage) ||
    limits.dailyCapPercentage < 0 ||
    limits.dailyCapPercentage > 100 ||
    !Number.isFinite(limits.dailyCapUSD) ||
    limits.dailyCapUSD < 0 ||
    !Number.isFinite(limits.singleTransferMaxPercentage) ||
    limits.singleTransferMaxPercentage < 0 ||
    limits.singleTransferMaxPercentage > 100 ||
    (limits.monthlyCapUSD !== null &&
      (!Number.isFinite(limits.monthlyCapUSD) || limits.monthlyCapUSD < 0)) ||
    (limits.singleTransferMaxUSD !== null &&
      (!Number.isFinite(limits.singleTransferMaxUSD) || limits.singleTransferMaxUSD < 0))
  ) {
    return { valid: false, reason: 'Persisted treasury limits are invalid' };
  }

  const maxSingleByPercentage =
    (usage.treasuryBalanceUSD * limits.singleTransferMaxPercentage) / 100;
  const maxSingle = limits.singleTransferMaxUSD === null
    ? maxSingleByPercentage
    : Math.min(maxSingleByPercentage, limits.singleTransferMaxUSD);
  if (transferAmount > maxSingle) {
    return {
      valid: false,
      reason: `Transfer amount $${transferAmount.toFixed(2)} exceeds single transfer limit of $${maxSingle.toFixed(2)}`,
    };
  }

  const dailyPercentageCap =
    (usage.treasuryBalanceUSD * limits.dailyCapPercentage) / 100;
  const dailyCap = Math.min(dailyPercentageCap, limits.dailyCapUSD);
  if (usage.dailySpentUSD + transferAmount > dailyCap) {
    return {
      valid: false,
      reason: `Daily transfer limit exceeded. Limit: $${dailyCap.toFixed(2)}, already spent: $${usage.dailySpentUSD.toFixed(2)}`,
    };
  }

  if (
    limits.monthlyCapUSD !== null &&
    usage.monthlySpentUSD + transferAmount > limits.monthlyCapUSD
  ) {
    return {
      valid: false,
      reason: `Monthly transfer limit exceeded. Limit: $${limits.monthlyCapUSD.toFixed(2)}, already spent: $${usage.monthlySpentUSD.toFixed(2)}`,
    };
  }

  return { valid: true };
}

export class TreasuryValidationService {
  
  /**
   * Check if recipient is whitelisted for this DAO
   */
  static async isRecipientWhitelisted(
    daoId: string,
    walletAddress: string
  ): Promise<{ approved: boolean; entry?: WhitelistEntry }> {
    try {
      // Normalize address to lowercase for comparison (Ethereum addresses are case-insensitive)
      const normalizedAddress = walletAddress.toLowerCase();

      const entry = await db.select()
        .from(treasuryWhitelist)
        .where(
          and(
            eq(treasuryWhitelist.daoId, daoId),
            eq(treasuryWhitelist.walletAddress, normalizedAddress),
            eq(treasuryWhitelist.status, 'approved') // Only approved entries
          )
        )
        .limit(1);

      if (!entry.length) {
        logger.warn(`[TREASURY] Address not whitelisted: ${walletAddress} in DAO ${daoId}`);
        return { approved: false };
      }

      const whitelistEntry = entry[0];

      // Check if approval has expired
      if (whitelistEntry.expiresAt && new Date(whitelistEntry.expiresAt) < new Date()) {
        logger.warn(`[TREASURY] Whitelist entry expired: ${walletAddress} in DAO ${daoId}`);
        return { approved: false };
      }

      return {
        approved: true,
        entry: {
          id: whitelistEntry.id,
          daoId: whitelistEntry.daoId,
          walletAddress: whitelistEntry.walletAddress,
          recipientName: whitelistEntry.recipientName || undefined,
          category: whitelistEntry.category as any,
          approvedBy: whitelistEntry.approvedBy || '',
          isApproved: whitelistEntry.status === 'approved',
          createdAt: whitelistEntry.createdAt || new Date(),
          approvedAt: whitelistEntry.approvedAt || undefined
        }
      };
    } catch (error) {
      logger.error(`[TREASURY] Error checking whitelist:`, error);
      return { approved: false };
    }
  }

  /**
   * Validate transfer amount against DAO limits
   */
  static async validateTransferAmount(
    daoId: string,
    transferAmount: number,
    usageOverrides: Partial<TransferLimitUsage> = {},
  ): Promise<{ valid: boolean; reason?: string }> {
    const limits = await this.getTreasuryLimits(daoId);
    const treasuryBalanceUSD = usageOverrides.treasuryBalanceUSD ??
      await this.getTreasuryBalanceUSD(daoId);
    const dailySpentUSD = usageOverrides.dailySpentUSD ??
      await this.getDailyTransferTotal(daoId);
    const monthlySpentUSD = usageOverrides.monthlySpentUSD ??
      await this.getMonthlyTransferTotal(daoId);

    return evaluateTransferLimits(transferAmount, limits, {
      treasuryBalanceUSD,
      dailySpentUSD,
      monthlySpentUSD,
    });
  }

  /**
   * Check if transfer requires multisig approval
   */
  static async requiresMultisig(
    daoId: string,
    transferAmount: number
  ): Promise<boolean> {
    const limits = await this.getTreasuryLimits(daoId);
    return transferAmount > limits.multisigThreshold;
  }

  /**
   * Get required number of signatures for multisig
   */
  static async getMultisigRequiredSignatures(daoId: string): Promise<number> {
    const limits = await this.getTreasuryLimits(daoId);
    return limits.multisigRequiredSignatures;
  }

  /**
   * Get available admin signers for this DAO
   */
  static async getAvailableSigners(daoId: string): Promise<string[]> {
    try {
      const admins = await db.select()
        .from(daoMemberships)
        .where(
          and(
            eq(daoMemberships.daoId, daoId),
            // Only admins and elders can sign
          )
        );

      return admins
        .filter(m => ['admin', 'elder', 'creator'].includes(m.role || ''))
        .map(m => m.userId);
    } catch (error) {
      logger.error(`[TREASURY] Error getting available signers:`, error);
      return [];
    }
  }

  /**
   * Request admin approval for new whitelist recipient
   */
  static async requestWhitelistApproval(
    daoId: string,
    walletAddress: string,
    recipientName: string,
    category: 'charity' | 'payments' | 'team' | 'disbursements' | 'other',
    requestedBy: string
  ): Promise<{ id: string; status: 'pending' }> {
    try {
      // Validate Ethereum address format
      if (!/^0x[a-fA-F0-9]{40}$/.test(walletAddress)) {
        throw new Error('Invalid Ethereum address format');
      }

      // Normalize to lowercase
      const normalizedAddress = walletAddress.toLowerCase();

      // Check if already whitelisted (any status)
      const existing = await db.select()
        .from(treasuryWhitelist)
        .where(
          and(
            eq(treasuryWhitelist.daoId, daoId),
            eq(treasuryWhitelist.walletAddress, normalizedAddress)
          )
        )
        .limit(1);

      if (existing.length && existing[0].status === 'approved') {
        throw new Error('Address is already whitelisted');
      }

      // Insert new whitelist request
      const [result] = await db.insert(treasuryWhitelist).values({
        daoId: daoId as any,
        walletAddress: normalizedAddress,
        recipientName,
        category,
        status: 'pending', // Starts as pending
        requestedBy,
        createdAt: new Date(),
        updatedAt: new Date()
      }).returning({ id: treasuryWhitelist.id });

      logger.info(
        `[TREASURY] Whitelist approval requested for ${walletAddress} (${recipientName}, ${category}) in DAO ${daoId} by ${requestedBy}`,
        { entryId: result.id }
      );

      return {
        id: result.id,
        status: 'pending'
      };
    } catch (error) {
      logger.error(`[TREASURY] Error requesting whitelist approval:`, error);
      throw new Error(`Failed to request whitelist approval: ${(error as any).message}`);
    }
  }

  /**
   * Admin approves whitelist entry
   */
  static async approveWhitelistEntry(
    entryId: string,
    approvedBy: string,
    daoId: string
  ): Promise<void> {
    try {
      // Security: Verify the entry exists and belongs to the DAO
      const entry = await db.select()
        .from(treasuryWhitelist)
        .where(
          and(
            eq(treasuryWhitelist.id, entryId),
            eq(treasuryWhitelist.daoId, daoId)
          )
        )
        .limit(1);

      if (!entry.length) {
        throw new Error('Whitelist entry not found');
      }

      // Update the entry
      await db.update(treasuryWhitelist)
        .set({
          status: 'approved',
          approvedBy,
          approvedAt: new Date(),
          updatedAt: new Date()
        })
        .where(eq(treasuryWhitelist.id, entryId));

      logger.info(`[TREASURY] Whitelist entry ${entryId} approved by ${approvedBy}`, {
        walletAddress: entry[0].walletAddress,
        daoId
      });
    } catch (error) {
      logger.error(`[TREASURY] Error approving whitelist entry:`, error);
      throw new Error(`Failed to approve whitelist entry: ${(error as any).message}`);
    }
  }

  /**
   * Get treasury limits for a DAO (with defaults)
   */
  static async getTreasuryLimits(daoId: string): Promise<DaoTreasuryLimits> {
    let [limits] = await db.select()
      .from(treasuryLimits)
      .where(eq(treasuryLimits.daoId, daoId))
      .limit(1);

    if (!limits) {
      const [dao] = await db.select({
        dailyLimit: daos.treasuryDailyLimit,
        monthlyBudget: daos.treasuryMonthlyBudget,
      })
        .from(daos)
        .where(eq(daos.id, daoId))
        .limit(1);
      if (!dao) {
        throw new Error(`Cannot load treasury limits: DAO ${daoId} was not found`);
      }

      await db.insert(treasuryLimits).values({
        daoId,
        dailyCapPercentage: '10',
        dailyCapUSD: dao.dailyLimit || '10000',
        monthlyCapUSD: dao.monthlyBudget,
        singleTransferMaxPercentage: '5',
        multisigThresholdUSD: '10000',
        multisigRequiredSignatures: 2,
      }).onConflictDoNothing({ target: treasuryLimits.daoId });

      [limits] = await db.select()
        .from(treasuryLimits)
        .where(eq(treasuryLimits.daoId, daoId))
        .limit(1);
    }

    if (!limits) {
      throw new Error(`Treasury limits could not be initialized for DAO ${daoId}`);
    }

    return mapTreasuryLimits(limits, daoId);
  }

  /**
   * Update treasury limits for a DAO (admin only)
   */
  static async updateTreasuryLimits(
    daoId: string,
    updates: Partial<DaoTreasuryLimits> & { updatedAt: Date; updatedBy?: string }
  ): Promise<void> {
    await this.getTreasuryLimits(daoId);
    const updatedLimits = await db.transaction(async (tx) => {
      await tx.select({ id: daos.id })
        .from(daos)
        .where(eq(daos.id, daoId))
        .for('update')
        .limit(1);
      const [row] = await tx.select()
        .from(treasuryLimits)
        .where(eq(treasuryLimits.daoId, daoId))
        .limit(1);
      if (!row) {
        throw new Error(`Treasury limits are missing for DAO ${daoId}`);
      }

      const current = mapTreasuryLimits(row, daoId);
      const next = {
        dailyCapPercentage: updates.dailyCapPercentage ?? current.dailyCapPercentage,
        dailyCapUSD: updates.dailyCapUSD ?? current.dailyCapUSD,
        monthlyCapUSD: updates.monthlyCapUSD === undefined
          ? current.monthlyCapUSD
          : updates.monthlyCapUSD,
        singleTransferMaxPercentage:
          updates.singleTransferMaxPercentage ?? current.singleTransferMaxPercentage,
        singleTransferMaxUSD: updates.singleTransferMaxUSD === undefined
          ? current.singleTransferMaxUSD
          : updates.singleTransferMaxUSD,
        multisigThreshold: updates.multisigThreshold ?? current.multisigThreshold,
        multisigRequiredSignatures:
          updates.multisigRequiredSignatures ?? current.multisigRequiredSignatures,
      };

      if (
        !Number.isFinite(next.dailyCapPercentage) ||
        next.dailyCapPercentage < 1 ||
        next.dailyCapPercentage > 100
      ) {
        throw new TreasuryLimitValidationError('Daily cap percentage must be between 1 and 100');
      }
      if (
        !Number.isFinite(next.singleTransferMaxPercentage) ||
        next.singleTransferMaxPercentage < 1 ||
        next.singleTransferMaxPercentage > 100
      ) {
        throw new TreasuryLimitValidationError(
          'Single transfer max percentage must be between 1 and 100',
        );
      }
      for (const [field, value] of [
        ['dailyCapUSD', next.dailyCapUSD],
        ['monthlyCapUSD', next.monthlyCapUSD],
        ['singleTransferMaxUSD', next.singleTransferMaxUSD],
        ['multisigThreshold', next.multisigThreshold],
      ] as const) {
        if (value !== null && (!Number.isFinite(value) || value < 0)) {
          throw new TreasuryLimitValidationError(`${field} must be a non-negative finite amount`);
        }
      }
      if (
        !Number.isSafeInteger(next.multisigRequiredSignatures) ||
        next.multisigRequiredSignatures < 1
      ) {
        throw new TreasuryLimitValidationError('Multisig required signatures must be a positive integer');
      }

      await tx.update(treasuryLimits)
        .set({
          dailyCapPercentage: String(next.dailyCapPercentage),
          dailyCapUSD: String(next.dailyCapUSD),
          monthlyCapUSD: next.monthlyCapUSD === null ? null : String(next.monthlyCapUSD),
          singleTransferMaxPercentage: String(next.singleTransferMaxPercentage),
          singleTransferMaxUSD: next.singleTransferMaxUSD === null
            ? null
            : String(next.singleTransferMaxUSD),
          multisigThresholdUSD: String(next.multisigThreshold),
          multisigRequiredSignatures: next.multisigRequiredSignatures,
          updatedBy: updates.updatedBy,
          updatedAt: updates.updatedAt,
        })
        .where(eq(treasuryLimits.daoId, daoId));
      return next;
    });

    logger.info(`[TREASURY] Treasury limits updated for DAO ${daoId}`, {
      ...updatedLimits,
      updatedBy: updates.updatedBy,
    });
  }

  /**
   * Get total transferred in the last 24 hours
   */
  private static async getDailyTransferTotal(daoId: string): Promise<number> {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [result] = await db.select({
      total: sql<number>`COALESCE(SUM(CAST(${treasuryTransactions.amountUSD} AS NUMERIC)), 0)`,
    })
      .from(treasuryTransactions)
      .where(and(
        eq(treasuryTransactions.daoId, daoId),
        gte(treasuryTransactions.createdAt, twentyFourHoursAgo),
        eq(treasuryTransactions.status, 'executed'),
      ));

    return Number(result?.total ?? 0);
  }

  private static async getMonthlyTransferTotal(daoId: string): Promise<number> {
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const [result] = await db.select({
      total: sql<number>`COALESCE(SUM(CAST(${treasuryTransactions.amountUSD} AS NUMERIC)), 0)`,
    })
      .from(treasuryTransactions)
      .where(and(
        eq(treasuryTransactions.daoId, daoId),
        gte(treasuryTransactions.createdAt, monthStart),
        eq(treasuryTransactions.status, 'executed'),
      ));

    return Number(result?.total ?? 0);
  }

  private static async getTreasuryBalanceUSD(daoId: string): Promise<number> {
    const [result] = await db.select({
      balance: sql<number>`COALESCE(SUM(COALESCE(
        ${treasuryPositions.balanceUsd},
        CASE WHEN UPPER(${treasuryPositions.symbol}) = 'CUSD'
          THEN CAST(${treasuryPositions.balance} AS NUMERIC)
          ELSE 0
        END
      )), 0)`,
    })
      .from(treasuryPositions)
      .where(eq(treasuryPositions.daoId, daoId));

    return Number(result?.balance ?? 0);
  }

  /**
   * Log all treasury transactions for audit trail
   */
  static async logTreasuryTransaction(
    daoId: string,
    recipient: string,
    amount: number,
    description: string,
    approved: boolean,
    executorUserId?: string,
    executorRole?: string,
    approvalId?: string,
    errorMessage?: string
  ): Promise<string> {
    try {
      // Insert into treasury_transactions for permanent audit log
      const [result] = await db.insert(treasuryTransactions).values({
        daoId: daoId as any,
        recipientAddress: recipient,
        amount: amount.toString(),
        amountUSD: amount.toString(), // In production, convert to USD with price oracle
        description,
        status: approved ? 'executed' : 'rejected',
        whitelistApproved: true, // Would be set based on actual whitelist check
        amountValidated: true,
        multisigRequired: false,
        multisigApproved: approved ? true : false,
        executorUserId,
        executorRole,
        approvalId: approvalId as any,
        errorMessage,
        createdAt: new Date()
      }).returning({ id: treasuryTransactions.id });

      logger.info(
        `[AUDIT] Treasury transaction logged: ${description} | Amount: ${amount} | Status: ${approved ? 'APPROVED' : 'REJECTED'} | DAO: ${daoId} | Executor: ${executorUserId}`
      );

      return result.id;
    } catch (error) {
      logger.error(`[TREASURY] Error logging transaction:`, error);
      throw new Error('Failed to log treasury transaction');
    }
  }
}
