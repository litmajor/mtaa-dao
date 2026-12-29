import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from "../shared/schema.js";
import { metricsCollector } from './monitoring/metricsCollector';
import { Logger, registerDbLogSink } from './utils/logger';
import {
  getRedisInstance,
  getRedisInstanceCount,
  isRedisConnected,
  REDIS_COMMAND_TIMEOUT_MS,
} from './config/redisConnectionManager';

const DEFAULT_POOL_MAX = parseInt(process.env.DATABASE_POOL_MAX || '50', 10);
const DEFAULT_LOG_POOL_MAX = Math.max(1, parseInt(process.env.DATABASE_LOG_POOL_MAX || '1', 10));
const DEFAULT_IDLE_TIMEOUT = parseInt(process.env.DATABASE_POOL_IDLE_TIMEOUT_MS || '30000', 10);
const DEFAULT_CONN_TIMEOUT = parseInt(process.env.DATABASE_POOL_CONN_TIMEOUT_MS || '10000', 10);

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

const poolOptions = {
  connectionString: process.env.DATABASE_URL,
  idleTimeoutMillis: DEFAULT_IDLE_TIMEOUT,
  connectionTimeoutMillis: DEFAULT_CONN_TIMEOUT,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000,
  ssl: process.env.DATABASE_URL.includes('neon') || process.env.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: false }
    : false,
};

export const pool = new Pool({ ...poolOptions, max: DEFAULT_POOL_MAX });
export const systemLogPool = new Pool({ ...poolOptions, max: DEFAULT_LOG_POOL_MAX });

// Handle pool errors
pool.on('error', (err: unknown) => {
  console.error('Unexpected PostgreSQL pool error:', err instanceof Error ? err.message : String(err));
});

systemLogPool.on('error', (err: unknown) => {
  console.error('Unexpected PostgreSQL system-log pool error:', err instanceof Error ? err.message : String(err));
});

registerDbLogSink(async (level, message, service, metadata) => {
  const query = systemLogPool.query(
    `INSERT INTO system_logs (id, level, message, service, metadata, timestamp)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [randomUUID(), level, message, service, metadata, new Date()]
  );
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      query,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Database system-log write timed out')),
          Math.min(DEFAULT_CONN_TIMEOUT, 3000)
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
});

let redisMetricsInFlight = false;
let lastRedisMemoryWarningAt = 0;

async function collectRedisMemoryMetrics(): Promise<void> {
  if (redisMetricsInFlight) return;
  redisMetricsInFlight = true;
  try {
    if (!isRedisConnected() || getRedisInstanceCount() === 0) {
      metricsCollector.reportRedisMemory(false, null, null);
      return;
    }

    const client = getRedisInstance();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const info = await Promise.race([
        client.info('memory'),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Redis memory metrics request timed out')),
            REDIS_COMMAND_TIMEOUT_MS
          );
        }),
      ]);
      const usedMemory = info.match(/^used_memory:(\d+)/m);
      const maxMemory = info.match(/^maxmemory:(\d+)/m);
      const evictionPolicy = info.match(/^maxmemory_policy:([^\r\n]+)/m);
      metricsCollector.reportRedisMemory(
        true,
        usedMemory ? Number(usedMemory[1]) : null,
        maxMemory ? Number(maxMemory[1]) : null,
        evictionPolicy?.[1].trim()
      );
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } catch (error) {
    metricsCollector.reportRedisMemory(isRedisConnected(), null, null);
    const now = Date.now();
    if (now - lastRedisMemoryWarningAt >= 60_000) {
      lastRedisMemoryWarningAt = now;
      console.warn(
        '[DB Metrics] Failed to collect Redis memory metrics:',
        error instanceof Error ? error.message : String(error)
      );
    }
  } finally {
    redisMetricsInFlight = false;
  }
}

// Export a wait helper for startup to block until DB is available.
// Uses exponential backoff and configurable retries via env or params.
export async function waitForDatabase(options?: { retries?: number; initialDelayMs?: number; maxDelayMs?: number }) {
  const retries = options?.retries ?? parseInt(process.env.DATABASE_WAIT_RETRIES || '10', 10);
  const initialDelayMs = options?.initialDelayMs ?? parseInt(process.env.DATABASE_WAIT_INITIAL_DELAY_MS || '2000', 10);
  const maxDelayMs = options?.maxDelayMs ?? parseInt(process.env.DATABASE_WAIT_MAX_DELAY_MS || '60000', 10);

  for (let i = 0; i < retries; i++) {
    try {
      const client = await pool.connect();
      console.log('PostgreSQL connected successfully');
      client.release();

      try {
        const logClient = await systemLogPool.connect();
        logClient.release();
        console.log('PostgreSQL system log pool pre-warmed successfully');
      } catch (logPoolError) {
        console.warn(
          '[DBLog] System log pool prewarm failed; database logging will retry asynchronously',
          logPoolError instanceof Error ? logPoolError.message : String(logPoolError)
        );
      }
      return;
    } catch (err: unknown) {
      const attempt = i + 1;
      const delay = Math.min(initialDelayMs * Math.pow(2, i), maxDelayMs);
      if (attempt < retries) {
        console.log(`⏳ PostgreSQL connection attempt ${attempt}/${retries} failed, retrying in ${Math.round(delay/1000)}s...`);
        await new Promise(resolve => setTimeout(resolve, delay));
      } else {
        console.error('❌ Failed to connect to PostgreSQL after retries:', err instanceof Error ? err.message : String(err));
        console.error('   Please check your DATABASE_URL and network connectivity');
        throw err;
      }
    }
  }
}

// Export typed database instance
export const db: NodePgDatabase<typeof schema> = drizzle(pool, { schema });

// Emit pool metrics periodically to metricsCollector
try {
  let lastLoggedPoolStatus: string | null = null;

  // report every 10s
  setInterval(() => {
    try {
      const total = (pool as Pool & { totalCount?: number }).totalCount ?? 0;
      const idle = (pool as Pool & { idleCount?: number }).idleCount ?? 0;
      const waiting = (pool as Pool & { waitingCount?: number }).waitingCount ?? 0;
      const active = Math.max(0, total - idle);
      const logTotal = systemLogPool.totalCount ?? 0;
      const logIdle = systemLogPool.idleCount ?? 0;
      const logWaiting = systemLogPool.waitingCount ?? 0;

      // Report detailed pool gauges to metrics collector
      metricsCollector.reportDbPoolMetrics(total, idle, waiting);
      metricsCollector.reportDbLogPoolMetrics(logTotal, logIdle, logWaiting);
      const dbLogQueue = Logger.getDbLogQueueStats();
      metricsCollector.reportDbLogQueueMetrics(
        dbLogQueue.pending,
        dbLogQueue.active,
        dbLogQueue.dropped,
        dbLogQueue.rateLimited,
        dbLogQueue.persisted,
        dbLogQueue.failed
      );

      const poolStatus = `total=${total}, idle=${idle}, active=${active}, waiting=${waiting}`;
      if (poolStatus === lastLoggedPoolStatus) return;
      lastLoggedPoolStatus = poolStatus;

      if (waiting > 0 || idle <= 2 || active >= Math.max(1, DEFAULT_POOL_MAX - 2)) {
        console.warn(`[DB POOL] ${poolStatus}`);
      } else {
        console.debug(`[DB POOL] ${poolStatus}`);
      }
    } catch (err: unknown) {
      // avoid crashing the process if metric collection fails
      console.error('Error collecting DB pool metrics:', err instanceof Error ? err.message : String(err));
    }
  }, 10000);
} catch (err) {
  console.error('Failed to start DB metrics emitter:', err instanceof Error ? err.message : String(err));
}

setInterval(() => void collectRedisMemoryMetrics(), 30_000).unref();