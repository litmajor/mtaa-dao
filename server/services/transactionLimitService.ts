
import { db } from '../storage';
import { unifiedTransactionLimits, p2pTransfers } from '../../shared/p2pTransferSchema';
import { kycTransactionHistory } from '../../shared/transactionLimitSchema';
import { kycService, KYC_TIERS } from './kycService';
import { exchangeRateService } from './exchangeRateService';
import { eq, and, gte, lte, sql } from 'drizzle-orm';
import {
  addDecimalStrings,
  compareDecimalStrings,
  decimalStringToFiniteNumber,
  multiplyDecimalStringsAtScale,
} from './exactDecimal';

type LimitExecutor = Pick<typeof db, 'select' | 'insert' | 'update'>;

export class TransactionLimitService {

  /**
   * Check if user can perform any transaction within their KYC limits
   * Supports: deposit, withdrawal, p2p_send
   */
  async canTransact(
    userId: string,
    amountUSD: number | string,
    transactionType: 'deposit' | 'withdrawal' | 'p2p_send',
    executor: LimitExecutor = db
  ): Promise<{
    allowed: boolean;
    reason?: string;
    tier?: string;
    dailyUsed?: number;
    dailyUsedExact?: string;
    monthlyUsed?: number;
    monthlyUsedExact?: string;
    dailyLimit?: number;
    monthlyLimit?: number;
  }> {
    try {
      const tier = await kycService.getCurrentTier(userId);
      const today = new Date().toISOString().split('T')[0];
      const usage = await this.getOrCreateUnifiedUsage(userId, today, executor);
      const dailyUsage = await this.getDailyUsage(userId, today, executor);
      const monthStart = `${today.slice(0, 7)}-01`;
      const monthlyUsage = await this.getMonthlyUsage(userId, monthStart, executor);

      const dailyUsedExact = dailyUsage.dailyTotalVolume || '0';
      const monthlyUsedExact = monthlyUsage.monthlyTotalVolume || '0';
      const dailyUsed = decimalStringToFiniteNumber(dailyUsedExact);
      const monthlyUsed = decimalStringToFiniteNumber(monthlyUsedExact);
      const amountUSDExact = String(amountUSD);
      if (
        dailyUsed === null ||
        monthlyUsed === null ||
        decimalStringToFiniteNumber(amountUSDExact) === null
      ) {
        throw new Error('Transaction limit valuation contains an invalid decimal amount');
      }

      const dailyLimitUSD = tier.dailyLimit;
      const monthlyLimitUSD = tier.monthlyLimit;

      // Check daily limit
      if (compareDecimalStrings(
        addDecimalStrings(dailyUsedExact, amountUSDExact),
        String(dailyLimitUSD),
      ) > 0) {
        return {
          allowed: false,
          reason: `Daily limit exceeded. Used: $${dailyUsed.toFixed(2)}/${dailyLimitUSD}, Attempting: $${Number(amountUSDExact).toFixed(2)}`,
          tier: tier.tier,
          dailyUsed,
          dailyUsedExact: dailyUsedExact,
          monthlyUsed,
          monthlyUsedExact: monthlyUsedExact,
          dailyLimit: dailyLimitUSD,
          monthlyLimit: monthlyLimitUSD,
        };
      }

      // Check monthly limit
      if (compareDecimalStrings(
        addDecimalStrings(monthlyUsedExact, amountUSDExact),
        String(monthlyLimitUSD),
      ) > 0) {
        return {
          allowed: false,
          reason: `Monthly limit exceeded. Used: $${monthlyUsed.toFixed(2)}/${monthlyLimitUSD}, Attempting: $${Number(amountUSDExact).toFixed(2)}`,
          tier: tier.tier,
          dailyUsed,
          dailyUsedExact: dailyUsedExact,
          monthlyUsed,
          monthlyUsedExact: monthlyUsedExact,
          dailyLimit: dailyLimitUSD,
          monthlyLimit: monthlyLimitUSD,
        };
      }

      return {
        allowed: true,
        tier: tier.tier,
        dailyUsed,
        dailyUsedExact: dailyUsedExact,
        monthlyUsed,
        monthlyUsedExact: monthlyUsedExact,
        dailyLimit: dailyLimitUSD,
        monthlyLimit: monthlyLimitUSD,
      };
    } catch (error) {
      console.error('Error checking transaction limits:', error);
      throw error;
    }
  }

  /**
   * Record a transaction and update unified limits
   */
  async recordTransaction(
    userId: string,
    amountUSD: number | string,
    transactionType: 'deposit' | 'withdrawal' | 'p2p_send',
    status: 'approved' | 'rejected' = 'approved',
    rejectionReason?: string,
    executor: LimitExecutor = db
  ): Promise<void> {
    try {
      const tier = await kycService.getCurrentTier(userId);
      const today = new Date().toISOString().split('T')[0];
      const usage = await this.getOrCreateUnifiedUsage(userId, today, executor);
      const dailyUsage = await this.getDailyUsage(userId, today, executor);
      const monthlyUsage = await this.getMonthlyUsage(userId, `${today.slice(0, 7)}-01`, executor);

      const dailyUsed = dailyUsage.dailyTotalVolume || '0';
      const monthlyUsed = monthlyUsage.monthlyTotalVolume || '0';
      const amountUSDExact = String(amountUSD);
      const amountUSDNumber = decimalStringToFiniteNumber(amountUSDExact);
      if (
        amountUSDNumber === null ||
        decimalStringToFiniteNumber(dailyUsed) === null ||
        decimalStringToFiniteNumber(monthlyUsed) === null
      ) {
        throw new Error('Transaction limit valuation contains an invalid decimal amount');
      }

      // Get current exchange rate
      const exchangeRate = await exchangeRateService.getUSDtoKESRate();

      // Record in history
      await executor.insert(kycTransactionHistory).values({
        userId,
        transactionType,
        amountUSD: amountUSDExact,
        amountKES: (amountUSDNumber * exchangeRate).toString(),
        kycTier: tier.tier,
        dailyLimit: tier.dailyLimit.toString(),
        monthlyLimit: tier.monthlyLimit.toString(),
        dailyUsed,
        monthlyUsed,
        status,
        rejectionReason,
      });

      // Update unified usage tracking only if approved
      if (status === 'approved') {
        const updates: Partial<typeof unifiedTransactionLimits.$inferInsert> = {
          dailyTotalVolume: multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.dailyTotalVolume || '0', amountUSDExact),
            '1',
            2,
          ),
          monthlyTotalVolume: multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.monthlyTotalVolume || '0', amountUSDExact),
            '1',
            2,
          ),
          updatedAt: new Date(),
        };

        // Update specific volume fields
        if (transactionType === 'deposit') {
          updates.dailyDepositVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.dailyDepositVolume || '0', amountUSDExact),
            '1',
            2,
          );
          updates.monthlyDepositVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.monthlyDepositVolume || '0', amountUSDExact),
            '1',
            2,
          );
        } else if (transactionType === 'withdrawal') {
          updates.dailyWithdrawalVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.dailyWithdrawalVolume || '0', amountUSDExact),
            '1',
            2,
          );
          updates.monthlyWithdrawalVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.monthlyWithdrawalVolume || '0', amountUSDExact),
            '1',
            2,
          );
        } else if (transactionType === 'p2p_send') {
          updates.dailyP2pSentVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.dailyP2pSentVolume || '0', amountUSDExact),
            '1',
            2,
          );
          updates.monthlyP2pSentVolume = multiplyDecimalStringsAtScale(
            addDecimalStrings(usage.monthlyP2pSentVolume || '0', amountUSDExact),
            '1',
            2,
          );
        }

        await executor
          .update(unifiedTransactionLimits)
          .set(updates)
          .where(
            and(
              eq(unifiedTransactionLimits.userId, userId),
              eq(unifiedTransactionLimits.transactionDate, today)
            )
          );
      }
    } catch (error) {
      console.error('Error recording transaction:', error);
      throw error;
    }
  }

  /**
   * Get or create unified usage tracking
   */
  private async getOrCreateUnifiedUsage(userId: string, date: string, executor: LimitExecutor = db) {
    const [existing] = await executor
      .select()
      .from(unifiedTransactionLimits)
      .where(
        and(
          eq(unifiedTransactionLimits.userId, userId),
          eq(unifiedTransactionLimits.transactionDate, date)
        )
      )
      .limit(1);

    if (existing) return existing;

    // Create new tracking record
    const [newTracking] = await executor
      .insert(unifiedTransactionLimits)
      .values({
        userId,
        transactionDate: date,
      })
      .returning();

    return newTracking;
  }

  private async getMonthlyUsage(userId: string, monthStart: string, executor: LimitExecutor = db) {
    const [usage] = await executor
      .select({
        monthlyTotalVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.monthlyTotalVolume}), 0)::text`,
        monthlyDepositVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.monthlyDepositVolume}), 0)::text`,
        monthlyWithdrawalVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.monthlyWithdrawalVolume}), 0)::text`,
        monthlyP2pSentVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.monthlyP2pSentVolume}), 0)::text`,
      })
      .from(unifiedTransactionLimits)
      .where(and(
        eq(unifiedTransactionLimits.userId, userId),
        gte(unifiedTransactionLimits.transactionDate, monthStart),
        lte(unifiedTransactionLimits.transactionDate, new Date().toISOString().split('T')[0]),
      ));

    return usage;
  }

  private async getDailyUsage(userId: string, date: string, executor: LimitExecutor = db) {
    const [usage] = await executor
      .select({
        dailyTotalVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.dailyTotalVolume}), 0)::text`,
        dailyDepositVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.dailyDepositVolume}), 0)::text`,
        dailyWithdrawalVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.dailyWithdrawalVolume}), 0)::text`,
        dailyP2pSentVolume: sql<string>`COALESCE(SUM(${unifiedTransactionLimits.dailyP2pSentVolume}), 0)::text`,
      })
      .from(unifiedTransactionLimits)
      .where(and(
        eq(unifiedTransactionLimits.userId, userId),
        eq(unifiedTransactionLimits.transactionDate, date),
      ));

    return usage;
  }

  /**
   * Get user's current transaction usage
   */
  async getUserUsage(userId: string): Promise<{
    tier: string;
    dailyUsed: number;
    monthlyUsed: number;
    dailyLimit: number;
    monthlyLimit: number;
    dailyRemaining: number;
    monthlyRemaining: number;
    breakdown: {
      deposits: { daily: number; monthly: number };
      withdrawals: { daily: number; monthly: number };
      p2pSent: { daily: number; monthly: number };
    };
  }> {
    const tier = await kycService.getCurrentTier(userId);
    const today = new Date().toISOString().split('T')[0];
    const usage = await this.getOrCreateUnifiedUsage(userId, today);
    const dailyUsage = await this.getDailyUsage(userId, today);
    const monthlyUsage = await this.getMonthlyUsage(userId, `${today.slice(0, 7)}-01`);

    const dailyUsed = parseFloat(dailyUsage.dailyTotalVolume || '0');
    const monthlyUsed = parseFloat(monthlyUsage.monthlyTotalVolume || '0');

    return {
      tier: tier.tier,
      dailyUsed,
      monthlyUsed,
      dailyLimit: tier.dailyLimit,
      monthlyLimit: tier.monthlyLimit,
      dailyRemaining: Math.max(0, tier.dailyLimit - dailyUsed),
      monthlyRemaining: Math.max(0, tier.monthlyLimit - monthlyUsed),
      breakdown: {
        deposits: {
          daily: parseFloat(dailyUsage.dailyDepositVolume || '0'),
          monthly: parseFloat(monthlyUsage.monthlyDepositVolume || '0'),
        },
        withdrawals: {
          daily: parseFloat(dailyUsage.dailyWithdrawalVolume || '0'),
          monthly: parseFloat(monthlyUsage.monthlyWithdrawalVolume || '0'),
        },
        p2pSent: {
          daily: parseFloat(dailyUsage.dailyP2pSentVolume || '0'),
          monthly: parseFloat(monthlyUsage.monthlyP2pSentVolume || '0'),
        },
      },
    };
  }

  /**
   * Get transaction history for a user
   */
  async getTransactionHistory(userId: string, limit: number = 50) {
    return await db
      .select()
      .from(kycTransactionHistory)
      .where(eq(kycTransactionHistory.userId, userId))
      .orderBy(kycTransactionHistory.createdAt)
      .limit(limit);
  }
}

export const transactionLimitService = new TransactionLimitService();
