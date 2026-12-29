/**
 * 🔴 SINGLETON REDIS CONNECTION MANAGER
 * 
 * This is the ONLY place where Redis clients are created.
 * All services MUST use getInstance() to get the shared connection.
 * 
 * Pattern violations (creating new Redis instances) will be logged with stack traces.
 */

import { createClient} from 'redis';
import type { RedisClientType } from 'redis';
import { formatErrorDetails } from '../utils/errorDetails';
import { logger } from '../utils/logger';

function envInt(name: string, fallback: number): number {
  const parsed = parseInt(process.env[name] || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const REDIS_CONNECT_TIMEOUT_MS = envInt('REDIS_CONNECT_TIMEOUT_MS', 2000);
export const REDIS_COMMAND_TIMEOUT_MS = envInt('REDIS_COMMAND_TIMEOUT_MS', 1500);
const REDIS_MAX_RECONNECT_DELAY_MS = envInt('REDIS_MAX_RECONNECT_DELAY_MS', 10000);
// A client that has been not-ready this long is reset in place (see resetStalledConnection).
const REDIS_STALL_RESET_MS = envInt('REDIS_STALL_RESET_MS', 10000);
const REDIS_ERROR_LOG_INTERVAL_MS = envInt('REDIS_ERROR_LOG_INTERVAL_MS', 60000);

function redisConfigValue(response: unknown, key: string): string | undefined {
  if (Array.isArray(response) && response.length >= 2) {
    return String(response[1]);
  }
  if (response && typeof response === 'object') {
    const config = response as Record<string, unknown>;
    const value = config[key] || config[key.replace(/-/g, '_')] || Object.values(config)[0];
    return typeof value === 'string' ? value : undefined;
  }
  return typeof response === 'string' ? response : undefined;
}

class RedisConnectionManager {
  private static instance: RedisClientType | null = null;
  private static initPromise: Promise<RedisClientType> | null = null;
  private static instanceCount = 0;
  private static fallbackStore = new Map<string, { value: string; expiresAt: number }>();
  private static lastError: string | null = null;
  private static lastErrorAt: number | null = null;
  private static lastErrorLogAt = 0;
  private static notReadySince: number | null = null;
  private static resetting = false;

  /**
   * Get or create the SINGLE Redis instance for this process
   */
  static getInstance(): RedisClientType {
    if (!this.instance) {
      // Log the stack trace to see WHO is calling this
      const stack = new Error().stack?.split('\n').slice(2, 4).join('\n') || '';
      logger.debug(`[REDIS-SINGLETON] First instance creation from:\n${stack}`);
      
      this.instance = this.createClient();
    }
    return this.instance;
  }

  /**
   * Asynchronously get initialized instance (waits for ready)
   */
  static async getInitializedInstance(): Promise<RedisClientType> {
    if (!this.initPromise) {
      this.initPromise = this.initializeClient().catch((err) => {
        this.initPromise = null;
        throw err;
      });
    }
    return this.initPromise;
  }

  /**
   * Create the Redis client (called ONCE)
   */
  private static clearInstance(): void {
    this.instance = null;
    this.initPromise = null;
  }

  private static createClient(): RedisClientType {
    this.instanceCount++;
    
    if (this.instanceCount > 1) {
      logger.error(
        `[REDIS-VIOLATION] ⚠️  Multiple Redis instances detected! Instance #${this.instanceCount}`
      );
      logger.error(
        `[REDIS-VIOLATION] Services are doing: new Redis(...) instead of getInstance()`
      );
      const stack = new Error().stack;
      logger.error(`[REDIS-VIOLATION] Stack:\n${stack}`);
    }

    const url = process.env.REDIS_URL || this.buildUrl();

    logger.info(`[REDIS] Creating Redis client (instance #${this.instanceCount})`);
    logger.debug(`[REDIS] URL: ${url.replace(/:[^@]*@/, ':***@')}`);

    const client = createClient({
      url,
      // Fail fast instead of queueing commands forever while disconnected.
      disableOfflineQueue: true,
      socket: {
        connectTimeout: REDIS_CONNECT_TIMEOUT_MS,
        socketTimeout: 30000,
        keepAlive: true,
        noDelay: true,
        // Never give up: keep reconnecting in the background (capped backoff)
        // so Redis recovers without a process restart.
        reconnectStrategy: (retries: number) => {
          const delay = Math.min(REDIS_MAX_RECONNECT_DELAY_MS, 250 * Math.pow(2, Math.min(retries, 10)));
          return delay + Math.floor(Math.random() * 250);
        },
      },
      pingInterval: 10000,
    });

    // Start connecting eagerly while still allowing callers to wait for ready.
    void client.connect().catch((err: Error) => {
      logger.warn(`[REDIS] Initial connect attempt failed: ${err.message}`);
    });

    client.on('connect', () => {
      logger.info(`[REDIS] ✅ Connected (instance #${this.instanceCount})`);
    });

    client.on('error', (err: any) => {
      this.notReadySince ??= Date.now();
      this.lastError = err?.message || String(err);
      this.lastErrorAt = Date.now();
      // Throttle: a dead Redis emits an error on every reconnect attempt.
      if (Date.now() - this.lastErrorLogAt >= REDIS_ERROR_LOG_INTERVAL_MS) {
        this.lastErrorLogAt = Date.now();
        logger.warn(`[REDIS] ❌ Error: ${this.lastError} (further errors throttled for ${REDIS_ERROR_LOG_INTERVAL_MS}ms)`, { code: err?.code });
      }
    });

    client.on('reconnecting', () => {
      this.notReadySince ??= Date.now();
      logger.debug(`[REDIS] 🔄 Reconnecting...`);
    });

    client.on('ready', () => {
      this.notReadySince = null;
      this.lastErrorLogAt = 0;
      logger.info(`[REDIS] 🚀 Ready (instance #${this.instanceCount})`);
    });

    const cleanup = () => {
      // Ignore our own in-place resets and events from a client that is no longer the singleton.
      if (this.resetting || this.instance !== client) return;
      logger.warn(`[REDIS] Connection ended/closed (instance #${this.instanceCount}), clearing singleton`);
      this.clearInstance();
    };

    client.on('end', cleanup);
    client.on('close', cleanup);

    return client as RedisClientType;
  }

  /**
   * Build Redis URL from environment variables
   */
  private static buildUrl(): string {
    const host = process.env.REDIS_HOST || 'localhost';
    const port = process.env.REDIS_PORT || '6379';
    const password = process.env.REDIS_PASSWORD;
    const db = process.env.REDIS_DB || '0';

    if (password) {
      return `redis://:${encodeURIComponent(password)}@${host}:${port}/${db}`;
    } else {
      return `redis://${host}:${port}/${db}`;
    }
  }

  /**
   * Initialize and wait for ready
   */
  private static async initializeClient(): Promise<RedisClientType> {
    const client = this.getInstance();

    if (client.isReady) {
      await this.ensureNoEvictionPolicy(client);
      return client;
    }

    return new Promise((resolve, reject) => {
      let timeoutHandle: NodeJS.Timeout | undefined;
      const cleanup = () => {
        client.removeListener('ready', onReady);
        client.removeListener('error', onError);
        if (timeoutHandle) clearTimeout(timeoutHandle);
      };

      const onReady = () => {
        cleanup();
        // Do not hand out the shared client until its eviction policy is verified.
        this.ensureNoEvictionPolicy(client).then(() => resolve(client), reject);
      };

      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };

      client.once('ready', onReady);
      client.once('error', onError);

      timeoutHandle = setTimeout(() => {
        cleanup();
        reject(new Error(`Redis initialization timeout (${REDIS_CONNECT_TIMEOUT_MS}ms)`));
      }, REDIS_CONNECT_TIMEOUT_MS);
    });
  }

  /**
   * Ensure Redis eviction policy is set to `noeviction`. Attempt to auto-correct
   * if it differs. Non-fatal — failures here are logged but do not stop startup.
   */
  private static async ensureNoEvictionPolicy(client: RedisClientType): Promise<void> {
    try {
      const resp = await client.sendCommand(['CONFIG', 'GET', 'maxmemory-policy']);
      const current = redisConfigValue(resp, 'maxmemory-policy');

      if (current?.toLowerCase() !== 'noeviction') {
        if (current) {
          logger.warn(`[REDIS] Eviction policy is ${current}. Correcting to noeviction`);
        } else {
          logger.warn('[REDIS] Could not determine maxmemory-policy; attempting to set noeviction');
        }
        await client.sendCommand(['CONFIG', 'SET', 'maxmemory-policy', 'noeviction']);

        const verificationResponse = await client.sendCommand(['CONFIG', 'GET', 'maxmemory-policy']);
        const verifiedPolicy = redisConfigValue(verificationResponse, 'maxmemory-policy');
        if (verifiedPolicy?.toLowerCase() !== 'noeviction') {
          logger.error('[REDIS] Could not verify maxmemory-policy=noeviction; configure this in the Redis provider', {
            actualPolicy: verifiedPolicy ?? 'unknown',
          });
          return;
        }
        logger.info('[REDIS] Eviction policy verified as noeviction');
      }
    } catch (err) {
      logger.error('[REDIS] Could not enforce maxmemory-policy=noeviction; configure this in the Redis provider', {
        error: formatErrorDetails(err),
      });
    }
  }

  /**
   * node-redis can wedge (open but never ready again) if Redis goes away
   * mid-handshake, e.g. a reconnect lands while Redis is shutting down. If the
   * singleton has been not-ready for REDIS_STALL_RESET_MS, destroy and reconnect
   * the SAME client object so every holder of the reference recovers too.
   * Returns true if a reset was started.
   */
  static resetStalledConnection(): boolean {
    const client = this.instance;
    if (!client || client.isReady || this.notReadySince === null) return false;
    if (Date.now() - this.notReadySince < REDIS_STALL_RESET_MS) return false;

    logger.warn(`[REDIS] Client not ready for ${Date.now() - this.notReadySince}ms – resetting connection`);
    this.notReadySince = Date.now();
    this.initPromise = null;
    this.resetting = true;
    try {
      if (client.isOpen) client.destroy();
    } catch (err) {
      logger.debug(`[REDIS] destroy() during reset failed: ${String(err)}`);
    } finally {
      this.resetting = false;
    }
    client.connect().catch((err: Error) => {
      logger.debug(`[REDIS] Reconnect after reset failed: ${err.message}`);
    });
    return true;
  }

  /**
   * Get instance count (for diagnostics)
   */
  static getInstanceCount(): number {
    return this.instanceCount;
  }

  /**
   * Check if Redis is connected
   */
  static isConnected(): boolean {
    return this.instance?.isReady || false;
  }

  static getLastError(): { message: string | null; at: number | null } {
    return { message: this.lastError, at: this.lastErrorAt };
  }

  /**
   * Get fallback store (for when Redis is offline)
   */
  static getFallbackStore(): Map<string, { value: string; expiresAt: number }> {
    return this.fallbackStore;
  }

  /**
   * Disconnect (graceful shutdown)
   */
  static async disconnect(): Promise<void> {
    if (this.instance) {
      logger.info(`[REDIS] Gracefully disconnecting...`);
      try {
        await this.instance.quit();
      } catch (err) {
        logger.warn(`[REDIS] Error during disconnect: ${String(err)}`);
      }
      this.instance = null;
      this.initPromise = null;
    }
  }
}

export const getRedisInstance = () => RedisConnectionManager.getInstance();
export const getRedisInstanceAsync = () => RedisConnectionManager.getInitializedInstance();
export const getRedisInstanceCount = () => RedisConnectionManager.getInstanceCount();
export const resetStalledRedisConnection = () => RedisConnectionManager.resetStalledConnection();
export const isRedisConnected = () => RedisConnectionManager.isConnected();
export const getRedisLastError = () => RedisConnectionManager.getLastError();

export default RedisConnectionManager;
