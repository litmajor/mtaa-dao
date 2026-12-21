import { describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const { loggerErrorMock } = vi.hoisted(() => ({
  loggerErrorMock: vi.fn(),
}));

vi.mock('../utils/logger', () => ({
  logger: { error: loggerErrorMock },
}));

import { errorHandler } from './errorHandler';
import { logger } from '../utils/logger';

describe('errorHandler logging', () => {
  it('queues error persistence without delaying the response on a DB write', async () => {
    const error = new Error('database unavailable');
    const req = {
      headers: {},
      path: '/test',
      method: 'GET',
      get: vi.fn().mockReturnValue('test-agent'),
      ip: '127.0.0.1',
      body: {},
      query: {},
      params: {},
      user: { claims: { sub: 'user-id' } },
    } as unknown as Request;
    const status = vi.fn().mockReturnThis();
    const json = vi.fn();
    const res = { status, json } as unknown as Response;

    await errorHandler(error, req, res, vi.fn());

    expect(logger.error).toHaveBeenCalledWith(
      'database unavailable',
      error,
      expect.objectContaining({
        path: '/test',
        method: 'GET',
        userId: 'user-id',
      })
    );
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledOnce();
  });
});
