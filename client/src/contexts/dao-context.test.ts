// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from './auth-context';
import { DaoProvider, getDaoStorageKey, useDaoContext } from './dao-context';
import { authClient } from '@/utils/authClient';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
  },
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeAuthValue(
  userId: string | null,
  identityGeneration: number,
  isTransitionSettled: boolean,
): AuthContextType {
  return {
    user: userId
      ? { id: userId, name: userId, email: `${userId}@example.test`, role: 'user' }
      : null,
    identityTransition: { userId, identityGeneration, isTransitionSettled },
    isAuthenticated: Boolean(userId && isTransitionSettled),
    isLoading: !isTransitionSettled,
    error: null,
    login: vi.fn(),
    logout: vi.fn(),
    switchRole: vi.fn(),
    clearError: vi.fn(),
    refreshSession: vi.fn(),
  };
}

let latestSelectDao: ((daoId: string) => void) | null = null;
let latestRefreshDaos: (() => Promise<void>) | null = null;

function DaoConsumer() {
  const {
    daos,
    selectedDaoId,
    isLoading,
    error,
    membershipState,
    selectionState,
    selectDao,
    refreshDaos,
  } = useDaoContext();
  latestSelectDao = selectDao;
  latestRefreshDaos = refreshDaos;

  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'loading' }, String(isLoading)),
    React.createElement('span', { 'data-testid': 'error' }, error ?? 'none'),
    React.createElement('span', { 'data-testid': 'selected' }, selectedDaoId ?? 'none'),
    React.createElement('span', { 'data-testid': 'membership-status' }, membershipState.status),
    React.createElement('span', { 'data-testid': 'selection-status' }, selectionState.status),
    React.createElement(
      'span',
      { 'data-testid': 'selection-dao' },
      'daoId' in selectionState ? selectionState.daoId : 'none',
    ),
    React.createElement('span', { 'data-testid': 'daos' }, daos.map((d) => d.id).join(',') || 'empty'),
  );
}

function renderDaoTree(
  userId: string | null,
  identityGeneration: number,
  isTransitionSettled: boolean,
  initialDaoId?: string | null,
) {
  return React.createElement(
    AuthContext.Provider,
    { value: makeAuthValue(userId, identityGeneration, isTransitionSettled) },
    React.createElement(
      DaoProvider,
      {
        userId: userId ?? undefined,
        initialDaoId,
        children: React.createElement(DaoConsumer),
      },
    ),
  );
}

describe('DaoProvider Phase 4 selection state machine', () => {
  let container: HTMLDivElement;
  let root: Root;

  const getText = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    latestSelectDao = null;
    latestRefreshDaos = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
  });

  it('starts in membership loading state while request is in flight', async () => {
    const pending = deferred<{ daos: any[] }>();
    vi.mocked(authClient.get).mockReturnValueOnce(pending.promise);

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });

    expect(getText('membership-status')).toBe('loading');
    expect(getText('loading')).toBe('true');
    expect(getText('selection-status')).toBe('none');
    expect(getText('selected')).toBe('none');
  });

  it('completes with ready memberships and no implicit selection when no stored selection exists (even with initialDaoId or isPrimary)', async () => {
    vi.mocked(authClient.get).mockResolvedValueOnce({
      daos: [
        { id: 'dao-1', name: 'Primary DAO', userRole: 'member', isPrimary: true },
        { id: 'dao-2', name: 'Second DAO', userRole: 'admin' },
      ],
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true, 'dao-1'));
    });
    await flushMicrotasks();

    expect(getText('membership-status')).toBe('ready');
    expect(getText('daos')).toBe('dao-1,dao-2');
    expect(getText('selection-status')).toBe('none');
    expect(getText('selected')).toBe('none');
  });

  it('validates explicit selection and rejects non-member selection', async () => {
    vi.mocked(authClient.get).mockResolvedValueOnce({
      daos: [
        { id: 'dao-1', name: 'DAO 1', userRole: 'member' },
        { id: 'dao-2', name: 'DAO 2', userRole: 'admin' },
      ],
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    await flushMicrotasks();

    act(() => {
      latestSelectDao?.('dao-2');
    });
    expect(getText('selection-status')).toBe('authorized');
    expect(getText('selected')).toBe('dao-2');
    expect(localStorage.getItem(getDaoStorageKey('user-a'))).toBe('dao-2');

    act(() => {
      latestSelectDao?.('dao-unauthorized');
    });
    expect(getText('selection-status')).toBe('invalid');
    expect(getText('selection-dao')).toBe('dao-unauthorized');
    expect(getText('selected')).toBe('none');
    expect(localStorage.getItem(getDaoStorageKey('user-a'))).toBeNull();
  });

  it('marks invalid stored selection as invalid without falling back to daos[0] and ignores legacy global key', async () => {
    localStorage.setItem('mtaa_dao_selected_dao_id', 'dao-legacy');
    localStorage.setItem(getDaoStorageKey('user-a'), 'dao-revoked');

    vi.mocked(authClient.get).mockResolvedValueOnce({
      daos: [{ id: 'dao-1', name: 'DAO 1', userRole: 'member' }],
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    await flushMicrotasks();

    expect(getText('membership-status')).toBe('ready');
    expect(getText('selection-status')).toBe('invalid');
    expect(getText('selection-dao')).toBe('dao-revoked');
    expect(getText('selected')).toBe('none');
    expect(localStorage.getItem(getDaoStorageKey('user-a'))).toBeNull();
    expect(localStorage.getItem('mtaa_dao_selected_dao_id')).toBe('dao-legacy');
  });

  it('surfaces membership request failure distinctly from empty memberships', async () => {
    vi.mocked(authClient.get).mockRejectedValueOnce(new Error('Network down'));

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    await flushMicrotasks();

    expect(getText('membership-status')).toBe('error');
    expect(getText('error')).toBe('Network down');
    expect(getText('daos')).toBe('empty');
    expect(getText('selected')).toBe('none');
  });

  it('preserves memberships and selection as stale during refresh and refresh failure', async () => {
    vi.mocked(authClient.get).mockResolvedValueOnce({
      daos: [{ id: 'dao-1', name: 'DAO 1', userRole: 'member', memberCount: 5 }],
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    await flushMicrotasks();

    act(() => {
      latestSelectDao?.('dao-1');
    });
    expect(getText('selection-status')).toBe('authorized');

    const pendingRefresh = deferred<{ daos: any[] }>();
    vi.mocked(authClient.get).mockReturnValueOnce(pendingRefresh.promise);

    await act(async () => {
      void latestRefreshDaos?.();
      await Promise.resolve();
    });

    expect(getText('membership-status')).toBe('stale');
    expect(getText('daos')).toBe('dao-1');
    expect(getText('selection-status')).toBe('authorized');
    expect(getText('selected')).toBe('dao-1');

    await act(async () => {
      pendingRefresh.reject(new Error('Refresh unavailable'));
      await Promise.resolve();
    });

    expect(getText('membership-status')).toBe('stale');
    expect(getText('error')).toBe('Refresh unavailable');
    expect(getText('daos')).toBe('dao-1');
    expect(getText('selected')).toBe('dao-1');
  });

  it('aborts in-flight membership request and ignores late User A completion after switching to User B', async () => {
    const userARequest = deferred<{ daos: any[] }>();
    let userASignal: AbortSignal | undefined;

    vi.mocked(authClient.get).mockImplementation((_url, options) => {
      if (!userASignal) {
        userASignal = options?.signal ?? undefined;
        return userARequest.promise;
      }
      return Promise.resolve({
        daos: [{ id: 'dao-b1', name: 'B1', userRole: 'member' }],
      });
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    expect(userASignal?.aborted).toBe(false);

    await act(async () => {
      root.render(renderDaoTree(null, 1, false));
    });
    expect(userASignal?.aborted).toBe(true);

    await act(async () => {
      root.render(renderDaoTree('user-b', 2, true));
    });
    await flushMicrotasks();
    expect(getText('daos')).toBe('dao-b1');
    expect(getText('selected')).toBe('none');

    await act(async () => {
      userARequest.resolve({
        daos: [{ id: 'dao-a1', name: 'A1', userRole: 'admin' }],
      });
      await Promise.resolve();
    });

    expect(getText('daos')).toBe('dao-b1');
    expect(getText('selected')).toBe('none');
  });

  it('holds candidate selection in loading state during membership validation and authorizes once confirmed', async () => {
    const pending = deferred<{ daos: any[] }>();
    vi.mocked(authClient.get).mockReturnValueOnce(pending.promise);

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });

    act(() => {
      latestSelectDao?.('dao-2');
    });
    expect(getText('selection-status')).toBe('loading');
    expect(getText('selection-dao')).toBe('dao-2');
    expect(getText('selected')).toBe('none');

    await act(async () => {
      pending.resolve({
        daos: [
          { id: 'dao-1', name: 'DAO 1', userRole: 'member' },
          { id: 'dao-2', name: 'DAO 2', userRole: 'admin' },
        ],
      });
      await Promise.resolve();
    });

    expect(getText('selection-status')).toBe('authorized');
    expect(getText('selected')).toBe('dao-2');
  });

  it('validates cross-tab storage events against current user key and membership list', async () => {
    vi.mocked(authClient.get).mockResolvedValueOnce({
      daos: [
        { id: 'dao-a1', name: 'A1', userRole: 'member' },
        { id: 'dao-a2', name: 'A2', userRole: 'admin' },
      ],
    });

    await act(async () => {
      root.render(renderDaoTree('user-a', 1, true));
    });
    await flushMicrotasks();
    expect(getText('selection-status')).toBe('none');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: getDaoStorageKey('user-b'),
          newValue: 'dao-b1',
        }),
      );
    });
    expect(getText('selection-status')).toBe('none');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: getDaoStorageKey('user-a'),
          newValue: 'dao-not-a-member',
        }),
      );
    });
    expect(getText('selection-status')).toBe('invalid');
    expect(getText('selected')).toBe('none');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: getDaoStorageKey('user-a'),
          newValue: 'dao-a2',
        }),
      );
    });
    expect(getText('selection-status')).toBe('authorized');
    expect(getText('selected')).toBe('dao-a2');
  });
});
