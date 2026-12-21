import { pool } from '../db';
import { logger } from '../utils/logger';
import { ccxtService } from '../services/ccxtService';
import { cexRiskService } from '../services/cexRiskService';
import { unifiedStatsUpdater } from '../services/unifiedStatsUpdater';
import { redis } from '../services/redis';
import crypto from 'crypto';

export interface YukiAlgoWorkerStats {
  scanned: number;
  executed: number;
  failed: number;
}

export class YukiAlgoWorker {
  private isRunning = false;
  private isProcessing = false;
  private intervalId: NodeJS.Timeout | null = null;
  private readonly pollIntervalMs = 10_000;
  private readonly leaseKey = 'worker:lease:yuki-algo';
  private readonly leaseOwner = crypto.randomUUID();

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.intervalId = setInterval(() => {
      void this.runOnce();
    }, this.pollIntervalMs);
    this.intervalId.unref();
    logger.info('[YukiAlgoWorker] Started TWAP/algo execution worker');
  }

  public stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    logger.info('[YukiAlgoWorker] Stopped TWAP/algo execution worker');
  }

  public async runOnce(limit = 25): Promise<YukiAlgoWorkerStats> {
    const stats: YukiAlgoWorkerStats = { scanned: 0, executed: 0, failed: 0 };
    if (this.isProcessing) return stats;
    const acquired = await redis.setnx(this.leaseKey, this.leaseOwner, 60);
    if (!acquired) return stats;
    this.isProcessing = true;

    try {
      const dueRes = await pool.query(
        `SELECT * FROM yuki_algo_jobs
         WHERE (
           (status = 'scheduled' AND execute_at <= NOW())
           OR (status = 'running' AND updated_at < NOW() - INTERVAL '10 minutes')
         )
         ORDER BY execute_at ASC
         LIMIT $1`,
        [limit]
      );

      stats.scanned = dueRes.rows.length;
      for (const job of dueRes.rows) {
        const ok = await this.executeJob(job);
        if (ok) stats.executed++;
        else stats.failed++;
      }
    } catch (err: any) {
      // Table may not exist yet if no TWAP orders have been created
      if (err?.code !== '42P01') {
        logger.error('[YukiAlgoWorker] Failed polling yuki_algo_jobs', { error: err?.message || err });
      }
    } finally {
      this.isProcessing = false;
      await redis.del(this.leaseKey).catch(() => undefined);
    }

    return stats;
  }

  public async executeJob(job: any): Promise<boolean> {
    const { id, user_id, symbol, side, amount, metadata } = job;
    const meta = typeof metadata === 'string' ? JSON.parse(metadata) : (metadata || {});

    try {
      const claim = await pool.query(
        `UPDATE yuki_algo_jobs SET status = 'running', updated_at = CURRENT_TIMESTAMP
         WHERE id = $1 AND status = 'scheduled' RETURNING id`,
        [id]
      );
      if (claim.rowCount === 0) {
        return false;
      }

      let credentialId: string | undefined = meta.credentialId ? String(meta.credentialId) : undefined;
      if (credentialId) {
        const ownedCred = await pool.query(
          `SELECT id FROM cex_credentials
           WHERE id = $1 AND user_id = $2 AND is_active = true
           LIMIT 1`,
          [credentialId, user_id]
        );
        if (ownedCred.rows.length === 0) {
          throw new Error(`Credential ${credentialId} is not owned or active for user ${user_id}`);
        }
      }
      if (!credentialId) {
        const credQuery = meta.exchange
          ? await pool.query(
              `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
              [user_id, String(meta.exchange)]
            )
          : await pool.query(
              `SELECT id FROM cex_credentials WHERE user_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1`,
              [user_id]
            );
        if (credQuery.rows.length === 0) {
          throw new Error(`No active CEX credential found for user ${user_id}`);
        }
        credentialId = String(credQuery.rows[0].id);
      }

      const parsedAmount = Number(amount);
      await cexRiskService.enforceOrderRisk({
        userId: user_id,
        symbol,
        amount: parsedAmount,
      });

      const result = await ccxtService.placeMarketOrderForCredential(
        credentialId,
        user_id,
        symbol,
        side,
        parsedAmount,
        `algo:${id}`
      );

      await pool.query(
        `UPDATE yuki_algo_jobs
         SET status = 'completed', updated_at = CURRENT_TIMESTAMP,
             metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb
         WHERE id = $2`,
        [JSON.stringify({ credentialId, exchangeOrderId: result.orderId, executionResult: result }), id]
      );

      unifiedStatsUpdater.emitTradeEvent(user_id, Number(result.cost || 0));
      logger.info(`[YukiAlgoWorker] Executed algo job ${id} (${symbol} ${side} ${parsedAmount})`);
      return true;
    } catch (err: any) {
      logger.error(`[YukiAlgoWorker] Algo job ${id} failed: ${err?.message || err}`);
      await pool.query(
        `UPDATE yuki_algo_jobs
         SET status = 'failed', updated_at = CURRENT_TIMESTAMP,
             metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb
         WHERE id = $2`,
        [JSON.stringify({ error: err?.message || String(err) }), id]
      );
      return false;
    }
  }
}

export const yukiAlgoWorker = new YukiAlgoWorker();
