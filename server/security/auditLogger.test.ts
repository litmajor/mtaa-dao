import { describe, expect, it, vi } from 'vitest';

vi.mock('../storage', () => ({
  storage: { createAuditLog: vi.fn() },
}));

import { storage } from '../storage';
import { AuditLogger, auditMiddleware, getSeverityFromRequest } from './auditLogger';

describe('audit request severity', () => {
  const request = { method: 'POST' } as any;

  it('does not classify server failures as critical security events', () => {
    expect(getSeverityFromRequest(request, 500, '/api/auth/register')).toBe('medium');
  });

  it('redacts IP and email fields from audit console output', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await AuditLogger.getInstance().log({
      timestamp: new Date('2026-12-08T00:00:00.000Z'),
      userId: 'user-123',
      userEmail: 'private@example.com',
      action: 'register',
      resource: 'authentication',
      method: 'POST',
      endpoint: '/api/auth/register',
      ipAddress: '127.0.0.1',
      userAgent: 'Private Browser Agent',
      status: 200,
      severity: 'low',
      category: 'auth',
    });

    const output = logSpy.mock.calls.flat().join(' ');
    expect(output).not.toContain('127.0.0.1');
    expect(output).not.toContain('private@example.com');
    expect(output).not.toContain('Private Browser Agent');
    expect(output).toContain('[REDACTED_FOR_SECURITY]');
    logSpy.mockRestore();
  });

  it('starts persistence immediately and captures the response event timestamp', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const createAuditLog = vi.mocked(storage.createAuditLog);
    createAuditLog.mockClear();
    let finishWrite: (() => void) | undefined;
    createAuditLog.mockImplementation(() => new Promise((resolve) => {
      finishWrite = () => resolve({} as Awaited<ReturnType<typeof storage.createAuditLog>>);
    }));

    const send = vi.fn(function(body: unknown) {
      return body;
    });
    const req = {
      method: 'POST',
      route: { path: '/api/auth/login' },
      baseUrl: '',
      originalUrl: '/api/auth/login',
      path: '/api/auth/login',
      params: {},
      ip: '127.0.0.1',
      connection: { remoteAddress: '127.0.0.1' },
      get: () => 'test-agent',
      user: undefined,
    } as any;
    const res = { send, statusCode: 200 } as any;
    const next = vi.fn();
    const before = Date.now();

    auditMiddleware(req, res, next);
    res.send({ ok: true });

    expect(createAuditLog).toHaveBeenCalledOnce();
    expect(logSpy).toHaveBeenCalledOnce();
    expect(createAuditLog.mock.calls[0][0].timestamp?.getTime()).toBeGreaterThanOrEqual(before);
    expect(send).toHaveBeenCalledOnce();

    finishWrite?.();
    await Promise.resolve();
    logSpy.mockRestore();
    createAuditLog.mockReset();
  });

  it.each([
    ['GET', '/api/docs/stats/slowest', 200, undefined, false],
    ['GET', '/api/personas', 401, undefined, false],
    ['GET', '/api/auth/user', 401, undefined, false],
    ['GET', '/api/v1/daos', 401, undefined, false],
    ['GET', '/api/notifications', 401, undefined, false],
    ['GET', '/api/auth/user', 200, { id: 'user-1' }, true],
    ['POST', '/api/auth/login', 401, undefined, true],
  ])('audits %s %s with status %i: %s', async (method, endpoint, statusCode, user, shouldAudit) => {
    const createAuditLog = vi.mocked(storage.createAuditLog);
    createAuditLog.mockClear().mockResolvedValue({} as Awaited<ReturnType<typeof storage.createAuditLog>>);
    const req = {
      method,
      route: { path: endpoint },
      baseUrl: '',
      originalUrl: endpoint,
      path: endpoint,
      params: {},
      ip: '127.0.0.1',
      connection: { remoteAddress: '127.0.0.1' },
      get: () => 'test-agent',
      user,
    } as any;
    const res = {
      send: vi.fn((body: unknown) => body),
      statusCode,
    } as any;

    auditMiddleware(req, res, vi.fn());
    res.send({ ok: true });
    await Promise.resolve();

    expect(createAuditLog).toHaveBeenCalledTimes(shouldAudit ? 1 : 0);
    createAuditLog.mockReset();
  });

  it('keeps client errors at high severity', () => {
    expect(getSeverityFromRequest(request, 400, '/api/auth/register')).toBe('high');
  });

  it('does not flag an unauthenticated feature read as a high-severity security event', () => {
    expect(getSeverityFromRequest({ method: 'GET' } as any, 401, '/api/features')).toBe('low');
  });

  it('keeps rejected guest writes visible without classifying them as high severity', () => {
    expect(getSeverityFromRequest({ method: 'POST' } as any, 401, '/api/personas/subprofile/switch')).toBe('low');
  });

  it('records rejected guest writes as low-severity authentication events', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const createAuditLog = vi.mocked(storage.createAuditLog);
    createAuditLog.mockClear().mockResolvedValue({} as Awaited<ReturnType<typeof storage.createAuditLog>>);
    const req = {
      method: 'POST',
      route: { path: '/api/personas/subprofile/switch' },
      baseUrl: '',
      originalUrl: '/api/personas/subprofile/switch',
      path: '/api/personas/subprofile/switch',
      params: {},
      ip: '127.0.0.1',
      connection: { remoteAddress: '127.0.0.1' },
      get: () => 'test-agent',
      user: undefined,
    } as any;
    const res = {
      send: vi.fn((body: unknown) => body),
      statusCode: 401,
    } as any;

    auditMiddleware(req, res, vi.fn());
    res.send({ ok: false });

    expect(createAuditLog.mock.calls[0][0]).toMatchObject({
      action: 'failed_authentication',
      category: 'auth',
      severity: 'low',
    });
    createAuditLog.mockReset();
    vi.restoreAllMocks();
  });
});