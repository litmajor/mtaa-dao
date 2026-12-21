/**
 * Job Workers Initialization
 * Starts all async job processors and worker threads
 */

import { StrategyJobWorker } from './strategyJobWorker';
import { MorioJobWorker } from './morioJobWorker';
import { PoolVaultJobWorker } from './poolVaultJobWorker';
import { PaymentCompletedConsumerWorker } from './paymentCompletedConsumerWorker';
import { initializeOutboxWorker, shutdownOutboxWorker } from './outbox.worker';
import {
  initializeTreasuryEventListener,
  shutdownTreasuryEventListener
} from './treasuryEventListenerWorker';
import { recoverPendingDeployments } from '../services/treasuryDeploymentService';
import { refreshOpenActions } from '../services/treasurySignerService';
import { refreshOpenWithdrawals } from '../services/treasuryWithdrawalService';
import { refreshOpenActivations } from '../services/treasuryActivationService';
import { refreshSignerChanges } from '../services/treasurySignerChangeService';
import { yukiReconciliationWorker } from '../services/execution/yukiReconciliationWorker';
import { advancedOrderMonitor } from '../services/advancedOrderMonitor';
import { yukiAlgoWorker } from './yukiAlgoWorker';
import { yukiStrategyRunner } from './yukiStrategyRunner';
import { logger } from '../utils/logger';
import { redis } from '../services/redis';
import crypto from 'crypto';

/**
 * Initialize all job workers
 * Call this during server startup to register job processors
 */
export async function initializeWorkers(): Promise<void> {
  try {
    logger.info('[Workers] Initializing async job workers...');

    // Initialize strategy worker (backtest, optimize)
    StrategyJobWorker.initialize();
    logger.info('[Workers] Strategy worker initialized');

    // Initialize Morio worker (analyze, chat)
    MorioJobWorker.initialize();
    logger.info('[Workers] Morio worker initialized');

    // Initialize pool/vault worker (rebalance)
    PoolVaultJobWorker.initialize();
    logger.info('[Workers] Pool/Vault worker initialized');

    const outboxStarted = await initializeOutboxWorker();
    if (outboxStarted) {
      logger.info('[Workers] Transactional outbox relay initialized');
    } else {
      logger.warn('[Workers] Transactional outbox relay initialization deferred; retry is scheduled');
    }

    // Initialize PaymentCompleted domain event consumer
    const paymentConsumerStarted = await PaymentCompletedConsumerWorker.initialize();
    if (paymentConsumerStarted) {
      logger.info('[Workers] PaymentCompleted consumer initialized');
    } else {
      logger.warn('[Workers] PaymentCompleted consumer initialization deferred; Redis retry is scheduled');
    }

    const treasuryListenerEnabled = process.env.TREASURY_EVENT_LISTENER_ENABLED === 'true'
      || (
        process.env.TREASURY_EVENT_LISTENER_ENABLED !== 'false'
        && Boolean(process.env.CELO_RPC_URL || process.env.CELO_ALFAJORES_RPC_URL)
      );
    if (treasuryListenerEnabled) {
      await initializeTreasuryEventListener();
      logger.info('[Workers] Treasury event listener initialized');
    }

    // Resume any treasury deployment that was interrupted, then keep checking.
    if (process.env.CELO_RPC_URL && (process.env.CHAMA_FACTORY_CONTRACT_ADDRESS || process.env.FACTORY_CONTRACT_ADDRESS)) {
      const resume = () => recoverPendingDeployments().catch((err) =>
        logger.error('[Workers] Treasury deployment recovery failed:', err));
      void resume();
      setInterval(resume, 60_000).unref();
      const refresh = () => refreshOpenActions().catch((err) =>
        logger.error('[Workers] Treasury action refresh failed:', err));
      setInterval(refresh, 30_000).unref();
      const reconcileWithdrawals = () => refreshOpenWithdrawals().catch((err) =>
        logger.error('[Workers] Withdrawal reconciliation failed:', err));
      setInterval(reconcileWithdrawals, 30_000).unref();
      const syncActivations = () => refreshOpenActivations().catch((err) =>
        logger.error('[Workers] Activation sync failed:', err));
      setInterval(syncActivations, 30_000).unref();
      const syncSignerChanges = () => refreshSignerChanges().catch((err) =>
        logger.error('[Workers] Signer change sync failed:', err));
      setInterval(syncSignerChanges, 30_000).unref();
      // Signers can change the set without the platform; look for that every 10 minutes.
      const checkSignerDrift = () => refreshSignerChanges({ drift: true }).catch((err) =>
        logger.error('[Workers] Signer drift check failed:', err));
      setInterval(checkSignerDrift, 600_000).unref();
      logger.info('[Workers] Treasury deployment recovery scheduled');
    }

    // Schedule YUKI execution reconciliation worker (DEX receipts & CEX order state)
    const reconciliationLeaseKey = 'worker:lease:yuki-reconciliation';
    const reconciliationLeaseOwner = crypto.randomUUID();
    setInterval(async () => {
      const acquired = await redis.setnx(reconciliationLeaseKey, reconciliationLeaseOwner, 55);
      if (!acquired) return;
      try {
        await yukiReconciliationWorker.runOnce();
      } catch (err) {
        logger.error('[Workers] YUKI reconciliation failed:', err);
      } finally {
        await redis.del(reconciliationLeaseKey).catch(() => undefined);
      }
    }, 60_000).unref();
    logger.info('[Workers] YUKI reconciliation worker scheduled');

    // Start YUKI CEX conditional order monitor, TWAP algo worker & live strategy runner
    advancedOrderMonitor.start();
    yukiAlgoWorker.start();
    yukiStrategyRunner.start();
    logger.info('[Workers] YUKI conditional order monitor, algo worker, and strategy runner started');

    logger.info('[Workers] All job workers initialized successfully');
  } catch (error) {
    logger.error('[Workers] Failed to initialize workers:', error);
    throw error;
  }
}

/**
 * Gracefully shutdown all workers
 * Call this during server shutdown
 */
export async function shutdownWorkers(): Promise<void> {
  try {
    logger.info('[Workers] Shutting down job workers...');
    
    // Close consumer worker first
    await shutdownOutboxWorker();
    await shutdownTreasuryEventListener();
    await PaymentCompletedConsumerWorker.shutdown();
    advancedOrderMonitor.stop();
    yukiAlgoWorker.stop();
    yukiStrategyRunner.stop();

    // Close all queues
    const queues = require('./jobQueueService').jobQueueService.getQueues();
    
    for (const [jobType, queue] of queues) {
      try {
        await queue.close();
        logger.info(`[Workers] Closed queue: ${jobType}`);
      } catch (error) {
        logger.error(`[Workers] Error closing queue ${jobType}:`, error);
      }
    }

    logger.info('[Workers] All job workers shutdown successfully');
  } catch (error) {
    logger.error('[Workers] Error shutting down workers:', error);
  }
}
