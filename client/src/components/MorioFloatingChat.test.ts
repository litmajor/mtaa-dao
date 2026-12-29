// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import MorioFloatingChat, { getMorioMessagesStorageKey } from './MorioFloatingChat';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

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

function renderMorio(userId: string | null, identityGeneration: number, isTransitionSettled: boolean) {
  return React.createElement(
    AuthContext.Provider,
    { value: makeAuthValue(userId, identityGeneration, isTransitionSettled) },
    React.createElement(MorioFloatingChat),
  );
}

describe('Stage 4.4a — MorioFloatingChat user isolation', () => {
  let container: HTMLDivElement;
  let root: Root;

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

  it('isolates persisted Morio chat history by userId, gates unsettled transitions/logout, and restores User A history on return', async () => {
    // Legacy global key must be ignored and left untouched
    localStorage.setItem(
      'morio_messages',
      JSON.stringify([{ id: 'legacy-1', role: 'user', content: 'Legacy global secret', timestamp: new Date().toISOString() }]),
    );
    localStorage.setItem(
      getMorioMessagesStorageKey('user-a'),
      JSON.stringify([{ id: 'a-1', role: 'user', content: 'User A private message', timestamp: new Date().toISOString() }]),
    );
    localStorage.setItem(
      getMorioMessagesStorageKey('user-b'),
      JSON.stringify([{ id: 'b-1', role: 'user', content: 'User B private message', timestamp: new Date().toISOString() }]),
    );

    // 1. User A sees User A history
    await act(async () => {
      root.render(renderMorio('user-a', 1, true));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Chat with Morio AI"]')?.click();
    });
    expect(container.textContent).toContain('User A private message');
    expect(container.textContent).not.toContain('User B private message');
    expect(container.textContent).not.toContain('Legacy global secret');

    // 2. Unsettled identity transition gates/clears rendered conversation
    await act(async () => {
      root.render(renderMorio(null, 1, false));
    });
    expect(container.textContent).toBe('');

    // 3. User B sees only User B history
    await act(async () => {
      root.render(renderMorio('user-b', 2, true));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Chat with Morio AI"]')?.click();
    });
    expect(container.textContent).toContain('User B private message');
    expect(container.textContent).not.toContain('User A private message');

    // 4. Logout does not expose previous user's history
    await act(async () => {
      root.render(renderMorio(null, 3, true));
    });
    expect(container.textContent).toBe('');

    // 5. Returning to User A restores only User A history
    await act(async () => {
      root.render(renderMorio('user-a', 4, true));
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Chat with Morio AI"]')?.click();
    });
    expect(container.textContent).toContain('User A private message');
    expect(container.textContent).not.toContain('User B private message');
    expect(localStorage.getItem('morio_messages')).toContain('Legacy global secret');
  });
});
