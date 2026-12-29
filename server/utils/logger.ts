import { createLogger, format, transports, type Logger as WinstonLogger } from 'winston';
import { env, isDevelopment, isProduction } from '../../shared/config.ts';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';

const { combine, timestamp, errors, json, colorize, printf } = format;

const REDACTED_VALUE = '[REDACTED_FOR_SECURITY]';
const SENSITIVE_KEY_PATTERN = /(password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie|session|mnemonic|apikey|pin|ip[_-]?address|access[_-]?token|refresh[_-]?token|private[_-]?key|client_secret|jwt)/i;

function redactSensitiveData<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }

  // Prevent RangeError stack overflow on circular references
  if (seen.has(value)) {
    return '[Circular]' as T;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen)) as T;
  }

  if (value instanceof Error) {
    const sanitizedError: Record<string, unknown> = {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
    for (const [key, nestedValue] of Object.entries(value)) {
      sanitizedError[key] = SENSITIVE_KEY_PATTERN.test(key)
        ? REDACTED_VALUE
        : redactSensitiveData(nestedValue, seen);
    }
    return sanitizedError as T;
  }

  const redacted: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      redacted[key] = REDACTED_VALUE;
    } else {
      redacted[key] = redactSensitiveData(nestedValue, seen);
    }
  }
  return redacted as T;
}

const devFormat = printf((info) => {
  const { level, message, timestamp, service, ...meta } = info;
  const metaStr = Object.keys(meta).length > 0 ? `\n${JSON.stringify(meta, null, 2)}` : '';
  return `${timestamp} [${service}] ${level}: ${message}${metaStr}`;
});

const winstonLogger: WinstonLogger = createLogger({
  level: env.LOG_LEVEL || 'info',
  format: combine(
    timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    errors({ stack: true }),
    isDevelopment ? combine(colorize(), devFormat) : json()
  ),
  defaultMeta: { service: 'mtaa-dao-api' },
  transports: [
    new transports.Console({
      silent: env.NODE_ENV === 'test',
    }),
  ],
});

if (isProduction) {
  fs.mkdirSync(path.join(process.cwd(), 'logs'), { recursive: true });

  winstonLogger.add(
    new transports.File({
      filename: 'logs/error.log',
      level: 'error',
      maxsize: 10485760,
      maxFiles: 5,
    })
  );

  winstonLogger.add(
    new transports.File({
      filename: 'logs/combined.log',
      maxsize: 10485760,
      maxFiles: 10,
    })
  );
}

export interface LogContext {
  userId?: string;
  sessionId?: string;
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
  action?: string;
  resource?: string;
  resourceId?: string;
  duration?: number;
  statusCode?: number;
  [key: string]: unknown;
}

export type DbLogSink = (
  level: string,
  message: string,
  service: string,
  meta: Record<string, unknown>
) => Promise<void>;

interface PendingDbLog {
  logger: Logger;
  level: string;
  message: string;
  metadata: Record<string, unknown>;
}

export interface DbLogQueueStats {
  pending: number;
  active: number;
  dropped: number;
  rateLimited: number;
  persisted: number;
  failed: number;
}

let customDbLogSink: DbLogSink | null = null;

/** Optional: register a DB log sink at startup to decouple logger from storage.ts */
export function registerDbLogSink(sink: DbLogSink): void {
  customDbLogSink = sink;
}

export class Logger {
  private service: string;
  private context: LogContext;

  private static DB_INFO_LOG_RATE_LIMIT = 20;
  private static dbLogWindowStart = Date.now();
  private static dbLogCount = 0;
  private static dbLoggingDisabledUntil = 0;
  private static fallbackDirEnsured = false;
  private static dbSinkUnavailableWarned = false;
  private static readonly MAX_DB_LOG_QUEUE = 500;
  private static dbLogQueue: PendingDbLog[] = [];
  private static dbLogQueueRunning = false;
  private static dbLogDropped = 0;
  private static dbLogRateLimited = 0;
  private static dbLogPersisted = 0;
  private static dbLogFailed = 0;
  private static dbLogQueueWarningAt = 0;

  static getDbLogQueueStats(): DbLogQueueStats {
    return {
      pending: Logger.dbLogQueue.length,
      active: Logger.dbLogQueueRunning ? 1 : 0,
      dropped: Logger.dbLogDropped,
      rateLimited: Logger.dbLogRateLimited,
      persisted: Logger.dbLogPersisted,
      failed: Logger.dbLogFailed,
    };
  }

  static async flushDatabaseLogs(timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Logger.dbLogQueueRunning || Logger.dbLogQueue.length > 0) {
      if (!Logger.dbLogQueueRunning) void Logger.drainDbLogQueue();
      if (Date.now() >= deadline) {
        console.warn('[DBLog] Timed out waiting for queued database logs to flush', {
          ...Logger.getDbLogQueueStats(),
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  private static async drainDbLogQueue(): Promise<void> {
    if (Logger.dbLogQueueRunning) return;
    Logger.dbLogQueueRunning = true;

    try {
      while (Logger.dbLogQueue.length > 0) {
        const entry = Logger.dbLogQueue.shift()!;
        try {
          await entry.logger.logToDatabase(entry.level, entry.message, entry.metadata);
        } catch (error: unknown) {
          Logger.dbLogFailed++;
          console.error('[DBLog] Queue worker failed to persist log', redactSensitiveData(error));
        }
      }
    } finally {
      Logger.dbLogQueueRunning = false;
      if (Logger.dbLogQueue.length > 0) {
        void Logger.drainDbLogQueue();
      }
    }
  }

  private async writeFallbackLog(
    level: string,
    message: string,
    metadata: Record<string, unknown>,
    persistence = 'database-rate-limited'
  ): Promise<void> {
    try {
      const fallbackDir = path.join(process.cwd(), 'logs');
      if (!Logger.fallbackDirEnsured) {
        await fs.promises.mkdir(fallbackDir, { recursive: true });
        Logger.fallbackDirEnsured = true;
      }
      const fallbackPath = path.join(fallbackDir, 'db-fallback.log');
      const payload = {
        timestamp: new Date().toISOString(),
        level,
        service: this.service,
        message,
        metadata,
        persistence,
      };
      await fs.promises.appendFile(fallbackPath, JSON.stringify(payload) + '\n');
    } catch (error) {
      console.error('[DBLog] Failed to write fallback log', redactSensitiveData(error));
    }
  }

  constructor(service: string = 'api', context: LogContext = {}) {
    this.service = service;
    this.context = context;
  }

  static getLogger(): Logger {
    return logger;
  }

  child(context: LogContext): Logger {
    return new Logger(this.service, { ...this.context, ...context });
  }

  private async logToDatabase(
    level: string,
    message: string,
    alreadySanitizedMeta: Record<string, unknown>
  ): Promise<void> {
    const now = Date.now();
    if (now < Logger.dbLoggingDisabledUntil) {
      Logger.dbLogRateLimited++;
      await this.writeFallbackLog(level, message, alreadySanitizedMeta, 'database-circuit-open');
      return;
    }

    if (now - Logger.dbLogWindowStart > 60_000) {
      Logger.dbLogWindowStart = now;
      Logger.dbLogCount = 0;
    }

    if (level === 'info' && Logger.dbLogCount >= Logger.DB_INFO_LOG_RATE_LIMIT) {
      Logger.dbLogRateLimited++;
      await this.writeFallbackLog(level, message, alreadySanitizedMeta, 'database-info-rate-limited');
      return;
    }

    if (level === 'info') Logger.dbLogCount++;

    try {
      if (customDbLogSink) {
        await customDbLogSink(level, message, this.service, alreadySanitizedMeta);
        Logger.dbLogPersisted++;
        return;
      }

      // Backwards-compatible fallback if registerDbLogSink wasn't called
      const { storage } = await import('../storage.ts');
      if (!storage || typeof storage.createSystemLog !== 'function') {
        if (!Logger.dbSinkUnavailableWarned) {
          Logger.dbSinkUnavailableWarned = true;
          console.warn('[DBLog] Database log sink is unavailable; logs will not be persisted to the database');
        }
        Logger.dbLogFailed++;
        return;
      }

      await storage.createSystemLog(level, message, this.service, alreadySanitizedMeta);
      Logger.dbLogPersisted++;
    } catch (error: unknown) {
      Logger.dbLogFailed++;
      const errorMsg = error instanceof Error ? error.message : String(error);
      const critical = /timeout|too many clients|connection terminated|ECONNREFUSED|pool.*exhausted/i;
      const errorContext = redactSensitiveData({
        level,
        service: this.service,
        error,
      });

      console.error('[DBLog] Failed to persist log record', errorContext);

      if (customDbLogSink && !critical.test(errorMsg)) {
        await this.writeFallbackLog(level, message, {
          ...alreadySanitizedMeta,
          dbError: errorContext.error,
        }, 'database-failure');
      }

      if (critical.test(errorMsg)) {
        Logger.dbLoggingDisabledUntil = Date.now() + 60_000;
        console.error('[DBLog] Critical database logging failure; disabling DB logging for 60s', errorContext);
        await this.writeFallbackLog(level, message, {
          ...alreadySanitizedMeta,
          dbError: errorContext.error,
        }, 'database-failure');
      }
    }
  }

  private log(level: string, message: string, meta: Record<string, unknown> = {}) {
    // Redact once and reuse for both Winston and DB sink
    const logData = redactSensitiveData({
      service: this.service,
      ...this.context,
      ...meta,
    });

    winstonLogger.log(level, message, logData);

    if (['error', 'warn', 'info'].includes(level)) {
      this.enqueueDatabaseLog(level, message, logData);
    }
  }

  private enqueueDatabaseLog(
    level: string,
    message: string,
    metadata: Record<string, unknown>
  ): void {
    const startupState = (globalThis as typeof globalThis & { isServerStarting?: boolean }).isServerStarting;
    if (startupState !== false) return;

    if (Logger.dbLogQueue.length >= Logger.MAX_DB_LOG_QUEUE) {
      Logger.dbLogDropped++;
      if (level !== 'info') {
        void this.writeFallbackLog(level, message, metadata, 'database-queue-full');
      }
      const now = Date.now();
      if (now - Logger.dbLogQueueWarningAt >= 60_000) {
        Logger.dbLogQueueWarningAt = now;
        console.warn(
          `[DBLog] Database log queue full; ${Logger.dbLogDropped} records have skipped DB persistence`
        );
      }
      return;
    }

    const entry = { logger: this, level, message, metadata };
    if (level === 'info') {
      Logger.dbLogQueue.push(entry);
    } else {
      const firstInfoIndex = Logger.dbLogQueue.findIndex((queued) => queued.level === 'info');
      if (firstInfoIndex < 0) Logger.dbLogQueue.push(entry);
      else Logger.dbLogQueue.splice(firstInfoIndex, 0, entry);
    }
    void Logger.drainDbLogQueue();
  }

  error(message: string, error?: Error | unknown, meta: Record<string, unknown> = {}) {
    let errorMeta: Record<string, unknown> = {};
    if (error instanceof Error) {
      errorMeta = { error }; // redactSensitiveData handles Error instances safely
    } else if (error !== undefined && error !== null) {
      errorMeta = { error };
    }

    this.log('error', message, { ...errorMeta, ...meta });
  }

  warn(message: string, meta: Record<string, unknown> = {}) {
    this.log('warn', message, meta);
  }

  info(message: string, meta: Record<string, unknown> = {}) {
    this.log('info', message, meta);
  }

  debug(message: string, meta: Record<string, unknown> = {}) {
    this.log('debug', message, meta);
  }

  access(level: 'info' | 'warn' | 'error', message: string, meta: Record<string, unknown> = {}) {
    const logData = redactSensitiveData({
      service: this.service,
      ...this.context,
      ...meta,
    });
    winstonLogger.log(level, message, logData);
  }

  async auditLog(action: string, resource: string, details: Record<string, unknown> = {}) {
    this.info(`Audit: ${action} on ${resource}`, { audit: true, action, resource, details });
  }

  async performanceLog(operation: string, duration: number, meta: Record<string, unknown> = {}) {
    this.info(`Performance: ${operation} took ${duration}ms`, { performance: true, operation, duration, ...meta });
  }

  async securityLog(event: string, severity: 'low' | 'medium' | 'high' | 'critical', details: Record<string, unknown> = {}) {
    this.error(`Security: ${event}`, undefined, { security: true, severity, event, details });
  }
}

type RequestWithLogger = Request & { requestId?: string | string[]; logger?: Logger };

export const logger = new Logger();

export const requestLogger = (req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  const rawRequestId = req.headers['x-request-id'];
  const requestId: string = Array.isArray(rawRequestId)
    ? (rawRequestId[0] ?? crypto.randomUUID())
    : (rawRequestId ?? crypto.randomUUID());

  (req as RequestWithLogger).requestId = requestId;
  res.setHeader('X-Request-ID', requestId);
  const userClaimsSub = (req as Request & { user?: { claims?: Record<string, unknown> } }).user?.claims?.sub;

  const reqLogger = logger.child({
    requestId,
    method: req.method,
    path: req.path,
    userId: typeof userClaimsSub === 'string' ? userClaimsSub : undefined,
  });

  (req as RequestWithLogger).logger = reqLogger;

  res.once('finish', () => {
    const durationMs = Date.now() - start;
    const level = res.statusCode >= 500
      ? 'error'
      : res.statusCode >= 400 || durationMs >= 1000
        ? 'warn'
        : 'info';

    logger.access(level, 'HTTP request completed', {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs,
    });
  });

  next();
};

export const logStartup = (port: string) => {
  logger.info('🚀 Server starting up', {
    port,
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
};

export const logShutdown = (reason: string) => {
  logger.warn('🛑 Server shutting down', { reason });
};