// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DaoContext, {
  type DaoMembershipState,
  type DaoSelectionState,
  type DaoSummary,
} from '@/contexts/dao-context';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import { TooltipProvider } from '@/components/ui/tooltip';
import { DaoContextSelector } from './DaoContextSelector';
import DaoSwitcher from './DaoSwitcher';
import OkediDashboard from './dashboard/OkediDashboard';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeAuthValue(userId = 'user-1'): AuthContextType {
  return {
    user: { id: userId, name: userId, email: `${userId}@example.test`, role: 'user' },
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
  refreshDaos = vi.fn(),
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
    refreshDaos,
    selectDao: vi.fn(),
    clearSelectedDao: vi.fn(),
  };
}

describe('Phase 4 Stage 4.3 — Selectors and Okedi workspace alignment', () => {
  let container: HTMLDivElement;
  let root: Root;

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
  });

  it('DaoContextSelector renders distinct loading, error (with retry), empty, no-selection, and invalid states instead of null', async () => {
    const refreshDaos = vi.fn();

    const renderSelector = (
      membershipState: DaoMembershipState,
      selectionState: DaoSelectionState,
    ) =>
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(
            DaoContext.Provider,
            { value: makeDaoContext(membershipState, selectionState, refreshDaos) },
            React.createElement(DaoContextSelector),
          ),
        ),
      );

    await act(async () => {
      root.render(renderSelector({ status: 'loading' }, { status: 'none' }));
    });
    expect(container.textContent).toContain('Loading DAOs...');

    await act(async () => {
      root.render(renderSelector({ status: 'error', error: 'Boom' }, { status: 'none' }));
    });
    expect(container.textContent).toContain('DAO load failed (Retry)');

    await act(async () => {
      root.render(renderSelector({ status: 'ready', daos: [] }, { status: 'none' }));
    });
    expect(container.textContent).toContain('No DAOs');

    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Alpha', role: 'member' }];
    await act(async () => {
      root.render(renderSelector({ status: 'ready', daos }, { status: 'none' }));
    });
    expect(container.textContent).toContain('Select DAO');

    await act(async () => {
      root.render(
        renderSelector(
          { status: 'ready', daos },
          { status: 'invalid', daoId: 'dao-bad', reason: 'Revoked' },
        ),
      );
    });
    expect(container.textContent).toContain('Invalid DAO');
  });

  it('DaoSwitcher never falls back to daos[0] when routeDaoId is unauthorized or no DAO is selected', async () => {
    const daos: DaoSummary[] = [
      { id: 'dao-1', name: 'Alpha Chama', role: 'member' },
      { id: 'dao-2', name: 'Beta Chama', role: 'admin' },
    ];

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/dao/dao-unauthorized'] },
          React.createElement(
            DaoContext.Provider,
            { value: makeDaoContext({ status: 'ready', daos }, { status: 'none' }) },
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '/dao/:id', element: React.createElement(DaoSwitcher) }),
            ),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('Inaccessible group');
    expect(container.textContent).not.toContain('Alpha Chama');
  });

  it('OkediDashboard does not render first-run onboarding when membership request fails', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthValue('user-1') },
            React.createElement(
              DaoContext.Provider,
              {
                value: makeDaoContext(
                  { status: 'error', error: 'Membership service unavailable' },
                  { status: 'none' },
                ),
              },
              React.createElement(OkediDashboard),
            ),
          ),
        ),
      );
    });

    expect(container.textContent).toContain('Failed to Load Dashboard');
    expect(container.textContent).toContain('Membership service unavailable');
    expect(container.textContent).not.toContain("Let's set up your chama");
  });
});
