// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { DaoInvestmentVaultsPanel, formatVerifiedAmount } from '../DaoInvestmentVaultsPanel';
import { authClient } from '@/utils/authClient';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 25));
  });
}

describe('DaoInvestmentVaultsPanel', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('formats missing/unverified NAV as dash and never zero', () => {
    expect(formatVerifiedAmount(null, 'cUSD')).toBe('—');
    expect(formatVerifiedAmount(undefined, 'cUSD')).toBe('—');
    expect(formatVerifiedAmount('', 'cUSD')).toBe('—');
    expect(formatVerifiedAmount('1250.5', 'cUSD')).toContain('1,250.50 cUSD');
  });

  it('renders empty state when DAO has no investment vaults', async () => {
    (authClient.get as any).mockImplementation(async (url: string) => {
      if (url.includes('/investments/history')) return { success: true, transactions: [] };
      if (url.includes('/vaults/config')) {
        return {
          success: true,
          networks: [{ chainId: 42220, name: 'Celo Mainnet', yieldFactoryAddress: '0x1111111111111111111111111111111111111111', assets: [{ symbol: 'cUSD', name: 'Celo Dollar', address: '0xabc', decimals: 18 }] }],
        };
      }
      return { success: true, canonicalTreasuryAddress: '0x4444444444444444444444444444444444444444', vaults: [] };
    });

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(DaoInvestmentVaultsPanel, { daoId: 'dao-1', canManage: true }),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain('No investment vaults yet');
  });

  it('clears stale DAO data on daoId transition and renders dash for missing NAV', async () => {
    (authClient.get as any).mockImplementation(async (url: string) => {
      if (url.includes('dao-1') && !url.includes('history')) {
        return {
          success: true,
          canonicalTreasuryAddress: '0x4444444444444444444444444444444444444444',
          vaults: [
            {
              id: 'v-1',
              name: 'DAO One Reserve',
              vaultType: 'yield',
              ownershipType: 'DAO',
              currency: 'cUSD',
              chainId: 42220,
              address: null,
              status: 'DEPLOYMENT_PENDING',
              isActive: false,
              deploymentVerified: false,
              nav: null,
              investedCapital: null,
              availableToRedeem: null,
              freshnessState: 'pending_deployment',
            },
          ],
        };
      }
      if (url.includes('dao-2') && !url.includes('history')) {
        return {
          success: true,
          canonicalTreasuryAddress: '0x7777777777777777777777777777777777777777',
          vaults: [
            {
              id: 'v-2',
              name: 'DAO Two Growth',
              vaultType: 'yield',
              ownershipType: 'DAO',
              currency: 'USDC',
              chainId: 42220,
              address: '0x8888888888888888888888888888888888888888',
              status: 'ACTIVE',
              isActive: true,
              deploymentVerified: true,
              nav: '500.00',
              investedCapital: '480.00',
              availableToRedeem: '500.00',
              freshnessState: 'verified',
            },
          ],
        };
      }
      if (url.includes('/vaults/config')) return { success: true, networks: [] };
      return { success: true, transactions: [] };
    });

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(DaoInvestmentVaultsPanel, { daoId: 'dao-1', canManage: true }),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain('DAO One Reserve');
    expect(container.textContent).toContain('—');

    await act(async () => {
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(DaoInvestmentVaultsPanel, { daoId: 'dao-2', canManage: false }),
        ),
      );
    });
    await flush();

    expect(container.textContent).not.toContain('DAO One Reserve');
    expect(container.textContent).toContain('DAO Two Growth');
  });
});
