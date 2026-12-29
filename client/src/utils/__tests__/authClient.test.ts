import { authClient } from '../authClient';
import authChannel from '../authChannel';
import { fetchAPI } from '../../config/apiConfig';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../authChannel', () => ({
  default: {
    postAuthMessage: vi.fn(),
    onAuthMessage: vi.fn(() => () => {}),
  },
}));

function makeResponse(status: number, body: any) {
  const response = {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as any;
  response.clone = () => makeResponse(status, body);
  return response as Response;
}

const refreshableUnauthorized = {
  success: false,
  error: { message: 'Expired access token', code: 'SESSION_REFRESH_AVAILABLE' },
};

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

  it('does not refresh a guest 401 just because a stale CSRF cookie exists', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => makeResponse(401, { success: false }));

    await expect(authClient.get('/api/v1/daos')).rejects.toThrow();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(authChannel.postAuthMessage).not.toHaveBeenCalled();
  });

  it('sends cookies for requests made through the shared API helper', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(200, { data: { daos: [] } }));

    await expect(fetchAPI('/api/v1/daos')).resolves.toEqual({ data: { daos: [] } });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': 'test-csrf-token',
      },
    });
  });

  it('retries request after successful refresh', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, refreshableUnauthorized)) // initial 401
      .mockImplementationOnce(async () => makeResponse(200, { success: true })) // refresh ok
      .mockImplementationOnce(async () => makeResponse(200, { success: true, data: { hello: 'world' } })); // retried request

    const data = await authClient.get('/test/retry');
    expect(data).toEqual({ hello: 'world' });
  });

  it('limits retries and broadcasts logout when refresh fails', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, refreshableUnauthorized)) // initial 401
      .mockImplementationOnce(async () => makeResponse(401, { success: false })) // refresh fails
      .mockImplementation(async () => makeResponse(401, { success: false }));

    await expect(authClient.get('/test/fail')).rejects.toThrow();
    await expect(authClient.get('/test/fail-again')).rejects.toThrow();
    expect(authChannel.postAuthMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'logout' }));
    expect(fetchMock).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(1000);
    await expect(authClient.get('/test/retry-after-backoff')).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('does not log out when refresh fails with a transient server error', async () => {
    vi.stubGlobal('document', { cookie: 'csrf_token=transient-test-token' });
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementationOnce(async () => makeResponse(401, refreshableUnauthorized))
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

  it('does not start a request when the caller signal is already aborted', async () => {
    const fetchMock = vi.spyOn(global, 'fetch');
    const controller = new AbortController();
    controller.abort();

    await expect(authClient.get('/api/cancelled', { signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('propagates external cancellation to the in-flight fetch without treating it as auth failure', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
    );
    const controller = new AbortController();
    const request = authClient.get('/api/cancelled', { signal: controller.signal });

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const requestSignal = fetchMock.mock.calls[0][1]?.signal;
    expect(requestSignal).not.toBe(controller.signal);

    controller.abort();

    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(requestSignal?.aborted).toBe(true);
    expect(authChannel.postAuthMessage).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('composes the caller signal and internal timeout, and clears the timeout after the response', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue(
      makeResponse(200, { success: true, data: { ok: true } }),
    );
    const controller = new AbortController();

    await expect(authClient.get('/api/fast', {
      signal: controller.signal,
      timeoutMs: 1000,
    })).resolves.toEqual({ ok: true });

    const requestSignal = fetchMock.mock.calls[0][1]?.signal;
    expect(requestSignal).not.toBe(controller.signal);
    expect(requestSignal?.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts the composed fetch signal when the internal timeout expires', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation((_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
    );
    const controller = new AbortController();
    const request = authClient.get('/api/slow', {
      signal: controller.signal,
      timeoutMs: 1000,
    });
    const requestAssertion = expect(request).rejects.toThrow('Request timed out');

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const requestSignal = fetchMock.mock.calls[0][1]?.signal;
    await vi.advanceTimersByTimeAsync(1000);

    await requestAssertion;
    expect(requestSignal?.aborted).toBe(true);
    expect(controller.signal.aborted).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
