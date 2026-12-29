import { CancelledError, QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getQueryFn } from '../queryClient';

describe('default query function cancellation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('aborts the underlying fetch and does not cache a cancelled result', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity } },
    });
    const queryKey = ['/api/private/data'];
    const request = queryClient.fetchQuery({
      queryKey,
      queryFn: getQueryFn({ on401: 'throw' }),
    }).catch((error: unknown) => error);

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const requestSignal = fetchMock.mock.calls[0][1]?.signal;

    await queryClient.cancelQueries({ queryKey });

    expect(requestSignal?.aborted).toBe(true);
    expect(await request).toBeInstanceOf(CancelledError);
    expect(queryClient.getQueryData(queryKey)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(queryKey[0], {
      credentials: 'include',
      signal: requestSignal,
    });
    queryClient.clear();
  });
});
