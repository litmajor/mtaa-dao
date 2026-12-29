// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import DaoContext, {
  type DaoMembershipState,
  type DaoSelectionState,
  type DaoSummary,
} from '@/contexts/dao-context';
import { getOkediDashboard, type OkediDashboardDataT } from '../../api/dashboardApi';
import OkediDashboard from './OkediDashboard';

vi.mock('../../api/dashboardApi', () => ({
  getOkediDashboard: vi.fn(),
}));

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn().mockResolvedValue({ payments: [] }),
    post: vi.fn(),
    fetch: vi.fn(),
  },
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

function makeDashboardPayload(myDAOs: OkediDashboardDataT['myDAOs'] = []): OkediDashboardDataT {
  return {
    user: { id: 'user-1', name: 'Amina', kycStatus: 'verified' },
    totalBalance: 250,
    cryptoCurrency: 'cUSD',
    fiatCurrency: 'USD',
    trustScore: 72,
    governanceScore: 60,
    daoCount: myDAOs.length,
    memberCount: 12,
    strategies: [],
    strategyStatuses: {},
    positions: [],
    exchanges: [],
    balances: [],
    myDAOs,
    activeProposals: [],
    recentProposals: [],
    recentTransactions: [],
    activeEscrows: [],
    governanceStats: {
      votesCast: 1,
      proposalsCreated: 0,
      quorumParticipation: 50,
      totalVotingPower: 0,
      votesParticipated: 1,
      avgVotingRate: 50,
    },
    referralStats: {
      referralCode: 'MTAA-USER-1',
      referrals: 0,
      commission: 0,
      tier: 'bronze',
    },
    daoChat: { messages: [], unreadCount: 0 },
    tipOfTheDay: 'Keep treasury signers verified.',
  } as OkediDashboardDataT;
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 25));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Experience Phase 4 — Okedi progression & strict DAO scoping', () => {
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

  function renderOkedi(
    membershipState: DaoMembershipState,
    selectionState: DaoSelectionState,
  ) {
    act(() => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(
            AuthContext.Provider,
            { value: makeAuthValue('user-1') },
            React.createElement(
              DaoContext.Provider,
              { value: makeDaoContext(membershipState, selectionState) },
              React.createElement(OkediDashboard),
            ),
          ),
        ),
      );
    });
  }

  it('renders first-run onboarding with discovery escape hatch when user has zero DAOs', async () => {
    vi.mocked(getOkediDashboard).mockResolvedValue(makeDashboardPayload([]));

    renderOkedi({ status: 'ready', daos: [] }, { status: 'none' });
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain("Let's set up your chama");
    expect(text).toContain('Discover communities');
    expect(text).toContain('View Okedi overview');
  });

  it('shows no-selection banner and discovery actions when user has DAOs but none selected', async () => {
    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'member' }];
    vi.mocked(getOkediDashboard).mockResolvedValue(makeDashboardPayload([]));

    renderOkedi({ status: 'ready', daos }, { status: 'none' });
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Okedi Community Finance');
    expect(text).toContain('No DAO selected');
    expect(text).toContain('No community selected');
    expect(text).toContain('Discover Communities');
    expect(text).not.toContain('Create Proposal');
    expect(text).not.toContain('Invite Member');
  });

  it('shows invalid-selection banner when selected DAO is unauthorized or revoked', async () => {
    const daos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'member' }];
    vi.mocked(getOkediDashboard).mockResolvedValue(makeDashboardPayload([]));

    renderOkedi(
      { status: 'ready', daos },
      { status: 'invalid', daoId: 'dao-revoked', reason: 'Membership revoked' },
    );
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Selected community is unavailable or membership was revoked');
    expect(text).toContain('Browse Communities');
  });

  it('gates Invite Member and Create Proposal quick actions by selected DAO role', async () => {
    const memberDaos: DaoSummary[] = [{ id: 'dao-1', name: 'Umoja Chama', role: 'member' }];
    vi.mocked(getOkediDashboard).mockResolvedValue(
      makeDashboardPayload([
        { id: 'dao-1', name: 'Umoja Chama', role: 'member', onboarding: { complete: true } } as any,
      ]),
    );

    renderOkedi({ status: 'ready', daos: memberDaos }, { status: 'authorized', daoId: 'dao-1' });
    await flushMicrotasks();

    let text = container.textContent ?? '';
    expect(text).toContain('Selected DAO: Umoja Chama');
    expect(text).toContain('Record Payment');
    expect(text).toContain('Vote');
    expect(text).not.toContain('Invite Member');
    expect(text).not.toContain('Create Proposal');

    const adminDaos: DaoSummary[] = [{ id: 'dao-2', name: 'Harambee', role: 'admin' }];
    vi.mocked(getOkediDashboard).mockResolvedValue(
      makeDashboardPayload([
        { id: 'dao-2', name: 'Harambee', role: 'admin', onboarding: { complete: true } } as any,
      ]),
    );

    renderOkedi({ status: 'ready', daos: adminDaos }, { status: 'authorized', daoId: 'dao-2' });
    await flushMicrotasks();

    text = container.textContent ?? '';
    expect(text).toContain('Invite Member');
    expect(text).toContain('Create Proposal');
    expect(vi.mocked(getOkediDashboard)).toHaveBeenCalledWith(
      expect.objectContaining({ daoId: 'dao-2' }),
    );
  });
});
