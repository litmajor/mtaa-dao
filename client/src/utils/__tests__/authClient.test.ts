import { authClient } from '../authClient';
import authChannel from '../authChannel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../authChannel', () => ({
  default: {
    postAuthMessage: vi.fn(),
    onAuthMessage: vi.fn(() => () => {}),
  },
}));

function makeResponse(status: number, body: any) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as any as Response;
}

describe('authClient refresh logic', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('document', { cookie: 'csrf_token=test-csrf-token' });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('does not refresh or log out when an anonymous request receives 401', async () => {
    vi.stubGlobal('document', { cookie: '' });
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => makeResponse(401, { success: false }));

    await expect(authClient.get('/api/auth/user')).rejects.toThrow();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/api/auth/user');
    expect(authChannel.postAuthMessage).not.toHaveBeenCalled();
  });

  it('retries request after successful refresh', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, { success: false })) // initial 401
      .mockImplementationOnce(async () => makeResponse(200, { success: true })) // refresh ok
      .mockImplementationOnce(async () => makeResponse(200, { success: true, data: { hello: 'world' } })); // retried request

    const data = await authClient.get('/test/retry');
    expect(data).toEqual({ hello: 'world' });
  });

  it('limits retries and broadcasts logout when refresh fails', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, { success: false })) // initial 401
      .mockImplementationOnce(async () => makeResponse(401, { success: false })) // refresh fails
      .mockImplementation(async () => makeResponse(401, { success: false }));

    await expect(authClient.get('/test/fail')).rejects.toThrow();
    await expect(authClient.get('/test/fail-again')).rejects.toThrow();
    expect(authChannel.postAuthMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'logout' }));
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(authClient.get('/test/retry-after-backoff')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(7);
  });

  it('does not log out when refresh fails with a transient server error', async () => {
    vi.stubGlobal('document', { cookie: 'csrf_token=transient-test-token' });
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, { success: false }))
      .mockImplementationOnce(async () => makeResponse(503, { success: false }));

    await expect(authClient.get('/test/transient-refresh')).rejects.toThrow();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(authChannel.postAuthMessage).not.toHaveBeenCalled();
  });

  it('returns direct response payloads when an endpoint does not wrap them in data', async () => {
    const payload = { success: true, features: { daos: true } };
    vi.spyOn(global, 'fetch').mockImplementationOnce(async () => makeResponse(200, payload));

    await expect(authClient.get('/api/features/flags')).resolves.toEqual(payload);
  });
});
