import { beforeEach, describe, expect, it, vi } from 'vitest';

const { logEvent } = vi.hoisted(() => ({ logEvent: vi.fn() }));

vi.mock('../services/operational/audit/logger', () => ({
  getAuditLogger: () => ({ logEvent }),
}));

import { auditLoggerRecordResponse } from './operational-audit';
import { AuditActionType } from '../services/operational/types';

describe('operational audit response logging', () => {
  beforeEach(() => {
    logEvent.mockReset().mockResolvedValue({});
  });

  it.each(['/api/auth/refresh-token', '/api/auth/logout'])(
    'classifies %s as authentication after the response completes',
    (path) => {
      let finish: (() => void) | undefined;
      const req = {
        method: 'POST',
        path,
        query: {},
        ip: '127.0.0.1',
        auditStartTime: Date.now(),
        auditResponseBody: { success: false },
      } as any;
      const res = {
        statusCode: 200,
        once: vi.fn((event: string, callback: () => void) => {
          if (event === 'finish') finish = callback;
        }),
      } as any;
      const next = vi.fn();

      auditLoggerRecordResponse(req, res, next);

      expect(next).toHaveBeenCalledOnce();
      expect(logEvent).not.toHaveBeenCalled();

      res.statusCode = 401;
      finish?.();

      expect(logEvent).toHaveBeenCalledOnce();
      expect(logEvent).toHaveBeenCalledWith(
        AuditActionType.AUTHENTICATION,
        'guest',
        undefined,
        path,
        undefined,
        { error: 'Unknown error', statusCode: 401 },
        expect.stringContaining('FAILED'),
        expect.objectContaining({ statusCode: 401, remoteAddr: '127.0.0.1' }),
      );
    },
  );
});
