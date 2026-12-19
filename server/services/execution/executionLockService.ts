import crypto from 'crypto';
import { redisService } from '../redis';
import { logger } from '../../utils/logger';

export class ExecutionLockError extends Error {
  constructor(
    message: string,
    public readonly status: number = 503,
    public readonly code:
      | 'EXECUTION_LOCK_UNAVAILABLE'
      | 'EXECUTION_LOCK_CONTENTION' = 'EXECUTION_LOCK_UNAVAILABLE'
  ) {
    super(message);
    this.name = 'ExecutionLockError';
  }
}

export interface ExecutionLockHandle {
  key: string;
  token: string;
  release: () => Promise<void>;
}

/**
 * Fail-closed distributed execution lock backed by Redis.
 *
 * Unlike public read-only rate limiters, financial execution locks MUST NOT
 * fall back to per-process in-memory Maps when Redis is unavailable.
 */
export class ExecutionLockService {
  private readonly defaultTtlMs = 30_000;

  async acquireLock(resourceKey: string, ttlMs: number = this.defaultTtlMs): Promise<ExecutionLockHandle> {
    const status = redisService.getStatus?.();
    if (!status || !status.connected || status.usingFallback) {
      throw new ExecutionLockError(
        'Distributed execution lock unavailable (Redis disconnected)',
        503,
        'EXECUTION_LOCK_UNAVAILABLE'
      );
    }

    const token = crypto.randomUUID();
    const lockKey = `lock:exec:${resourceKey}`;
    const ttlSeconds = Math.max(1, Math.ceil(ttlMs / 1000));

    let acquired = false;
    try {
      const client = (redisService as any).getClient?.();
      if (client && typeof client.set === 'function') {
        const result = await client.set(lockKey, token, { NX: true, PX: ttlMs });
        acquired = result === 'OK';
      } else {
        const result = await (redisService as any).setnx?.(lockKey, token, ttlSeconds);
        acquired = Boolean(result);
      }
    } catch (error) {
      logger.error('[ExecutionLockService] Redis lock error', { lockKey, error });
      throw new ExecutionLockError(
        'Distributed execution lock failed',
        503,
        'EXECUTION_LOCK_UNAVAILABLE'
      );
    }

    if (!acquired) {
      throw new ExecutionLockError(
        `Execution already in progress for ${resourceKey}`,
        409,
        'EXECUTION_LOCK_CONTENTION'
      );
    }

    return {
      key: lockKey,
      token,
      release: async () => {
        try {
          const client = (redisService as any).getClient?.();
          if (client && typeof client.eval === 'function') {
            await client.eval(
              `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`,
              { keys: [lockKey], arguments: [token] }
            );
          } else {
            const current = await redisService.get<string>(lockKey);
            if (current === token) {
              await redisService.del(lockKey);
            }
          }
        } catch (error) {
          logger.warn('[ExecutionLockService] Failed to release execution lock', { lockKey, error });
        }
      },
    };
  }
}

export const executionLockService = new ExecutionLockService();
