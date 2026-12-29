// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from './auth-context';
import { YukiProvider } from './YukiProvider';
import { useYukiStore } from '../stores/useYukiStore';
import { connectToYukiWebSocket } from '../api/yukiApi';

const mockSockets: Array<{
  readyState: number;
  send: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  onopen: (() => void) | null;
  onmessage: ((event: { data: string }) => void) | null;
  onerror: ((err: unknown) => void) | null;
  onclose: (() => void) | null;
}> = [];

vi.mock('../api/yukiApi', () => ({
  connectToYukiWebSocket: vi.fn(() => {
    const socket = {
      readyState: 1,
      send: vi.fn(),
      close: vi.fn(),
      onopen: null as (() => void) | null,
      onmessage: null as ((event: { data: string }) => void) | null,
      onerror: null as ((err: unknown) => void) | null,
      onclose: null as (() => void) | null,
    };
    mockSockets.push(socket);
    return socket;
  }),
  subscribeToPortfolio: vi.fn(),
  subscribeToAlerts: vi.fn(),
}));

vi.mock('../hooks/useDashboardPersona', () => ({
  useDashboardPersona: () => ({ persona: 'yuki', personaData: null, loading: false }),
}));

vi.mock('../hooks/useSharedSocket', () => ({
  getSharedSocket: vi.fn(() => null),
}));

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

function renderYukiTree(userId: string | null, identityGeneration: number, isTransitionSettled: boolean) {
  return React.createElement(
    AuthContext.Provider,
    { value: makeAuthValue(userId, identityGeneration, isTransitionSettled) },
    React.createElement(YukiProvider, null, React.createElement('div', null, 'yuki')),
  );
}

describe('YukiProvider identity isolation', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mockSockets.length = 0;
    vi.clearAllMocks();
    useYukiStore.getState().resetUserState();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    useYukiStore.getState().resetUserState();
  });

  it('closes old WebSocket, resets store, and ignores late User A messages after switching to User B', async () => {
    await act(async () => {
      root.render(renderYukiTree('user-a', 1, true));
    });

    expect(connectToYukiWebSocket).toHaveBeenCalledTimes(1);
    const socketA = mockSockets[0];

    act(() => {
      socketA.onopen?.();
      socketA.onmessage?.({
        data: JSON.stringify({
          type: 'positions_snapshot',
          payload: [{ id: 'pos-a1', symbol: 'ETH', size: 10 }],
        }),
      });
    });

    expect(useYukiStore.getState().positions).toHaveLength(1);
    expect(useYukiStore.getState().positions[0].id).toBe('pos-a1');

    // Transition to User B
    await act(async () => {
      root.render(renderYukiTree(null, 1, false));
    });

    expect(socketA.close).toHaveBeenCalledTimes(1);
    expect(useYukiStore.getState().positions).toHaveLength(0);
    expect(useYukiStore.getState().wsConnected).toBe(false);

    await act(async () => {
      root.render(renderYukiTree('user-b', 2, true));
    });

    expect(connectToYukiWebSocket).toHaveBeenCalledTimes(2);
    const socketB = mockSockets[1];

    // Late message from User A's socket must be ignored
    act(() => {
      socketA.onmessage?.({
        data: JSON.stringify({
          type: 'positions_snapshot',
          payload: [{ id: 'pos-a-stale', symbol: 'BTC', size: 99 }],
        }),
      });
    });

    expect(useYukiStore.getState().positions).toHaveLength(0);

    // User B's socket updates User B's store
    act(() => {
      socketB.onopen?.();
      socketB.onmessage?.({
        data: JSON.stringify({
          type: 'positions_snapshot',
          payload: [{ id: 'pos-b1', symbol: 'SOL', size: 5 }],
        }),
      });
    });

    expect(useYukiStore.getState().positions).toEqual([{ id: 'pos-b1', symbol: 'SOL', size: 5 }]);
  });
});
