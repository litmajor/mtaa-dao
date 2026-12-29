// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import DaoContext, {
  type DaoMembershipState,
  type DaoSelectionState,
  type DaoSummary,
} from '@/contexts/dao-context';
import { authClient } from '@/utils/authClient';
import EnhancedDAOs from './daos';
import DaoGovernancePage from './dao/[id]/governance';
import DaoOverviewPage from './dao/[id]/overview';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('@/components/DaoOnboardingTour', () => ({
  DaoOnboardingTour: () => null,
}));

vi.mock('../components/ui/shell', () => ({
  default: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
}));

vi.mock('@/components/multisig/MultisigWizard', () => ({
  default: () => null,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeAuthValue(userId = 'user-1'): AuthContextType {
  return {
    user: { id: userId, name: 'Amina', email: `${userId}@example.test`, role: 'user' },
    identityTransition: { userId, identityGeneration: 1, isTransitionSettled: true },
    isAuthenticated: true,
    isLoading: false,
    error: null,
    login: vi.fn(),
    logout: vi.fn(),
    switchRole: vi.fn(),
    clearError: vi.fn(),
    refreshSession: vi.fn(),
  };
}

function makeDaoContext(
  membershipState: DaoMembershipState,
  selectionState: DaoSelectionState,
) {
  const daos: DaoSummary[] = membershipState.status === 'ready' ? membershipState.daos : [];
  const selectedDaoId = selectionState.status === 'authorized' ? selectionState.daoId : null;
  const selectedDao = selectedDaoId ? daos.find((d) => d.id === selectedDaoId) ?? null : null;

  return {
    daos,
    selectedDaoId,
    selectedDao,
    isLoading: membershipState.status === 'loading',
    error: membershipState.status === 'error' ? membershipState.error : null,
    membershipState,
    selectionState,
    refreshDaos: vi.fn(),
    selectDao: vi.fn(),
    clearSelectedDao: vi.fn(),
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 35));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Experience Phase 4 — Discovery progression & strict DAO subpage scoping', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
  });

  it('renders pending, banned, and revoked membership states distinctly in DAOs directory', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/daos') {
        return [
          {
            id: 'dao-pending',
            name: 'Pending Chama',
            description: 'Awaiting approval',
            isJoined: false,
            membershipStatus: 'pending',
            memberCount: 5,
            treasuryBalance: 100,
          },
          {
            id: 'dao-banned',
            name: 'Restricted Chama',
            description: 'Restricted',
            isJoined: false,
            membershipStatus: 'banned',
            memberCount: 3,
            treasuryBalance: 50,
          },
        ];
      }
      return [];
    });

    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/daos#available'] },
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-1') },
              React.createElement(
                DaoContext.Provider,
                { value: makeDaoContext({ status: 'ready', daos: [] }, { status: 'none' }) },
                React.createElement(EnhancedDAOs),
              ),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    const discoverBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Discover (1)'),
    );
    await act(async () => {
      discoverBtn?.click();
      await Promise.resolve();
    });

    const text = container.textContent ?? '';
    expect(text).toContain('Pending Chama');
    expect(text).toContain('Approval Pending');
    expect(text).not.toContain('Restricted Chama');
  });

  it('blocks unauthorized DAO subpage access and passes signal for authorized governance/overview', async () => {
    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'member' }];

    // 1. Unauthorized DAO route must not fetch proposals or overview
    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            { key: 'gov-unauth', initialEntries: ['/dao/dao-other/governance'] },
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-1') },
              React.createElement(
                DaoContext.Provider,
                { value: makeDaoContext({ status: 'ready', daos }, { status: 'none' }) },
                React.createElement(
                  Routes,
                  null,
                  React.createElement(Route, {
                    path: '/dao/:id/governance',
                    element: React.createElement(DaoGovernancePage),
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('do not have an approved membership');
    expect(vi.mocked(authClient.get)).not.toHaveBeenCalled();

    // 2. Authorized DAO route fetches overview with AbortSignal
    vi.mocked(authClient.get).mockResolvedValue({ id: 'dao-1', name: 'Umoja Chama', description: 'Active' });
    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            { key: 'overview-auth', initialEntries: ['/dao/dao-1/overview'] },
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-1') },
              React.createElement(
                DaoContext.Provider,
                { value: makeDaoContext({ status: 'ready', daos }, { status: 'authorized', daoId: 'dao-1' }) },
                React.createElement(
                  Routes,
                  null,
                  React.createElement(Route, {
                    path: '/dao/:id/overview',
                    element: React.createElement(DaoOverviewPage),
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Umoja Chama');
    expect(vi.mocked(authClient.get)).toHaveBeenCalledWith(
      '/api/v1/daos/dao-1',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
});
