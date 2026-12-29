// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import DaoContext from '@/contexts/dao-context';
import { getOkediDashboard } from '@/api/dashboardApi';
import OkediDashboard from './OkediDashboard';
import { AmaraDashboard } from './AmaraDashboard';
import ActivityPage from '@/pages/activity';
import { useSharedSocket } from '@/hooks/useSharedSocket';
import { authClient } from '@/utils/authClient';

const mockSharedSocket = {
  connected: true,
  active: true,
  on: vi.fn(),
  off: vi.fn(),
  connect: vi.fn(),
  disconnect: vi.fn(),
};

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => mockSharedSocket),
}));

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    fetch: vi.fn(),
  },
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

function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Phase 3 consumer query keys and signal propagation', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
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
    globalThis.fetch = originalFetch;
  });

  it('getOkediDashboard forwards daoId and AbortSignal to fetch', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ totalBalance: 0, myDAOs: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as any;

    await getOkediDashboard({ daoId: 'dao-123', signal: controller.signal });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/dashboard/okedi?daoId=dao-123',
      expect.objectContaining({
        method: 'GET',
        credentials: 'include',
        signal: controller.signal,
      }),
    );
  });

  it('AmaraDashboard gates queries on settled identity, uses identity-scoped keys, and forwards AbortSignal', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(authClient.get).mockResolvedValue({ data: {} });

    // Unsettled identity must not fire any Amara queries
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue(null, 0, false) },
              React.createElement(AmaraDashboard, { data: {} }),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();
    expect(authClient.get).not.toHaveBeenCalled();

    // Settled User A fires identity-scoped queries with AbortSignal
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-a', 1, true) },
              React.createElement(AmaraDashboard, { data: {} }),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(authClient.get).toHaveBeenCalledWith(
      '/api/dashboard/portfolio',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const cacheKeys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey);
    expect(cacheKeys).toContainEqual(['identity', 'user-a', 'amara', 'portfolio']);
    expect(cacheKeys).toContainEqual(['identity', 'user-a', 'amara', 'exposures']);
    expect(cacheKeys).toContainEqual(['identity', 'user-a', 'amara', 'risks']);
    expect(cacheKeys).toContainEqual(['identity', 'user-a', 'amara', 'yields']);
    expect(cacheKeys).toContainEqual(['identity', 'user-a', 'amara', 'vaults-pools']);
  });

  it('ActivityPage gates unified feed on settled identity, uses identity-scoped key, and forwards AbortSignal', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    vi.mocked(authClient.get).mockResolvedValue([]);

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-b', 2, true) },
              React.createElement(ActivityPage),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(authClient.get).toHaveBeenCalledWith(
      '/api/v1/wallets/transactions',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const cacheKeys = queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.queryKey);
    expect(cacheKeys).toContainEqual(['identity', 'user-b', 'activity', 'unified-feed']);
  });

  it('OkediDashboard clears DAO A data immediately on switch to DAO B and keeps it hidden if DAO B fails', async () => {
    const daoAData = {
      totalBalance: 1234.56,
      trustScore: 80,
      governanceScore: 400,
      daoCount: 1,
      memberCount: 12,
      strategies: [],
      strategyStatuses: {},
      positions: [],
      exchanges: [],
      balances: [],
      myDAOs: [
        {
          id: 'dao-a',
          name: 'Alpha Chama',
          members: 12,
          role: 'member',
          onboarding: { complete: true },
        },
      ],
      activeProposals: [],
      recentProposals: [],
      recentTransactions: [],
      activeEscrows: [],
      governanceStats: { totalVotingPower: 10, votesParticipated: 1, proposalsCreated: 0, avgVotingRate: 50 },
      referralStats: { referralCode: 'REF', referrals: 0, commission: 0, tier: 'bronze' },
      daoChat: { messages: [], unreadCount: 0 },
      tipOfTheDay: 'Alpha Tip',
      selectedDaoId: 'dao-a',
      currentUser: { id: 'user-a', name: 'Alice' },
    };

    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes('daoId=dao-a')) {
        return Promise.resolve(
          new Response(JSON.stringify(daoAData), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      if (url.includes('daoId=dao-b')) {
        return Promise.resolve(new Response('Forbidden', { status: 403 }));
      }
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    globalThis.fetch = fetchMock as any;
    vi.mocked(authClient.fetch).mockResolvedValue(
      new Response(JSON.stringify({ contributions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const makeDaoValue = (selectedDaoId: string) => {
      const daos = [{ id: selectedDaoId, name: selectedDaoId, role: 'member' as const }];
      return {
        daos,
        selectedDaoId,
        selectedDao: daos[0],
        isLoading: false,
        error: null,
        membershipState: { status: 'ready' as const, daos },
        selectionState: { status: 'authorized' as const, daoId: selectedDaoId },
        refreshDaos: vi.fn(),
        selectDao: vi.fn(),
        clearSelectedDao: vi.fn(),
      };
    };

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthValue('user-a', 1, true) },
            React.createElement(
              DaoContext.Provider,
              { value: makeDaoValue('dao-a') },
              React.createElement(OkediDashboard),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Alpha Chama');

    // Switch to DAO B whose request fails with 403
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthValue('user-a', 1, true) },
            React.createElement(
              DaoContext.Provider,
              { value: makeDaoValue('dao-b') },
              React.createElement(OkediDashboard),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Failed to Load Dashboard');
    expect(container.textContent).not.toContain('Alpha Chama');
    expect(container.textContent).not.toContain('1,234.56');
  });

  it('useSharedSocket keeps socket connected when one of two consumers unmounts, and disconnects on identity change', async () => {
    function SocketConsumer({ label }: { label: string }) {
      const { isConnected } = useSharedSocket();
      return React.createElement('span', { 'data-testid': label }, String(isConnected));
    }

    await act(async () => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-a', 1, true) },
          React.createElement(
            React.Fragment,
            null,
            React.createElement(SocketConsumer, { label: 'c1' }),
            React.createElement(SocketConsumer, { label: 'c2' }),
          ),
        ),
      );
    });

    expect(mockSharedSocket.disconnect).not.toHaveBeenCalled();

    // Unmounting one consumer while user-a is still authenticated must NOT disconnect shared socket
    await act(async () => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-a', 1, true) },
          React.createElement(SocketConsumer, { label: 'c1' }),
        ),
      );
    });
    expect(mockSharedSocket.disconnect).not.toHaveBeenCalled();

    // Switching identity to user-b disconnects old socket session
    await act(async () => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-b', 2, true) },
          React.createElement(SocketConsumer, { label: 'c1' }),
        ),
      );
    });
    expect(mockSharedSocket.disconnect).toHaveBeenCalledTimes(1);
  });
});
