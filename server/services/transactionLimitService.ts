
import { db } from '../storage';
import { unifiedTransactionLimits, p2pTransfers } from '../../shared/p2pTransferSchema';
import { kycTransactionHistory } from '../../shared/transactionLimitSchema';
import { kycService, KYC_TIERS } from './kycService';
import { exchangeRateService } from './exchangeRateService';
import { eq, and, gte, lte, sql } from 'drizzle-orm';

type LimitExecutor = Pick<typeof db, 'select' | 'insert' | 'update'>;

export class TransactionLimitService {

  /**
   * Check if user can perform any transaction within their KYC limits
   * Supports: deposit, withdrawal, p2p_send
   */
  async canTransact(
    userId: string,
    amountUSD: number,
    transactionType: 'deposit' | 'withdrawal' | 'p2p_send',
    executor: LimitExecutor = db
  ): Promise<{
    allowed: boolean;
    reason?: string;
    tier?: string;
    dailyUsed?: number;
    monthlyUsed?: number;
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

      const dailyUsed = parseFloat(dailyUsage.dailyTotalVolume || '0');
      const monthlyUsed = parseFloat(monthlyUsage.monthlyTotalVolume || '0');

      const dailyLimitUSD = tier.dailyLimit;
      const monthlyLimitUSD = tier.monthlyLimit;

      // Check daily limit
      if (dailyUsed + amountUSD > dailyLimitUSD) {
        return {
          allowed: false,
          reason: `Daily limit exceeded. Used: $${dailyUsed.toFixed(2)}/${dailyLimitUSD}, Attempting: $${amountUSD.toFixed(2)}`,
          tier: tier.tier,
          dailyUsed,
          monthlyUsed,
          dailyLimit: dailyLimitUSD,
          monthlyLimit: monthlyLimitUSD,
        };
      }

      // Check monthly limit
      if (monthlyUsed + amountUSD > monthlyLimitUSD) {
        return {
          allowed: false,
          reason: `Monthly limit exceeded. Used: $${monthlyUsed.toFixed(2)}/${monthlyLimitUSD}, Attempting: $${amountUSD.toFixed(2)}`,
          tier: tier.tier,
          dailyUsed,
          monthlyUsed,
          dailyLimit: dailyLimitUSD,
          monthlyLimit: monthlyLimitUSD,
        };
      }

      return {
        allowed: true,
        tier: tier.tier,
        dailyUsed,
        monthlyUsed,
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
    amountUSD: number,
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

      const dailyUsed = parseFloat(dailyUsage.dailyTotalVolume || '0');
      const monthlyUsed = parseFloat(monthlyUsage.monthlyTotalVolume || '0');

      // Get current exchange rate
      const exchangeRate = await exchangeRateService.getUSDtoKESRate();

      // Record in history
      await executor.insert(kycTransactionHistory).values({
        userId,
        transactionType,
        amountUSD: amountUSD.toString(),
        amountKES: (amountUSD * exchangeRate).toString(),
        kycTier: tier.tier,
        dailyLimit: tier.dailyLimit.toString(),
        monthlyLimit: tier.monthlyLimit.toString(),
        dailyUsed: dailyUsed.toString(),
        monthlyUsed: monthlyUsed.toString(),
        status,
        rejectionReason,
      });

      // Update unified usage tracking only if approved
      if (status === 'approved') {
        const updates: Partial<typeof unifiedTransactionLimits.$inferInsert> = {
          dailyTotalVolume: (parseFloat(usage.dailyTotalVolume || '0') + amountUSD).toString(),
          monthlyTotalVolume: (parseFloat(usage.monthlyTotalVolume || '0') + amountUSD).toString(),
          updatedAt: new Date(),
        };

        // Update specific volume fields
        if (transactionType === 'deposit') {
          const currentDeposit = parseFloat(usage.dailyDepositVolume || '0');
          updates.dailyDepositVolume = (currentDeposit + amountUSD).toString();
          updates.monthlyDepositVolume = (parseFloat(usage.monthlyDepositVolume || '0') + amountUSD).toString();
        } else if (transactionType === 'withdrawal') {
          const currentWithdrawal = parseFloat(usage.dailyWithdrawalVolume || '0');
          updates.dailyWithdrawalVolume = (currentWithdrawal + amountUSD).toString();
          updates.monthlyWithdrawalVolume = (parseFloat(usage.monthlyWithdrawalVolume || '0') + amountUSD).toString();
        } else if (transactionType === 'p2p_send') {
          const currentP2p = parseFloat(usage.dailyP2pSentVolume || '0');
          updates.dailyP2pSentVolume = (currentP2p + amountUSD).toString();
          updates.monthlyP2pSentVolume = (parseFloat(usage.monthlyP2pSentVolume || '0') + amountUSD).toString();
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
