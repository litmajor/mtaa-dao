// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import { authClient } from '@/utils/authClient';
import * as yukiApi from '@/api/yukiApi';
import YukiDashboard from './trading/YukiDashboard';
import { AmaraDashboard } from './dashboard/AmaraDashboard';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('@/api/yukiApi', () => ({
  fetchOpportunities: vi.fn(),
  getPortfolio: vi.fn(),
  getRiskSettings: vi.fn(),
  setRiskKillSwitch: vi.fn(),
  getCexAccounts: vi.fn().mockResolvedValue([]),
  getMarkets: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/contexts/YukiProvider', () => ({
  YukiProvider: ({ children }: { children: React.ReactNode }) => React.createElement('div', null, children),
  useYuki: () => ({
    connectedExchanges: [],
    openOrders: [],
    positions: [],
    balances: [],
  }),
}));

vi.mock('@/hooks/useWatchlist', () => ({
  useWatchlist: () => ({ watchlists: [] }),
}));

vi.mock('@/hooks/useOHLCV', () => ({
  default: () => ({ candles: [], error: null, refetch: vi.fn(), isRefetching: false }),
}));

vi.mock('./trading/CexManager', () => ({
  default: () => React.createElement('div', { 'data-testid': 'cex-manager' }, 'CEX Manager'),
}));
vi.mock('./trading/StrategyMarketplace', () => ({
  default: () => React.createElement('div', null, 'Strategy Marketplace'),
}));
vi.mock('@/components/dashboard/WatchlistSection', () => ({
  default: () => React.createElement('div', null, 'Watchlist'),
}));
vi.mock('./OpportunityScannerDashboard', () => ({
  OpportunityScannerDashboard: () => React.createElement('div', null, 'Scanner'),
}));
vi.mock('./trading/RiskControls', () => ({
  default: () => React.createElement('div', null, 'Risk Controls'),
}));
vi.mock('./trading/AlgoTradingPanel', () => ({
  default: () => React.createElement('div', null, 'Algo Panel'),
}));
vi.mock('./trading/RebalancingPanel', () => ({
  default: () => React.createElement('div', null, 'Rebalance Panel'),
}));
vi.mock('./trading/StrategiesHub', () => ({
  default: () => React.createElement('div', null, 'Strategies Hub'),
}));
vi.mock('./trading/LendingPanel', () => ({
  default: () => React.createElement('div', null, 'Lending Panel'),
}));
vi.mock('./dex/AdvancedSwap', () => ({
  default: () => React.createElement('div', null, 'DEX Swap'),
}));
vi.mock('./trading/AssetInspectorDrawer', () => ({
  default: () => null,
}));
vi.mock('./staking/StakingComponent', () => ({
  default: () => null,
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeAuthValue(
  userId: string | null = 'user-1',
  isTransitionSettled = true,
  identityGeneration = 1,
): AuthContextType {
  return {
    user: userId ? { id: userId, name: 'Investor', email: `${userId}@example.test`, role: 'user' } : null,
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
    await new Promise((resolve) => setTimeout(resolve, 40));
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Experience Phase 5 — Yuki & Amara environment shells', () => {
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

  describe('Yuki environment shell (no DAO membership required)', () => {
    function renderYuki(authValue = makeAuthValue('user-1')) {
      act(() => {
        root.render(
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: authValue },
              React.createElement(YukiDashboard),
            ),
          ),
        );
      });
    }

    it('renders disconnected exchange state without fabricating $0 holdings', async () => {
      vi.mocked(yukiApi.fetchOpportunities).mockResolvedValue([]);
      vi.mocked(yukiApi.getRiskSettings).mockResolvedValue({ killSwitchActive: false });
      vi.mocked(yukiApi.getPortfolio).mockResolvedValue({
        totalValueUsd: 0,
        accounts: [],
        assets: [],
        openPositions: [],
        performance: { connectedAccounts: 0, openPositionCount: 0, unrealizedPnlUsd: 0 },
        warnings: [],
      });

      renderYuki();
      await flushMicrotasks();

      expect(container.querySelector('header[data-environment="yuki"] h1')?.textContent)
        .toBe('Yuki Markets & Operations');
      expect(container.textContent).toContain('No exchange connected');

      const portfolioTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Portfolio & Positions'),
      );
      await act(async () => {
        portfolioTab?.click();
      });
      await flushMicrotasks();

      expect(container.textContent).toContain('No exchange account connected');
      expect(container.textContent).toContain('Connect Exchange');
    });

    it('does not turn missing CEX NAV or failed risk and opportunity sources into zero or inactive states', async () => {
      vi.mocked(yukiApi.fetchOpportunities).mockRejectedValue(new Error('Market feed unavailable'));
      vi.mocked(yukiApi.getPortfolio).mockResolvedValue({
        accounts: [{ credentialId: 'c1', exchange: 'binance' }],
        performance: { connectedAccounts: 1 },
      });
      vi.mocked(yukiApi.getRiskSettings).mockRejectedValue(new Error('Risk service unavailable'));

      renderYuki();
      await flushMicrotasks();

      expect(container.textContent).toContain('CEX NAV: Unavailable');
      expect(container.textContent).toContain('Risk guardrails unavailable');
      expect(container.textContent).toContain('Opportunity feed unavailable');
      const killSwitchButton = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent?.includes('Guardrails unavailable'));
      expect(killSwitchButton?.disabled).toBe(true);
      expect(killSwitchButton?.getAttribute('aria-pressed')).toBeNull();
      expect(yukiApi.setRiskKillSwitch).not.toHaveBeenCalled();
    });

    it('renders connected holdings with partial exchange warnings, complete failure, and stale retry', async () => {
      vi.mocked(yukiApi.fetchOpportunities).mockResolvedValue([]);
      vi.mocked(yukiApi.getRiskSettings).mockResolvedValue({ killSwitchActive: false });
      vi.mocked(yukiApi.getPortfolio).mockResolvedValue({
        totalValueUsd: 4200,
        accounts: [{ credentialId: 'c1', exchange: 'binance' }],
        assets: [{ symbol: 'ETH', amount: 1.5, valueUsd: 4200, allocation: 1 }],
        openPositions: [],
        performance: { connectedAccounts: 1, openPositionCount: 0, unrealizedPnlUsd: 150 },
        warnings: [{ exchange: 'okx', error: 'API timeout' }],
      });

      renderYuki();
      await flushMicrotasks();

      const portfolioTab = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Portfolio & Positions'),
      );
      await act(async () => {
        portfolioTab?.click();
      });
      await flushMicrotasks();

      expect(container.textContent).toContain('4,200');
      expect(container.textContent).toContain('Partial exchange sync');
      expect(container.textContent).toContain('okx: API timeout');

      // Stale state when refresh fails after prior success
      vi.mocked(yukiApi.getPortfolio).mockRejectedValueOnce(new Error('Rate limited'));
      const refreshBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Refresh'),
      );
      await act(async () => {
        refreshBtn?.click();
      });
      await flushMicrotasks();

      expect(container.textContent).toContain('Stale exchange data');
      expect(container.textContent).toContain('Rate limited');
      expect(container.textContent).toContain('4,200');

      // Identity transition clears previous portfolio and shows error if new user fails
      vi.mocked(yukiApi.getPortfolio).mockRejectedValueOnce(new Error('Exchange auth failed'));
      renderYuki(makeAuthValue('user-2', true, 2));
      await flushMicrotasks();

      expect(container.textContent).toContain('Exchange portfolio unavailable');
      expect(container.textContent).not.toContain('4,200');
    });
  });

  describe('Amara environment shell (no DAO membership required)', () => {
    function renderAmara(authValue = makeAuthValue('user-1')) {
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
                React.createElement(AmaraDashboard, { data: {} }),
              ),
            ),
          ),
        );
      });
    }

    it('unwraps Amara payloads, labels forecast assumptions, and keeps holdings distinct from forecasts', async () => {
      vi.mocked(authClient.get).mockImplementation(async (url: string) => {
        if (url === '/api/dashboard/portfolio') {
          return { sections: { overview: { totalValueUSD: 8500, yieldAPY: 7.5, riskScore: 28 } } };
        }
        if (url === '/api/dashboard/exposures') {
          return {
            success: true,
            exposures: [{ exposureName: 'ETH', totalValueUSD: 5000, breakdown: [{ protocol: 'aave', weight: '100%' }] }],
          };
        }
        if (url === '/api/dashboard/risks') {
          return { success: true, summary: { riskScore: 28 }, recommendations: ['Diversified'] };
        }
        if (url === '/api/dashboard/yields') {
          return {
            success: true,
            yields: { positions: [{ nodeId: 'y1', symbol: 'USDC', protocol: 'aave', apy: '7.50%', yearlyYield: '375.00' }], summary: { blendedAPY: '7.50%' } },
          };
        }
        if (url === '/api/dashboard/vaults-pools') {
          return {
            maonoVaults: [{ id: 'v1', name: 'Maono Dollar', vaultType: 'savings', currency: 'cUSD', balanceUsd: 2000, apyPct: 8, yieldGeneratedUsd: 50 }],
            investmentPools: [],
          };
        }
        if (url.startsWith('/api/dashboard/forecast')) {
          return {
            currentNavUsd: 8500,
            weightedApyPct: 7.5,
            riskProfile: 'balanced',
            monthlyContributionUsd: 250,
            horizons: [{ label: '1Y', horizonMonths: 12, baseUsd: 12100, conservativeUsd: 10900, bullUsd: 13500, projectedYieldUsd: 600 }],
            drawdownScenarios: [],
            allocationPlan: [],
          };
        }
        return {};
      });

      renderAmara();
      await flushMicrotasks();

      const text = container.textContent ?? '';
      expect(container.querySelector('header[data-environment="amara"] h1')?.textContent)
        .toBe('Amara Portfolio Intelligence');
      expect(text).toContain('Amara Observed Portfolio NAV');
      expect(text).toContain('$8,500.00');
      expect(text).toContain('Estimated / Projected');
      expect(text).toContain('Assumed APY: 7.5%');
      expect(text).toContain('Fees, slippage, and tax costs are not modeled');
      expect(text).toContain('1Y Horizon (Est.)');
    });

    it('distinguishes zero-holding portfolio from portfolio and forecast request failures', async () => {
      // 1. Zero holdings (successful response)
      vi.mocked(authClient.get).mockImplementation(async (url: string) => {
        if (url === '/api/dashboard/portfolio') {
          return { sections: { overview: { totalValueUSD: 0, yieldAPY: 0, riskScore: 0 } } };
        }
        if (url === '/api/dashboard/exposures') return { exposures: [] };
        if (url === '/api/dashboard/risks') return { summary: { riskScore: 0 }, recommendations: [] };
        if (url === '/api/dashboard/yields') return { yields: { positions: [], summary: { blendedAPY: '0.00%' } } };
        if (url === '/api/dashboard/vaults-pools') return { maonoVaults: [], investmentPools: [] };
        if (url.startsWith('/api/dashboard/forecast')) {
          throw new Error('Forecast service 503');
        }
        return {};
      });

      renderAmara();
      await flushMicrotasks();

      let text = container.textContent ?? '';
      expect(text).toContain('No holdings yet');
      expect(text).toContain('$0.00');
      expect(text).toContain('Forecast unavailable');
      expect(text).toContain('Partial data');

      // 2. Portfolio request failure must NOT show $0.00
      vi.mocked(authClient.get).mockImplementation(async (url: string) => {
        if (url === '/api/dashboard/portfolio') {
          throw new Error('Portfolio 500');
        }
        return {};
      });
      await act(async () => {
        await queryClient.resetQueries();
      });
      await flushMicrotasks();

      text = container.textContent ?? '';
      expect(text).toContain('Portfolio unavailable');
      expect(text).not.toContain('$0.00');
    });

    it('gates Amara queries on settled identity', async () => {
      renderAmara(makeAuthValue(null, false, 2));
      await flushMicrotasks();
      expect(vi.mocked(authClient.get)).not.toHaveBeenCalled();
    });
  });
});
