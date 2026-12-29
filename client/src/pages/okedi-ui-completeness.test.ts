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
import { TooltipProvider } from '@/components/ui/tooltip';
import { authClient } from '@/utils/authClient';
import { DaoContextSelector } from '@/components/DaoContextSelector';
import DAOMembersPage from './dao/[id]/members';
import DAOSettingsPage from './dao/[id]/settings';
import RulesDashboard from './dao/[id]/rules';
import InviteAcceptancePage from './invite/[token]';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('@/components/TreasuryManagement', () => ({
  default: () => null,
}));

vi.mock('@/components/treasury/UnifiedMultisigFlow', () => ({
  default: () => null,
}));

vi.mock('@/components/treasury/TimelockGovernancePanel', () => ({
  default: () => null,
}));

vi.mock('@/components/InvitationManagement', () => ({
  default: () => React.createElement('div', null, 'InvitationManagement'),
}));

vi.mock('@/components/rules/RuleCard', () => ({
  default: ({ rule }: { rule: any }) => React.createElement('div', null, rule.name || 'Rule'),
}));

vi.mock('@/components/rules/RuleBuilder', () => ({
  default: () => React.createElement('div', null, 'RuleBuilder'),
}));

vi.mock('@/components/rules/TemplatesGallery', () => ({
  default: () => React.createElement('div', null, 'TemplatesGallery'),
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

describe('Okedi UI completeness & accessibility regressions', () => {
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

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    queryClient.clear();
  });

  it('DaoContextSelector renders per-DAO role badges and closes on Escape', async () => {
    const daos: DaoSummary[] = [
      { id: 'dao-1', name: 'Umoja Chama', role: 'admin', treasuryUSD: 1200 },
      { id: 'dao-2', name: 'Harambee Fund', role: 'member', treasuryUSD: 400 },
    ];
    const daoValue = makeDaoContext(
      { status: 'ready', daos, ownerUserId: 'user-1' },
      { status: 'authorized', daoId: 'dao-1' },
    );

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              DaoContext.Provider,
              { value: daoValue },
              React.createElement(DaoContextSelector, { compact: true }),
            ),
          ),
        ),
      );
    });

    const trigger = container.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement;
    expect(trigger).not.toBeNull();

    await act(async () => {
      trigger.click();
    });

    const menu = container.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.textContent).toContain('Umoja Chama');
    expect(menu?.textContent).toContain('Harambee Fund');

    const roleBadges = menu?.querySelectorAll('span.rounded');
    expect(roleBadges?.[0]?.className).toContain('bg-red-600');
    expect(roleBadges?.[1]?.className).toContain('bg-emerald-600');

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
  });

  it('DAOSettingsPage shows loading state before admin-check completes', async () => {
    vi.mocked(authClient.get).mockImplementation(() => new Promise(() => {}));

    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'admin' }];
    const daoValue = makeDaoContext(
      { status: 'ready', daos, ownerUserId: 'user-1' },
      { status: 'authorized', daoId: 'dao-1' },
    );

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthValue('user-1') },
            React.createElement(
              DaoContext.Provider,
              { value: daoValue },
              React.createElement(
                MemoryRouter,
                { initialEntries: ['/dao/dao-1/settings'] },
                React.createElement(
                  Routes,
                  null,
                  React.createElement(Route, {
                    path: '/dao/:id/settings',
                    element: React.createElement(DAOSettingsPage),
                  }),
                ),
              ),
            ),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('Loading community settings...');
    expect(container.textContent).not.toContain('Admin access required');
  });

  it('DAOMembersPage renders WorkspaceHeader and accessible ConfirmDialog on remove', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url.endsWith('/members')) {
        return [
          {
            id: 'mem-1',
            userId: 'user-2',
            daoId: 'dao-1',
            role: 'member',
            joinedAt: '2026-01-01T00:00:00Z',
            status: 'active',
            user: { name: 'Juma', email: 'juma@example.test' },
          },
        ];
      }
      if (url === '/api/dao/dao-1') {
        return { id: 'dao-1', name: 'Umoja Chama', creatorId: 'user-1', members: [] };
      }
      if (url === '/api/user/profile') {
        return { id: 'user-1', name: 'Amina' };
      }
      return {};
    });

    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'admin' }];
    const daoValue = makeDaoContext(
      { status: 'ready', daos, ownerUserId: 'user-1' },
      { status: 'authorized', daoId: 'dao-1' },
    );

    await act(async () => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-1') },
          React.createElement(
            DaoContext.Provider,
            { value: daoValue },
            React.createElement(
              MemoryRouter,
              { initialEntries: ['/dao/dao-1/members'] },
              React.createElement(
                Routes,
                null,
                React.createElement(Route, {
                  path: '/dao/:id/members',
                  element: React.createElement(DAOMembersPage),
                }),
              ),
            ),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Community members');
    expect(container.textContent).toContain('Juma');

    const removeBtn = container.querySelector('button[aria-label="Remove Juma"]') as HTMLButtonElement;
    expect(removeBtn).not.toBeNull();

    await act(async () => {
      removeBtn.click();
    });

    expect(document.body.textContent).toContain('Remove member');
  });

  it('RulesDashboard blocks unauthorized DAOs with UnauthorizedState', async () => {
    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'member' }];
    const daoValue = makeDaoContext(
      { status: 'ready', daos, ownerUserId: 'user-1' },
      { status: 'authorized', daoId: 'dao-1' },
    );

    await act(async () => {
      root.render(
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-1') },
          React.createElement(
            DaoContext.Provider,
            { value: daoValue },
            React.createElement(
              MemoryRouter,
              { initialEntries: ['/dao/dao-other/rules'] },
              React.createElement(
                Routes,
                null,
                React.createElement(Route, {
                  path: '/dao/:id/rules',
                  element: React.createElement(RulesDashboard),
                }),
              ),
            ),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('Community access unavailable');
  });

  it('InviteAcceptancePage redirects unauthenticated users to /login instead of /auth/signup', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url.includes('/details')) {
        return {
          id: 'inv-1',
          daoId: 'dao-1',
          role: 'member',
          status: 'pending',
          dao: {
            id: 'dao-1',
            name: 'Umoja Chama',
            daoType: 'collective',
            memberCount: 12,
            treasury: null,
            creatorName: 'Amina',
          },
        };
      }
      throw new Error('Unauthorized');
    });

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/invite/tok-123'] },
          React.createElement(
            Routes,
            null,
            React.createElement(Route, {
              path: '/invite/:token',
              element: React.createElement(InviteAcceptancePage),
            }),
            React.createElement(Route, {
              path: '/login',
              element: React.createElement('div', null, 'Login Screen'),
            }),
          ),
        ),
      );
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Umoja Chama');
    expect(container.textContent).toContain('Unavailable');

    const signInBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Sign in to Accept'),
    );
    expect(signInBtn).toBeDefined();

    await act(async () => {
      signInBtn?.click();
    });

    expect(container.textContent).toContain('Login Screen');
  });
});
