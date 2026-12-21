import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock config FIRST
vi.mock('../../shared/config.ts', () => ({
  env: {
    JWT_SECRET: 'test-jwt-secret-this-is-long-enough-for-32-chars-requirement',
    JWT_REFRESH_SECRET: 'test-jwt-refresh-secret-this-is-long-enough-for-32-chars',
    DATABASE_URL: 'postgresql://test:test@localhost:5432/test_db',
    NODE_ENV: 'test',
  },
}));

// Mock logger
vi.mock('../utils/logger', () => {
  class MockLogger {
    debug = vi.fn();
    warn = vi.fn();
    error = vi.fn();
    info = vi.fn();
  }
  const defaultLogger = new MockLogger();
  return { 
    Logger: MockLogger,
    logger: defaultLogger,
    requestLogger: vi.fn(),
  };
});

const connectMock = vi.fn(() => Promise.resolve());
const sendCommandMock = vi.fn();
const createClientMock = vi.fn(() => ({
  isOpen: false,
  isReady: true,
  connect: connectMock,
  sendCommand: sendCommandMock,
  on: vi.fn(),
  once: vi.fn(),
  removeListener: vi.fn(),
  removeAllListeners: vi.fn(),
  quit: vi.fn(),
  config: vi.fn(),
  ping: vi.fn(),
}));

vi.mock('redis', () => ({
  createClient: createClientMock,
}));

describe('redisConnectionManager', () => {
  beforeEach(() => {
    vi.resetModules();
    connectMock.mockClear();
    sendCommandMock.mockReset();
    createClientMock.mockClear();
  });

  it('starts the underlying Redis client connection as soon as it is created', async () => {
    const { getRedisInstance } = await import('../config/redisConnectionManager');

    const client = getRedisInstance();

    expect(createClientMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(client).toBeDefined();
  });

  it('sets and verifies noeviction when Redis reports an evicting policy', async () => {
    let resolveVerification: ((value: unknown) => void) | undefined;
    sendCommandMock
      .mockResolvedValueOnce(['maxmemory-policy', 'allkeys-lru'])
      .mockResolvedValueOnce('OK')
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveVerification = resolve;
      }));

    const { getRedisInstanceAsync } = await import('../config/redisConnectionManager');
    let ready = false;
    const clientPromise = getRedisInstanceAsync().then((client) => {
      ready = true;
      return client;
    });
    await vi.waitFor(() => expect(sendCommandMock).toHaveBeenCalledTimes(3));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(ready).toBe(false);

    if (!resolveVerification) throw new Error('Redis policy verification did not start');
    resolveVerification(['maxmemory-policy', 'noeviction']);
    await clientPromise;
    expect(ready).toBe(true);

    expect(sendCommandMock).toHaveBeenNthCalledWith(1, ['CONFIG', 'GET', 'maxmemory-policy']);
    expect(sendCommandMock).toHaveBeenNthCalledWith(2, ['CONFIG', 'SET', 'maxmemory-policy', 'noeviction']);
    expect(sendCommandMock).toHaveBeenNthCalledWith(3, ['CONFIG', 'GET', 'maxmemory-policy']);
  });
});
