import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createSystemLogMock = vi.fn();
const appendFileMock = vi.fn();
const mkdirMock = vi.fn();
const existsSyncMock = vi.fn(() => true);
const mkdirSyncMock = vi.fn();
const winstonLogMock = vi.fn();

vi.mock('winston', () => ({
  createLogger: vi.fn(() => ({
    log: winstonLogMock,
    add: vi.fn(),
  })),
  format: {
    combine: vi.fn((...parts: unknown[]) => parts),
    timestamp: vi.fn(() => 'timestamp'),
    errors: vi.fn(() => 'errors'),
    json: vi.fn(() => 'json'),
    colorize: vi.fn(() => 'colorize'),
    simple: vi.fn(() => 'simple'),
    printf: vi.fn((formatter: (...args: any[]) => string) => formatter),
  },
  transports: {
    Console: class {},
    File: class {},
  },
}));

vi.mock('../../shared/config.ts', () => ({
  env: {
    LOG_LEVEL: 'info',
    NODE_ENV: 'test',
    ENABLE_REQUEST_LOGGING: 'true',
  },
  isDevelopment: false,
  isProduction: false,
}));

vi.mock('fs', () => ({
  default: {
    existsSync: existsSyncMock,
    mkdirSync: mkdirSyncMock,
    promises: {
      mkdir: mkdirMock,
      appendFile: appendFileMock,
    },
  },
}));

vi.mock('../storage.ts', () => ({
  storage: {
    createSystemLog: createSystemLogMock,
  },
}));

describe('logger infrastructure safeguards', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    createSystemLogMock.mockResolvedValue(undefined);
    existsSyncMock.mockReturnValue(true);
    mkdirSyncMock.mockImplementation(() => undefined);
    appendFileMock.mockResolvedValue(undefined);
    mkdirMock.mockResolvedValue(undefined);
    (globalThis as typeof globalThis & { isServerStarting?: boolean }).isServerStarting = false;
    (vi as any).unstubAllEnvs?.();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips DB writes for all log levels during startup', async () => {
    const { Logger } = await import('../utils/logger');
    const instance = new Logger('service-a');

    (globalThis as typeof globalThis & { isServerStarting?: boolean }).isServerStarting = true;
    instance.info('bootstrap');
    instance.warn('startup warning');
    instance.error('startup failure', new Error('test error'));
    await Promise.resolve();

    expect(createSystemLogMock).not.toHaveBeenCalled();
    expect(winstonLogMock).toHaveBeenCalledTimes(3);
  });

  it('skips DB writes until startup state is explicitly complete', async () => {
    delete (globalThis as typeof globalThis & { isServerStarting?: boolean }).isServerStarting;
    const { Logger } = await import('../utils/logger');
    const instance = new Logger('service-boot');

    instance.info('module import log');
    await Promise.resolve();

    expect(createSystemLogMock).not.toHaveBeenCalled();
  });

  it('opens the circuit and writes a fallback log on a critical DB failure', async () => {
    createSystemLogMock.mockRejectedValue(new Error('connection terminated'));

    const { Logger } = await import('../utils/logger');
    const instance = new Logger('service-b');

    instance.error('db failed', new Error('pool exhausted'));

    await vi.waitFor(() => {
      expect(appendFileMock).toHaveBeenCalled();
    });

    expect((Logger as any).dbLoggingDisabledUntil).toBeGreaterThan(Date.now());
  });

  it('serializes DB writes and bounds pending log persistence', async () => {
    let releaseFirstWrite!: () => void;
    const firstWrite = new Promise<void>((resolve) => {
      releaseFirstWrite = resolve;
    });
    let activeWrites = 0;
    let maximumActiveWrites = 0;
    createSystemLogMock.mockImplementation(async () => {
      activeWrites++;
      maximumActiveWrites = Math.max(maximumActiveWrites, activeWrites);
      if (createSystemLogMock.mock.calls.length === 1) {
        await firstWrite;
      }
      activeWrites--;
    });
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const { Logger, registerDbLogSink } = await import('../utils/logger');
    registerDbLogSink(async () => {
      await createSystemLogMock();
    });
    const instance = new Logger('service-queue');

    for (let i = 0; i < 502; i++) {
      instance.info(`queued-${i}`);
    }

    expect(createSystemLogMock).toHaveBeenCalledOnce();
    expect(Logger.getDbLogQueueStats()).toEqual({
      pending: 500,
      active: 1,
      dropped: 1,
      rateLimited: 0,
      persisted: 0,
      failed: 0,
    });
    expect(consoleWarn).toHaveBeenCalledWith(
      expect.stringContaining('1 records have skipped DB persistence')
    );

    releaseFirstWrite();
    await Logger.flushDatabaseLogs();
    expect(Logger.getDbLogQueueStats()).toEqual({
      pending: 0,
      active: 0,
      dropped: 1,
      rateLimited: 481,
      persisted: 20,
      failed: 0,
    });

    expect(maximumActiveWrites).toBe(1);
    expect(createSystemLogMock).toHaveBeenCalledTimes(20);
  });

  it('rate limits routine info logs without throttling warnings or errors', async () => {
    const { Logger } = await import('../utils/logger');
    const instance = new Logger('service-priority');

    for (let i = 0; i < 21; i++) {
      instance.info(`routine-${i}`);
    }
    instance.warn('important warning');
    instance.error('important error');

    await Logger.flushDatabaseLogs();

    expect(createSystemLogMock).toHaveBeenCalledTimes(22);
    expect(Logger.getDbLogQueueStats()).toMatchObject({
      rateLimited: 1,
      persisted: 22,
      failed: 0,
    });
  });

  it('preserves structured connection error fields in log metadata', async () => {
    const { Logger } = await import('../utils/logger');
    const instance = new Logger('service-structured-error');
    const error = Object.assign(new Error('connect failed'), {
      code: 'ECONNREFUSED',
      syscall: 'connect',
      address: '127.0.0.1',
      port: 5432,
    });

    instance.error('Database connection failed', error);

    const payload = winstonLogMock.mock.calls[0]?.[2];
    expect(payload.error).toMatchObject({
      message: 'connect failed',
      code: 'ECONNREFUSED',
      syscall: 'connect',
      address: '127.0.0.1',
      port: 5432,
    });
  });

  it('surfaces non-critical database sink failures with their error context', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    createSystemLogMock.mockRejectedValue(new Error('permission denied'));

    const { Logger } = await import('../utils/logger');
    new Logger('service-db-sink').info('persist this message');

    await vi.waitFor(() => {
      expect(consoleError).toHaveBeenCalledWith(
        '[DBLog] Failed to persist log record',
        expect.objectContaining({
          level: 'info',
          service: 'service-db-sink',
          error: expect.objectContaining({ message: 'permission denied' }),
        })
      );
    });
  });

  it('preserves rate-limited info logs while continuing to persist warnings', async () => {
    const { Logger } = await import('../utils/logger');
    (Logger as any).dbLogCount = 20;
    (Logger as any).dbLogWindowStart = Date.now();
    (Logger as any).dbLoggingDisabledUntil = 0;

    const instance = new Logger('service-c');
    instance.info('burst');
    await vi.waitFor(() => expect(appendFileMock).toHaveBeenCalledOnce());
    instance.warn('during pause');
    await Logger.flushDatabaseLogs();

    expect(createSystemLogMock).toHaveBeenCalledOnce();
    expect((Logger as any).dbLoggingDisabledUntil).toBe(0);
    expect(appendFileMock.mock.calls[0]?.[1]).toContain('"message":"burst"');
  });

  it('redacts sensitive payload fields before they reach the logger sink', async () => {
    const { logger } = await import('../utils/logger');

    logger.info('login attempt', {
      body: {
        email: 'player@example.com',
        password: 'super-secret',
        nested: {
          accessToken: 'abc123',
          safe: 'ok',
        },
      },
    });

    await Promise.resolve();

    expect(winstonLogMock).toHaveBeenCalled();
    const payload = winstonLogMock.mock.calls[0]?.[2];
    expect(payload.body.password).toBe('[REDACTED_FOR_SECURITY]');
    expect(payload.body.nested.accessToken).toBe('[REDACTED_FOR_SECURITY]');
    expect(payload.body.email).toBe('player@example.com');
    expect(payload.body.nested.safe).toBe('ok');
  });

  it('writes HTTP access logs without persisting every request to the database', async () => {
    const { requestLogger } = await import('../utils/logger');
    let finishHandler: (() => void) | undefined;
    const req = {
      headers: { 'x-request-id': 'req-test' },
      method: 'GET',
      path: '/api/example',
      url: '/api/example?token=must-not-be-logged',
      ip: '127.0.0.1',
      get: vi.fn(),
    } as any;
    const res = {
      statusCode: 404,
      setHeader: vi.fn(),
      once: vi.fn((event: string, handler: () => void) => {
        if (event === 'finish') finishHandler = handler;
      }),
    } as any;
    const next = vi.fn();

    requestLogger(req, res, next);
    finishHandler?.();
    await Promise.resolve();

    expect(next).toHaveBeenCalledOnce();
    expect(winstonLogMock).toHaveBeenCalledWith(
      'warn',
      'HTTP request completed',
      expect.objectContaining({
        requestId: 'req-test',
        method: 'GET',
        path: '/api/example',
        statusCode: 404,
        durationMs: expect.any(Number),
      })
    );
    expect(winstonLogMock.mock.calls[0]?.[2]).not.toHaveProperty('url');
    expect(createSystemLogMock).not.toHaveBeenCalled();
  });
});
