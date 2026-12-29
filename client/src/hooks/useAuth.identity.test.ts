import { CancelledError, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleAuthChannelEvent } from '../contexts/auth-context';
import {
  AUTH_QUERY_KEY,
  applySignedOut,
  getIdentityTransitionState,
  verifyAuthSession,
  type AuthSessionUser,
} from './useAuth';

vi.mock('@/utils/authChannel', () => ({
  default: {
    postAuthMessage: vi.fn(),
    onAuthMessage: vi.fn(() => () => {}),
  },
}));

function makeUser(id: string): AuthSessionUser {
  return {
    id,
    email: `${id}@example.test`,
    phone: null,
    username: id,
    firstName: id,
    lastName: 'Test',
  };
}

function makeResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Infinity,
      },
    },
  });
}

async function verifyUser(queryClient: QueryClient, userId: string): Promise<void> {
  vi.mocked(fetch).mockResolvedValueOnce(
    makeResponse(200, { success: true, data: { user: makeUser(userId) } }),
  );
  await verifyAuthSession(queryClient);
}

describe('auth identity transition lifecycle', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('publishes the authenticated identity only after initial verification settles', async () => {
    const queryClient = createQueryClient();
    const response = deferred<Response>();
    vi.mocked(fetch).mockReturnValueOnce(response.promise);

    const verification = verifyAuthSession(queryClient);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 0,
      isTransitionSettled: false,
    });

    response.resolve(makeResponse(200, { success: true, data: { user: makeUser('user-a') } }));
    await verification;

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-a',
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toMatchObject({
      success: true,
      data: { user: { id: 'user-a' } },
    });
    queryClient.clear();
  });

  it('settles an initial signed-out session with a null identity', async () => {
    const queryClient = createQueryClient();
    vi.mocked(fetch).mockResolvedValueOnce(makeResponse(401, { success: false }));

    await expect(verifyAuthSession(queryClient)).resolves.toEqual({ success: false });

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    queryClient.clear();
  });

  it('increments generation and clears old private state on a same-tab A-to-B verification', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    queryClient.setQueryData(['/api/private/profile'], { owner: 'user-a' });

    vi.mocked(fetch).mockResolvedValueOnce(
      makeResponse(200, { success: true, data: { user: makeUser('user-b') } }),
    );
    await verifyAuthSession(queryClient);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-b',
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toMatchObject({
      data: { user: { id: 'user-b' } },
    });
    queryClient.clear();
  });

  it('cancels pending private queries before publishing the next identity', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const lateResult = deferred<string>();
    const privateQueryKey = ['/api/private/pending'];
    const pendingQuery = queryClient.fetchQuery({
      queryKey: privateQueryKey,
      queryFn: () => lateResult.promise,
    }).catch((error: unknown) => error);

    await vi.waitFor(() =>
      expect(queryClient.getQueryState(privateQueryKey)?.fetchStatus).toBe('fetching'),
    );

    vi.mocked(fetch).mockResolvedValueOnce(
      makeResponse(200, { success: true, data: { user: makeUser('user-b') } }),
    );
    await verifyAuthSession(queryClient);

    expect(await pendingQuery).toBeInstanceOf(CancelledError);
    expect(queryClient.getQueryState(privateQueryKey)).toBeUndefined();
    lateResult.resolve('late user-a result');
    await Promise.resolve();
    expect(queryClient.getQueryData(privateQueryKey)).toBeUndefined();
    queryClient.clear();
  });

  it('increments generation and clears private state when the current user signs out', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    queryClient.setQueryData(['/api/private/profile'], { owner: 'user-a' });
    vi.mocked(fetch).mockResolvedValueOnce(makeResponse(401, { success: false }));

    await verifyAuthSession(queryClient);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toEqual({ success: false });
    queryClient.clear();
  });

  it('increments generation for a signed-out-to-signed-in transition', async () => {
    const queryClient = createQueryClient();
    vi.mocked(fetch).mockResolvedValueOnce(makeResponse(401, { success: false }));
    await verifyAuthSession(queryClient);

    await verifyUser(queryClient, 'user-a');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-a',
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    queryClient.clear();
  });

  it('does not increment generation or clear private state when the same user is revalidated', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const privateData = { owner: 'user-a' };
    queryClient.setQueryData(['/api/private/profile'], privateData);

    await verifyUser(queryClient, 'user-a');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-a',
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);
    queryClient.clear();
  });

  it('clears private query state on a same-tab sign-out while preserving auth lifecycle state', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    queryClient.setQueryData(['/api/private/profile'], { owner: 'user-a' });

    await applySignedOut(queryClient);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toEqual({ success: false });
    queryClient.clear();
  });

  it('applies a delivered cross-tab logout through the same signed-out transition', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    queryClient.setQueryData(['/api/private/profile'], { owner: 'user-a' });

    await handleAuthChannelEvent(queryClient, { type: 'logout' });

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toEqual({ success: false });
    queryClient.clear();
  });

  it('revalidates cross-tab login and gates private views until the new identity is published', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const privateData = { owner: 'user-a' };
    queryClient.setQueryData(['/api/private/profile'], privateData);

    const observer = new QueryObserver(queryClient, {
      queryKey: AUTH_QUERY_KEY,
      queryFn: () => verifyAuthSession(queryClient),
      retry: false,
      staleTime: Infinity,
    });
    const unsubscribe = observer.subscribe(() => {});
    const response = deferred<Response>();
    vi.mocked(fetch).mockReturnValueOnce(response.promise);

    const crossTabTransition = handleAuthChannelEvent(queryClient, {
      type: 'login',
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 0,
      isTransitionSettled: false,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);

    response.resolve(makeResponse(200, { success: true, data: { user: makeUser('user-b') } }));
    await crossTabTransition;

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-b',
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toMatchObject({
      data: { user: { id: 'user-b' } },
    });

    unsubscribe();
    queryClient.clear();
  });

  it('does not clear private state or increment generation for a same-user session refresh', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const privateData = { owner: 'user-a' };
    queryClient.setQueryData(['/api/private/profile'], privateData);

    vi.mocked(fetch).mockResolvedValueOnce(
      makeResponse(200, { success: true, data: { user: makeUser('user-a') } }),
    );
    await verifyAuthSession(queryClient);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-a',
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);
    queryClient.clear();
  });

  it('does not authorize the previous identity after verification fails and switches identity on recovery', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const privateData = { owner: 'user-a' };
    queryClient.setQueryData(['/api/private/profile'], privateData);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Network unavailable'));

    await expect(verifyAuthSession(queryClient)).rejects.toThrow('Network unavailable');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toMatchObject({
      data: { user: { id: 'user-a' } },
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);

    await verifyUser(queryClient, 'user-b');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-b',
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBeUndefined();
    queryClient.clear();
  });

  it('keeps a same-user refresh failure gated until successful verification recovers it', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const privateData = { owner: 'user-a' };
    queryClient.setQueryData(['/api/private/profile'], privateData);
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Temporary network failure'));

    await expect(verifyAuthSession(queryClient)).rejects.toThrow('Temporary network failure');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);

    await verifyUser(queryClient, 'user-a');

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-a',
      identityGeneration: 0,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(['/api/private/profile'])).toBe(privateData);
    queryClient.clear();
  });

  it('ignores a late auth verification after a newer identity result has committed', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const staleResponse = deferred<Response>();
    const currentResponse = deferred<Response>();
    vi.mocked(fetch)
      .mockReturnValueOnce(staleResponse.promise)
      .mockReturnValueOnce(currentResponse.promise);

    const staleVerification = verifyAuthSession(queryClient);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    const currentVerification = verifyAuthSession(queryClient);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));

    currentResponse.resolve(makeResponse(200, { success: true, data: { user: makeUser('user-b') } }));
    await currentVerification;
    staleResponse.resolve(makeResponse(200, { success: true, data: { user: makeUser('user-a') } }));
    await expect(staleVerification).rejects.toBeInstanceOf(CancelledError);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: 'user-b',
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toMatchObject({
      data: { user: { id: 'user-b' } },
    });
    queryClient.clear();
  });

  it('does not publish a late verification after a newer signed-out transition', async () => {
    const queryClient = createQueryClient();
    await verifyUser(queryClient, 'user-a');
    const staleResponse = deferred<Response>();
    vi.mocked(fetch).mockReturnValueOnce(staleResponse.promise);

    const staleVerification = verifyAuthSession(queryClient);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await applySignedOut(queryClient);

    staleResponse.resolve(makeResponse(200, { success: true, data: { user: makeUser('user-a') } }));
    await expect(staleVerification).rejects.toBeInstanceOf(CancelledError);

    expect(getIdentityTransitionState(queryClient)).toEqual({
      userId: null,
      identityGeneration: 1,
      isTransitionSettled: true,
    });
    expect(queryClient.getQueryData(AUTH_QUERY_KEY)).toEqual({ success: false });
    queryClient.clear();
  });
});
