// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from './auth-context';
import {
  PersonaProvider,
  getSubprofileStorageKey,
  usePersona,
} from './persona-context';
import { authClient } from '@/utils/authClient';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    fetch: vi.fn(),
  },
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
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

function PersonaConsumer() {
  const { activeSubprofile, isLoading } = usePersona();
  return React.createElement(
    'div',
    null,
    React.createElement('span', { 'data-testid': 'loading' }, String(isLoading)),
    React.createElement('span', { 'data-testid': 'subprofile' }, activeSubprofile ?? 'none'),
  );
}

function renderPersonaTree(userId: string | null, identityGeneration: number, isTransitionSettled: boolean) {
  return React.createElement(
    AuthContext.Provider,
    { value: makeAuthValue(userId, identityGeneration, isTransitionSettled) },
    React.createElement(PersonaProvider, null, React.createElement(PersonaConsumer)),
  );
}

describe('PersonaProvider identity isolation', () => {
  let container: HTMLDivElement;
  let root: Root;

  const getText = (testId: string) =>
    container.querySelector(`[data-testid="${testId}"]`)?.textContent ?? null;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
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

  it('scopes subprofile storage by userId and ignores legacy global keys', async () => {
    localStorage.setItem('mtaa_dao_active_subprofile', 'amara');
    localStorage.setItem(getSubprofileStorageKey('user-a'), 'yuki');

    vi.mocked(authClient.get).mockResolvedValueOnce({
      activeSubprofile: 'okedi',
      details: null,
    });

    await act(async () => {
      root.render(renderPersonaTree('user-b', 1, true));
    });
    await flushMicrotasks();

    expect(getText('subprofile')).toBe('okedi');
    expect(localStorage.getItem(getSubprofileStorageKey('user-b'))).toBe('okedi');
    expect(localStorage.getItem(getSubprofileStorageKey('user-a'))).toBe('yuki');
    expect(localStorage.getItem('mtaa_dao_active_subprofile')).toBe('amara');
  });

  it('aborts in-flight refresh and rejects late User A subprofile completion after switching to User B', async () => {
    const userARequest = deferred<{ activeSubprofile: 'amara'; details: null }>();
    let userASignal: AbortSignal | undefined;

    vi.mocked(authClient.get).mockImplementation((_url, options) => {
      if (!userASignal) {
        userASignal = options?.signal ?? undefined;
        return userARequest.promise;
      }
      return Promise.resolve({ activeSubprofile: 'yuki', details: null });
    });

    await act(async () => {
      root.render(renderPersonaTree('user-a', 1, true));
    });
    expect(userASignal?.aborted).toBe(false);

    await act(async () => {
      root.render(renderPersonaTree(null, 1, false));
    });
    expect(userASignal?.aborted).toBe(true);
    expect(getText('subprofile')).toBe('none');

    await act(async () => {
      root.render(renderPersonaTree('user-b', 2, true));
    });
    await flushMicrotasks();
    expect(getText('subprofile')).toBe('yuki');

    await act(async () => {
      userARequest.resolve({ activeSubprofile: 'amara', details: null });
      await Promise.resolve();
    });

    expect(getText('subprofile')).toBe('yuki');
    expect(localStorage.getItem(getSubprofileStorageKey('user-b'))).toBe('yuki');
    expect(localStorage.getItem(getSubprofileStorageKey('user-a'))).toBeNull();
  });
});
