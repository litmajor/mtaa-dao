import { logger } from '../utils/logger';
import { scheduleMonitoredCronJob } from '../utils/monitoredCron';
import { rebalancingService } from '../services/rebalancingService';
import { performanceTrackingService } from '../services/performanceTrackingService';
import { db } from '../db';
import { investmentPools } from '../../shared/schema';
import { eq } from 'drizzle-orm';
import { jobQueueService } from '../services/jobQueueService';

/**
 * Investment Pools Automation
 * Scheduled tasks for rebalancing, performance tracking, and price recording
 */

export function setupInvestmentPoolsAutomation() {
  logger.info('🤖 Setting up investment pools automation...');

  // Record asset prices every 5 minutes
  scheduleMonitoredCronJob('investment-pools:record-prices', '*/5 * * * *', async () => {
    await rebalancingService.recordAssetPrices();
  });
  logger.info('✅ Price recording job scheduled (every 5 minutes)');

  // Record performance snapshots every hour
  scheduleMonitoredCronJob('investment-pools:performance-snapshots', '0 * * * *', async () => {
    await performanceTrackingService.recordAllPoolSnapshots();
  });
  logger.info('✅ Performance tracking job scheduled (every hour)');

  // Refresh mark-to-market share prices every 15 minutes.
  scheduleMonitoredCronJob('investment-pools:valuation-queue', '*/15 * * * *', async () => {
    const activePools = await db
      .select({ id: investmentPools.id })
      .from(investmentPools)
      .where(eq(investmentPools.isActive, true));
    const period = Math.floor(Date.now() / (15 * 60 * 1000));
    const failedPoolIds: string[] = [];
    for (const pool of activePools) {
      try {
        await jobQueueService.queueJob(
          'pool-valuation',
          { userId: 'system', poolId: pool.id },
          { attempts: 3, jobId: `pool-valuation-${pool.id}-${period}` }
        );
      } catch (error) {
        failedPoolIds.push(pool.id);
        logger.error('Failed to queue valuation for investment pool', {
          poolId: pool.id,
          error,
        });
      }
    }
    if (failedPoolIds.length > 0) {
      throw new Error(`Failed to queue valuations for ${failedPoolIds.length} pools`);
    }
  });
  logger.info('✅ Pool valuation job scheduled (every 15 minutes)');

  // Check and rebalance pools every 6 hours
  scheduleMonitoredCronJob('investment-pools:rebalance', '0 */6 * * *', async () => {
    await rebalancingService.checkAndRebalanceAll();
  });
  logger.info('✅ Rebalancing check job scheduled (every 6 hours)');

  // Daily summary at midnight
  scheduleMonitoredCronJob('investment-pools:daily-summary', '0 0 * * *', async () => {
    logger.info('📊 Daily Investment Pools Summary:');
    // Could add email notifications or dashboard updates here
  });
  logger.info('✅ Daily summary job scheduled (midnight)');

  logger.info('🚀 Investment pools automation is running!');
}

// Manual trigger functions for testing/admin use
export async function triggerManualRebalance(poolId?: string) {
  if (poolId) {
    return await rebalancingService.checkAndRebalancePool(poolId);
  } else {
    await rebalancingService.checkAndRebalanceAll();
  }
}

export async function triggerManualSnapshot(poolId?: string) {
  if (poolId) {
    await performanceTrackingService.recordPoolSnapshot(poolId);
  } else {
    await performanceTrackingService.recordAllPoolSnapshots();
  }
}

export async function triggerPriceRecording() {
  await rebalancingService.recordAssetPrices();
}
