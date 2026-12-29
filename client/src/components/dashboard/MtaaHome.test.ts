// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import { authClient } from '@/utils/authClient';
import { useDaoContext } from '@/contexts/dao-context';
import { useFeatures } from '@/contexts/features-context';
import { useNotificationData } from '@/hooks/useNotifications';
import { useEnvironmentSwitch } from '@/contexts/persona-context';
import { MtaaHome } from './MtaaHome';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('@/contexts/dao-context', () => ({
  useDaoContext: vi.fn(),
}));

vi.mock('@/contexts/features-context', () => ({
  useFeatures: vi.fn(),
}));

vi.mock('@/hooks/useNotifications', () => ({
  useNotificationData: vi.fn(),
}));

vi.mock('@/contexts/persona-context', () => ({
  useEnvironmentSwitch: vi.fn(),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeAuthValue(
  userId: string | null = 'user-1',
  isTransitionSettled = true,
  identityGeneration = 1,
): AuthContextType {
  return {
    user: userId ? { id: userId, name: 'Test User', email: `${userId}@example.test`, role: 'user' } : null,
    identityTransition: { userId, identityGeneration, isTransitionSettled },
    isAuthenticated: Boolean(userId),
    isLoading: false,
    error: null,
    login: vi.fn(),
    logout: vi.fn(),
    switchRole: vi.fn(),
    clearError: vi.fn(),
    refreshSession: vi.fn(),
  };
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 35));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Experience Phase 3 — MtaaHome foundation & personal sections', () => {
  let container: HTMLDivElement;
  let root: Root;
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    vi.mocked(useDaoContext).mockReturnValue({
      daos: [],
      selectedDao: null,
      selectedDaoId: null,
      isLoading: false,
      membershipState: { status: 'ready', daos: [], error: null },
      selectionState: { status: 'none' },
      selectDao: vi.fn(),
      clearSelectedDao: vi.fn(),
      refreshDaos: vi.fn(),
    } as any);

    vi.mocked(useFeatures).mockReturnValue({
      features: {
        'core.wallet': { enabled: true },
        'core.daos': { enabled: true },
        'trading.dex_swap': { enabled: true },
        'trading.cex': { enabled: true },
        'core.vaults': { enabled: false },
      },
      isFeatureEnabled: vi.fn((key: string) => key !== 'core.vaults'),
      getFeature: vi.fn(),
      getFeaturesByCategory: vi.fn(),
      loading: false,
      error: null,
      refreshFeatures: vi.fn(),
    } as any);

    vi.mocked(useNotificationData).mockReturnValue({
      data: { notifications: [], unreadCount: 0 },
      isLoading: false,
      isError: false,
      isStale: false,
      error: null,
      refetch: vi.fn(),
    } as any);

    vi.mocked(useEnvironmentSwitch).mockReturnValue({
      switchEnvironment: vi.fn().mockResolvedValue({ ok: true }),
      isSwitching: false,
      switchError: null,
      clearSwitchError: vi.fn(),
    } as any);

    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        return {
          balances: [
            { walletId: 'w1', currency: 'cUSD', balance: 1250, locked: 0, available: 1250 },
            { walletId: 'w2', currency: 'KES', balance: 5000, locked: 0, available: 5000 },
          ],
          accountCount: 2,
          totalValueUSD: null,
        };
      }
      if (url === '/api/v1/yuki/portfolio') {
        return { totalValueUsd: 500, accounts: [{ credentialId: 'ex1', exchange: 'binance' }], warnings: [] };
      }
      if (url === '/api/v1/wallets/transactions') {
        return [];
      }
      if (url.startsWith('/api/v1/wallets/payments/history')) {
        return { history: [], total: 0 };
      }
      if (url === '/api/v1/wallets/self-custody-ramps/history') {
        return [];
      }
      if (url === '/api/v1/yuki/alerts') {
        return { alerts: [] };
      }
      if (url === '/api/payment-requests/stats/summary') {
        return {
          sent: { total: 0, paid: 0, pending: 0, expired: 0, totalAmount: 0 },
          received: { total: 0, paid: 0, pending: 0, expired: 0, totalAmount: 0 },
        };
      }
      if (url === '/api/v1/wallets/payments/split') {
        return { billSplits: [], total: 0 };
      }
      if (url === '/api/v1/wallets/payments/recurring') {
        return { recurring: [], total: 0 };
      }
      if (url === '/api/escrow/my-escrows') {
        return { escrows: [] };
      }
      if (url.startsWith('/api/proposals')) {
        return { data: [] };
      }
      return {};
    });
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    queryClient.clear();
    container.remove();
  });

  function renderHome(authValue: AuthContextType = makeAuthValue('user-1')) {
    act(() => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: authValue },
              React.createElement(MtaaHome),
            ),
          ),
        ),
      );
    });
  }

  it('works with zero DAO memberships and never merges DAO treasuries', async () => {
    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('No community memberships yet');
    expect(text).not.toContain('Memberships unavailable');
    expect(text).toContain('1,250.00 cUSD');
    expect(text).toContain('KES 5,000.00');
    expect(text).toContain('$500.00');
  });

  it('supports one and multiple DAO memberships and preserves unknown vs zero member counts', async () => {
    vi.mocked(useDaoContext).mockReturnValue({
      daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 0 }],
      selectedDao: null,
      selectedDaoId: null,
      membershipState: {
        status: 'ready',
        daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 0 }],
      },
      selectionState: { status: 'none' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();
    expect(container.textContent).toContain('Umoja Chama');
    expect(container.textContent).toContain('0 members');

    vi.mocked(useDaoContext).mockReturnValue({
      daos: [
        { id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 12 },
        { id: 'dao-2', name: 'Harambee', role: 'admin', memberCount: undefined },
      ],
      selectedDao: null,
      selectedDaoId: null,
      membershipState: {
        status: 'ready',
        daos: [
          { id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 12 },
          { id: 'dao-2', name: 'Harambee', role: 'admin', memberCount: undefined },
        ],
      },
      selectionState: { status: 'none' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();
    const text = container.textContent ?? '';
    expect(text).toContain('12 members');
    expect(text).toContain('Members unknown');
  });

  it('distinguishes membership loading and request failure from zero memberships', async () => {
    vi.mocked(useDaoContext).mockReturnValue({
      daos: [],
      selectedDao: null,
      selectedDaoId: null,
      membershipState: { status: 'loading' },
      selectionState: { status: 'none' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();
    expect(container.querySelector('[aria-label="Loading section"]')).not.toBeNull();

    vi.mocked(useDaoContext).mockReturnValue({
      daos: [],
      selectedDao: null,
      selectedDaoId: null,
      membershipState: { status: 'error', error: 'Network timeout' },
      selectionState: { status: 'none' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();
    const text = container.textContent ?? '';
    expect(text).toContain('Memberships unavailable');
    expect(text).not.toContain('No community memberships yet');
  });

  it('preserves stale memberships and distinguishes refresh failure from zero memberships', async () => {
    vi.mocked(useDaoContext).mockReturnValue({
      daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
      selectedDao: { id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 },
      selectedDaoId: 'dao-1',
      membershipState: {
        status: 'stale',
        daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
        error: null,
      },
      selectionState: { status: 'authorized', daoId: 'dao-1' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();

    expect(container.textContent).toContain('Umoja Chama');
    expect(container.textContent).toContain('Stale');
    expect(container.textContent).toContain('Refreshing memberships');

    vi.mocked(useDaoContext).mockReturnValue({
      daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
      selectedDao: { id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 },
      selectedDaoId: 'dao-1',
      membershipState: {
        status: 'stale',
        daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
        error: 'Refresh unavailable',
      },
      selectionState: { status: 'authorized', daoId: 'dao-1' },
      refreshDaos: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Umoja Chama');
    expect(text).toContain('Membership refresh failed: Refresh unavailable');
    expect(text).not.toContain('No community memberships yet');
  });

  it('keeps personal wallet accounts separate by currency, separates CEX, and handles partial failure', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        return {
          balances: [{ walletId: 'w1', currency: 'cUSD', balance: 1250, locked: 0, available: 1250 }],
          accountCount: 1,
          totalValueUSD: null,
        };
      }
      if (url === '/api/v1/yuki/portfolio') {
        throw new Error('Exchange sync failed');
      }
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('1,250.00 cUSD');
    expect(text).toContain('Partial data');
    expect(text).not.toContain('1,750');
  });

  it('distinguishes genuine zero balance from missing/null balance', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        return {
          balances: [
            { walletId: 'w1', currency: 'cUSD', balance: 0, available: 0 },
            { walletId: 'w2', currency: 'KES', balance: null, available: null },
          ],
          accountCount: 2,
        };
      }
      if (url === '/api/v1/yuki/portfolio') {
        return { totalValueUsd: null, accounts: [{ credentialId: 'ex1' }], warnings: [] };
      }
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('0.00 cUSD');
    expect(text).toContain('Balance unavailable (KES)');
    expect(text).toContain('Valuation unavailable');
  });

  it('distinguishes a wallet request failure from a successful empty wallet', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        throw new Error('Wallet balance failed');
      }
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();
    expect(container.textContent).toContain('Unavailable — failed to load');
    expect(container.textContent).not.toContain('No personal wallet accounts yet');

    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });
    await act(async () => {
      await queryClient.resetQueries();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('No personal wallet accounts yet');
    expect(container.textContent).not.toContain('Unavailable — failed to load');
  });

  it('shows partial wallet data without inferring missing currency or valuation', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        return {
          balances: [
            { walletId: 'w1', currency: 'cUSD', available: null },
            { walletId: 'w2', currency: null, available: 25 },
          ],
          accountCount: 2,
          lastUpdated: '2026-01-01T00:00:00.000Z',
        };
      }
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Partial data');
    expect(text).toContain('Balance unavailable (cUSD)');
    expect(text).toContain('Balance unavailable — currency unavailable');
    expect(text).not.toContain('25.00');
  });

  it('shows linked exchange account, position and warning distinctions', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') {
        return {
          totalValueUsd: 125,
          timestamp: '2026-01-01T00:00:00.000Z',
          accounts: [{
            credentialId: 'ex1',
            exchange: 'binance',
            label: 'Main account',
            isSandbox: false,
          }],
          openPositions: [{ id: 'pos1' }],
          warnings: [{ exchange: 'okx', error: 'API timeout' }],
        };
      }
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('125.00');
    expect(text).toContain('1 linked account');
    expect(text).toContain('1 open position');
    expect(text).toContain('Main account');
    expect(text).toContain('okx: API timeout');
  });

  it('shows missing freshness timestamps as unavailable', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') {
        return {
          balances: [{ walletId: 'w1', currency: 'cUSD', available: 10 }],
          accountCount: 1,
        };
      }
      if (url === '/api/v1/yuki/portfolio') {
        return {
          totalValueUsd: 20,
          accounts: [{ credentialId: 'ex1', exchange: 'binance' }],
          openPositions: [],
          warnings: [],
        };
      }
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    expect(container.textContent).toContain('Freshness unavailable');
  });

  it('marks stale Personal Resources data explicitly', async () => {
    renderHome();
    await flushMicrotasks();

    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ['identity', 'user-1', 'home', 'wallet-accounts'],
        refetchType: 'none',
      });
    });
    await flushMicrotasks();

    const resourceSection = container.querySelector(
      'section[aria-label="Personal Resources"]',
    );
    expect(resourceSection?.textContent).toContain('Stale');
  });

  it('handles Money Activity empty, partial failure, and total failure independently', async () => {
    renderHome();
    await flushMicrotasks();
    expect(container.textContent).toContain('No personal transactions yet');

    // Partial failure: transactions succeed with 1 item, payments fail
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') {
        return [{ id: 'tx1', description: 'Deposit cUSD', amount: 50, currency: 'cUSD', status: 'completed' }];
      }
      if (url.startsWith('/api/v1/wallets/payments/history')) {
        throw new Error('Payments unavailable');
      }
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });
    await act(async () => {
      await queryClient.resetQueries();
    });
    await flushMicrotasks();

    let text = container.textContent ?? '';
    expect(text).toContain('Deposit cUSD');
    expect(text).toContain('Partial data');
    expect(text).toContain('not a complete financial history');

    // Total failure across all 3 activity sources
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (
        url === '/api/v1/wallets/transactions' ||
        url.startsWith('/api/v1/wallets/payments/history') ||
        url === '/api/v1/wallets/self-custody-ramps/history'
      ) {
        throw new Error('Activity endpoint 503');
      }
      return {};
    });
    await act(async () => {
      await queryClient.resetQueries();
    });
    await flushMicrotasks();

    text = container.textContent ?? '';
    expect(text).toContain('Activity unavailable');
    expect(text).not.toContain('No personal transactions yet');
  });

  it('shows Service Discovery Available, Unavailable, Setup required, and Unknown without assuming missing keys are enabled', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { totalValueUsd: 0, accounts: [], warnings: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    vi.mocked(useFeatures).mockReturnValue({
      features: {
        'core.wallet': { enabled: true },
        'core.daos': { enabled: true },
        'trading.cex': { enabled: true },
        'core.vaults': { enabled: false },
        // trading.dex_swap intentionally omitted -> must show Unknown
      },
      isFeatureEnabled: vi.fn((key: string) => key !== 'core.vaults' && key !== 'trading.dex_swap'),
      loading: false,
      error: null,
      refreshFeatures: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Available');
    expect(text).toContain('Unavailable');
    expect(text).toContain('Setup required');
    expect(text).toContain('Unknown');
  });

  it('separates Attention notifications/alerts from authorized DAO governance and never fabricates proposals', async () => {
    // 1. Without authorized DAO selection, /api/proposals must NOT be called
    renderHome();
    await flushMicrotasks();
    expect(
      vi.mocked(authClient.get).mock.calls.some(([url]) => String(url).startsWith('/api/proposals')),
    ).toBe(false);

    // 2. With authorized DAO selection + unread notification + Yuki alert + active proposal
    vi.mocked(useDaoContext).mockReturnValue({
      daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
      selectedDao: { id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 },
      selectedDaoId: 'dao-1',
      membershipState: {
        status: 'ready',
        daos: [{ id: 'dao-1', name: 'Umoja Chama', role: 'member', memberCount: 5 }],
      },
      selectionState: { status: 'authorized', daoId: 'dao-1' },
      refreshDaos: vi.fn(),
    } as any);

    vi.mocked(useNotificationData).mockReturnValue({
      data: {
        notifications: [{ id: 'n1', title: 'Security check', message: 'New login detected' }],
        unreadCount: 1,
      },
      isLoading: false,
      isError: false,
      isStale: false,
      error: null,
      refetch: vi.fn(),
    } as any);

    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/yuki/alerts') {
        return { alerts: [{ id: 'a1', symbol: 'CELO/USD', title: 'CELO target hit' }] };
      }
      if (url.startsWith('/api/proposals?daoId=dao-1')) {
        return { data: [{ id: 'p1', title: 'Approve Q2 savings budget' }] };
      }
      return {};
    });

    await act(async () => {
      await queryClient.resetQueries();
    });
    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Security check');
    expect(text).toContain('CELO target hit');
    expect(text).toContain('Approve Q2 savings budget');
    expect(text).toContain('Selected DAO governance item for Umoja Chama');
  });

  it('gates queries on settled identity and handles explicit environment switching', async () => {
    renderHome(makeAuthValue(null, false, 2));
    await flushMicrotasks();
    expect(vi.mocked(authClient.get)).not.toHaveBeenCalled();

    const switchEnvironment = vi.fn().mockRejectedValue(new Error('Switch rejected'));
    vi.mocked(useEnvironmentSwitch).mockReturnValue({
      switchEnvironment,
      isSwitching: false,
      error: null,
    } as any);

    renderHome(makeAuthValue('user-2', true, 3));
    await flushMicrotasks();

    const buttons = Array.from(container.querySelectorAll('button'));
    const okediBtn = buttons.find((b) => b.textContent?.includes('Switch to Okedi'));
    await act(async () => {
      okediBtn?.click();
      await Promise.resolve();
    });

    expect(switchEnvironment).toHaveBeenCalledWith('okedi');
    expect(container.textContent).toContain('Switch rejected');
  });

  it('renders four primary actions and verified empty obligation summaries', async () => {
    renderHome();
    await flushMicrotasks();

    const primaryLinks = Array.from(container.querySelector('header')?.querySelectorAll('a') ?? []);
    expect(primaryLinks.map((link) => link.textContent?.trim())).toEqual([
      'Open Wallet',
      'Deposit',
      'Withdraw',
      'View Activity',
    ]);
    expect(primaryLinks.map((link) => link.getAttribute('href'))).toEqual([
      '/wallet',
      '/wallet?fund=deposit',
      '/wallet?fund=withdraw',
      '/activity',
    ]);
    expect(primaryLinks.every((link) =>
      link.className.includes('h-[var(--size-btn-lg)]'),
    )).toBe(true);

    const obligations = container.querySelector('section[aria-label="Obligations"]');
    expect(obligations?.textContent).toContain('0 received requests pending');
    expect(obligations?.textContent).toContain('0 sent requests pending');
    expect(obligations?.textContent).toContain('No active Bill Splits');
    expect(obligations?.textContent).toContain('No upcoming scheduled payments');
    expect(obligations?.textContent).toContain('No escrows');
    expect(obligations?.textContent).not.toContain('Role-aware summary unavailable');
  });

  it('renders missing activity status and currency as unavailable, not completed or zero', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/transactions') {
        return [{
          id: 'tx-missing',
          description: 'Unclassified transfer',
          amount: 25,
          status: null,
          currency: null,
        }];
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const text = container.textContent ?? '';
    expect(text).toContain('Unclassified transfer');
    expect(text).toContain('Amount unavailable');
    expect(container.querySelector('[aria-label="Status: Unknown"]')).not.toBeNull();
    expect(text).not.toContain('Status: Settled');
  });

  it('orders recent activity chronologically across supported sources', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/transactions') {
        return [{ id: 'wallet-old', description: 'Wallet old', amount: 10, currency: 'cUSD', status: 'completed', createdAt: '2026-01-01T00:00:00Z' }];
      }
      if (url.startsWith('/api/v1/wallets/payments/history')) {
        return { history: [{ id: 'payment-new', description: 'Payment new', amount: 20, currency: 'KES', status: 'completed', createdAt: '2026-01-03T00:00:00Z' }] };
      }
      if (url === '/api/v1/wallets/self-custody-ramps/history') {
        return [{ id: 'ramp-mid', direction: 'receive', amount: 15, currency: 'KES', status: 'pending', createdAt: '2026-01-02T00:00:00Z' }];
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const activity = container.querySelector('section[aria-label="Recent Activity"]')?.textContent ?? '';
    expect(activity.indexOf('Payment new')).toBeLessThan(activity.indexOf('Ramp'));
    expect(activity.indexOf('Ramp')).toBeLessThan(activity.indexOf('Wallet old'));
  });

  it('shows partial activity when one source contract is missing', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/transactions') return { unexpected: true };
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const activity = container.querySelector('section[aria-label="Recent Activity"]')?.textContent ?? '';
    expect(activity).toContain('Partial data');
    expect(activity).toContain('Some activity sources failed');
  });

  it('shows loading when any Activity source is still loading', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/transactions') return new Promise(() => {});
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const activity = container.querySelector('section[aria-label="Recent Activity"]');
    expect(activity?.querySelector('[aria-label="Loading section"]')).not.toBeNull();
  });

  it('shows loading when any Attention source is still loading', async () => {
    vi.mocked(useNotificationData).mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      isStale: false,
      error: null,
      refetch: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();

    const attention = container.querySelector('section[aria-label="Attention"]');
    expect(attention?.querySelector('[aria-label="Loading section"]')).not.toBeNull();
  });

  it('shows loading when any Obligation source is still loading', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/payments/recurring') return new Promise(() => {});
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const obligations = container.querySelector('section[aria-label="Obligations"]');
    expect(obligations?.querySelector('[aria-label="Loading section"]')).not.toBeNull();
  });

  it('shows sent and received payment request attention without using request amounts', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/payment-requests/stats/summary') {
        return {
          sent: { total: 3, paid: 1, pending: 2, expired: 2, totalAmount: 999 },
          received: { total: 2, paid: 1, pending: 1, expired: 1, totalAmount: 888 },
        };
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const attention = container.querySelector('section[aria-label="Attention"]')?.textContent ?? '';
    const obligations = container.querySelector('section[aria-label="Obligations"]')?.textContent ?? '';
    expect(attention).toContain('1 received request pending payment');
    expect(obligations).toContain('1 received request pending');
    expect(obligations).toContain('2 sent requests pending');
    expect(obligations).toContain('2 paid request statuses');
    expect(obligations).toContain('3 expired requests');
    expect(obligations).toContain('Cancelled count unavailable');
    expect(obligations).not.toContain('999');
    expect(obligations).not.toContain('888');
  });

  it('shows Bill Split creator role without substituting global totals', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/payments/split') {
        return {
          billSplits: [{
            id: 'bill-1',
            title: 'Dinner',
            creatorId: 'user-1',
            totalAmount: '999',
            currency: 'cUSD',
            status: 'active',
          }],
          total: 1,
        };
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const attention = container.querySelector('section[aria-label="Attention"]')?.textContent ?? '';
    const obligations = container.querySelector('section[aria-label="Obligations"]')?.textContent ?? '';
    expect(attention).toContain('Dinner');
    expect(obligations).toContain('Creator');
    expect(obligations).toContain('personal share unavailable');
    expect(obligations).not.toContain('999');
  });

  it('shows recurring schedules separately from executed transactions', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/v1/wallets/payments/recurring') {
        return {
          recurring: [{
            id: 'recurring-1',
            amount: '75',
            currency: 'KES',
            status: 'pending',
            metadata: { nextPayment: '2026-01-15T00:00:00Z', frequency: 'monthly', totalExecuted: 0 },
          }, {
            id: 'recurring-2',
            amount: null,
            currency: null,
            status: 'active',
            metadata: { frequency: 'monthly', totalExecuted: 0 },
          }],
          total: 1,
        };
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const obligations = container.querySelector('section[aria-label="Obligations"]')?.textContent ?? '';
    expect(obligations).toContain('KES 75.00');
    expect(obligations).toContain('Scheduled');
    expect(obligations).toContain('Amount unavailable');
    expect(obligations).toContain('Next payment date unavailable');
    expect(obligations).not.toContain('Completed spending');
  });

  it('shows escrow role and status without gross escrow as cash', async () => {
    vi.mocked(authClient.get).mockImplementation(async (url: string) => {
      if (url === '/api/escrow/my-escrows') {
        return {
          escrows: [{
            id: 'escrow-1',
            payerId: 'user-1',
            payeeId: 'user-2',
            mediatorId: 'user-3',
            amount: '5000',
            currency: 'cUSD',
            status: 'funded',
            createdAt: '2026-01-01T00:00:00Z',
          }],
        };
      }
      if (url === '/api/v1/wallets/balance/accounts') return { balances: [] };
      if (url === '/api/v1/yuki/portfolio') return { accounts: [] };
      if (url === '/api/v1/wallets/transactions') return [];
      if (url.startsWith('/api/v1/wallets/payments/history')) return { history: [] };
      if (url === '/api/v1/wallets/self-custody-ramps/history') return [];
      if (url === '/api/v1/yuki/alerts') return { alerts: [] };
      return {};
    });

    renderHome();
    await flushMicrotasks();

    const attention = container.querySelector('section[aria-label="Attention"]')?.textContent ?? '';
    const obligations = container.querySelector('section[aria-label="Obligations"]')?.textContent ?? '';
    expect(attention).toContain('Payer escrow requires attention');
    expect(obligations).toContain('Payer');
    expect(obligations).toContain('Escrow-controlled funds');
    expect(obligations).not.toContain('5,000');
  });

  it('deduplicates identical attention events', async () => {
    vi.mocked(useNotificationData).mockReturnValue({
      data: {
        notifications: [
          { id: 'n1', title: 'Repeated notice', message: 'First' },
          { id: 'n1', title: 'Repeated notice', message: 'Second' },
        ],
        unreadCount: 2,
      },
      isLoading: false,
      isError: false,
      isStale: false,
      error: null,
      refetch: vi.fn(),
    } as any);

    renderHome();
    await flushMicrotasks();

    const attention = container.querySelector('section[aria-label="Attention"]')?.textContent ?? '';
    expect(attention.match(/Repeated notice/g)?.length).toBe(1);
  });
});
