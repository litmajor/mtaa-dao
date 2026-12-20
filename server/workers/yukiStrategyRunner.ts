import { pool } from '../db';
import { logger } from '../utils/logger';
import { ccxtService } from '../services/ccxtService';
import { cexRiskService } from '../services/cexRiskService';
import { priceOracle } from '../services/priceOracle';
import { redis } from '../services/redis';
import { unifiedStatsUpdater } from '../services/unifiedStatsUpdater';

export interface StrategySignal {
  side: 'buy' | 'sell' | 'hold';
  reason: string;
  priceUsd: number;
  rsi?: number;
}

export interface YukiStrategyRunnerStats {
  scanned: number;
  signalsGenerated: number;
  ordersExecuted: number;
  errors: number;
}

function computeRsi(closes: number[], period = 14): number | undefined {
  if (closes.length < period + 1) return undefined;
  let gains = 0;
  let losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses += Math.abs(diff);
  }
  if (losses === 0) return 100;
  const rs = gains / period / (losses / period);
  return 100 - 100 / (1 + rs);
}

export class YukiStrategyRunner {
  private isRunning = false;
  private isProcessing = false;
  private intervalId: NodeJS.Timeout | null = null;
  private readonly pollIntervalMs = 30_000;

  public start(): void {
    if (this.isRunning) return;
    this.isRunning = true;
    this.intervalId = setInterval(() => {
      void this.runOnce();
    }, this.pollIntervalMs);
    this.intervalId.unref();
    logger.info('[YukiStrategyRunner] Started live strategy execution worker');
  }

  public stop(): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    this.isRunning = false;
    logger.info('[YukiStrategyRunner] Stopped live strategy execution worker');
  }

  public async evaluateSignal(
    tradingPair: string,
    exchange: string,
    targetAllocations: Record<string, any>
  ): Promise<StrategySignal> {
    const baseAsset = tradingPair.split('/')[0].toUpperCase();
    let priceUsd = 0;
    try {
      const priceRes = await priceOracle.getPrice(baseAsset);
      priceUsd = priceRes?.priceUsd ?? 0;
    } catch {
      priceUsd = 0;
    }

    const buyRsiThreshold = Number(targetAllocations?.buyRsiThreshold ?? 35);
    const sellRsiThreshold = Number(targetAllocations?.sellRsiThreshold ?? 65);

    try {
      const ohlcv = await ccxtService.getOHLCV(tradingPair, '1h', 24, [exchange]);
      if (Array.isArray(ohlcv) && ohlcv.length >= 15) {
        const closes = ohlcv.map((c: any) => Number(Array.isArray(c) ? c[4] : c.close)).filter(Number.isFinite);
        const latestClose = closes[closes.length - 1] || priceUsd;
        const rsi = computeRsi(closes, 14);
        if (rsi !== undefined) {
          if (rsi <= buyRsiThreshold) {
            return { side: 'buy', reason: `RSI(${rsi.toFixed(1)}) <= ${buyRsiThreshold}`, priceUsd: latestClose, rsi };
          }
          if (rsi >= sellRsiThreshold) {
            return { side: 'sell', reason: `RSI(${rsi.toFixed(1)}) >= ${sellRsiThreshold}`, priceUsd: latestClose, rsi };
          }
          return { side: 'hold', reason: `RSI(${rsi.toFixed(1)}) neutral`, priceUsd: latestClose, rsi };
        }
      }
    } catch {
      // Fallback to neutral hold when OHLCV is unavailable
    }

    return {
      side: 'hold',
      reason: priceUsd > 0 ? 'Insufficient candle history for signal' : 'Market price unavailable',
      priceUsd,
    };
  }

  public async runOnce(limit = 20): Promise<YukiStrategyRunnerStats> {
    const stats: YukiStrategyRunnerStats = {
      scanned: 0,
      signalsGenerated: 0,
      ordersExecuted: 0,
      errors: 0,
    };
    if (this.isProcessing) return stats;
    this.isProcessing = true;

    try {
      const res = await pool.query(
        `SELECT se.id AS execution_id, se.strategy_id, se.user_id, se.deployment_config, se.real_trading_enabled,
                s.target_allocations
         FROM strategy_executions se
         JOIN strategies s ON s.id = se.strategy_id
         WHERE se.status = 'active'
         ORDER BY se.started_at ASC
         LIMIT $1`,
        [limit]
      );

      stats.scanned = res.rows.length;
      for (const row of res.rows) {
        try {
          await this.processExecution(row, stats);
        } catch (err: any) {
          stats.errors++;
          logger.error('[YukiStrategyRunner] Strategy execution error', {
            executionId: row.execution_id,
            error: err?.message || err,
          });
        }
      }
    } catch (err: any) {
      if (err?.code !== '42P01') {
        logger.error('[YukiStrategyRunner] Failed polling strategy_executions', { error: err?.message || err });
      }
    } finally {
      this.isProcessing = false;
    }

    return stats;
  }

  private async processExecution(row: any, stats: YukiStrategyRunnerStats): Promise<void> {
    const config = typeof row.deployment_config === 'string'
      ? JSON.parse(row.deployment_config)
      : (row.deployment_config || {});
    const targetAllocations = typeof row.target_allocations === 'string'
      ? JSON.parse(row.target_allocations)
      : (row.target_allocations || {});

    const tradingPair = String(config.tradingPair || 'CELO/USDC');
    const exchanges: string[] = Array.isArray(config.exchanges) && config.exchanges.length > 0
      ? config.exchanges
      : ['binance'];
    const primaryExchange = String(exchanges[0]);

    const signal = await this.evaluateSignal(tradingPair, primaryExchange, targetAllocations);
    stats.signalsGenerated++;

    await pool.query(
      `INSERT INTO execution_logs (execution_id, event_type, message, metadata)
       VALUES ($1, 'signal', $2, $3)`,
      [row.execution_id, `Signal ${signal.side}: ${signal.reason}`, JSON.stringify(signal)]
    );

    try {
      await redis.publish(
        `execution:${row.execution_id}`,
        JSON.stringify({
          executionId: row.execution_id,
          type: 'signal',
          signal,
          timestamp: new Date().toISOString(),
        })
      );
    } catch {
      // Redis pubsub is best-effort
    }

    if (!row.real_trading_enabled || signal.side === 'hold') {
      return;
    }

    let credentialId: string | undefined = Array.isArray(config.exchangeConnections)
      ? config.exchangeConnections[0]
      : undefined;

    if (!credentialId) {
      const credRes = await pool.query(
        `SELECT id FROM cex_credentials WHERE user_id = $1 AND LOWER(exchange) = LOWER($2) AND is_active = true LIMIT 1`,
        [row.user_id, primaryExchange]
      );
      if (credRes.rows.length === 0) {
        throw new Error(`No active ${primaryExchange} credential for user ${row.user_id}`);
      }
      credentialId = String(credRes.rows[0].id);
    }

    const orderAmount = Number(config.orderAmount || targetAllocations?.orderAmount || 1);
    const maxOrderSize = config.maxOrderSize ? Number(config.maxOrderSize) : undefined;
    if (maxOrderSize && signal.priceUsd > 0 && orderAmount * signal.priceUsd > maxOrderSize) {
      throw new Error(`Strategy order notional exceeds deployment maxOrderSize ($${maxOrderSize})`);
    }

    await cexRiskService.enforceOrderRisk({
      userId: row.user_id,
      symbol: tradingPair,
      amount: orderAmount,
      priceUsd: signal.priceUsd || undefined,
    });

    const minuteBucket = Math.floor(Date.now() / 60_000);
    const result = await ccxtService.placeMarketOrderForCredential(
      credentialId,
      row.user_id,
      tradingPair,
      signal.side,
      orderAmount,
      `strat:${row.execution_id}:${minuteBucket}`
    );

    stats.ordersExecuted++;
    unifiedStatsUpdater.emitTradeEvent(row.user_id, Number(result.cost || orderAmount * signal.priceUsd));

    await pool.query(
      `INSERT INTO execution_logs (execution_id, event_type, message, metadata)
       VALUES ($1, 'order', $2, $3)`,
      [row.execution_id, `Executed ${signal.side} ${orderAmount} ${tradingPair}`, JSON.stringify(result)]
    );
  }
}

export const yukiStrategyRunner = new YukiStrategyRunner();
