// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import DaoContext from '@/contexts/dao-context';
import { PersonaProvider } from '@/contexts/persona-context';
import { ThemeProvider } from '@/components/theme-provider';
import { TooltipProvider } from '@/components/ui/tooltip';
import GlobalNav from './GlobalNav';
import { MobileNav } from './mobile-nav';
import {
  ENVIRONMENT_NAV_ITEMS,
  MAIN_NAV_ITEMS,
  MOBILE_PRIMARY_NAV_ITEMS,
  MOBILE_TOP_NAV_ITEMS,
  getMoreMenuSections,
} from '@/config/navigationRegistry';
import { authClient } from '@/utils/authClient';

vi.mock('@/hooks/useAuth', () => ({
  useAuth: vi.fn(() => ({
    user: { id: 'user-1', name: 'user-1', email: 'user-1@example.test', role: 'user' },
    isAuthenticated: true,
    isLoading: false,
    logout: vi.fn(),
  })),
  isAdminUser: (user: any) => user?.role === 'admin',
}));

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('./NotificationCenter', () => ({
  default: () => React.createElement('div', { 'data-testid': 'notifications-mock' }),
}));

vi.mock('./MorioHeaderButton', () => ({
  default: () => React.createElement('div', { 'data-testid': 'morio-btn-mock' }),
}));

vi.mock('./DaoSwitcher', () => ({
  default: () => React.createElement('div', { 'data-testid': 'dao-switcher-mock' }),
}));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

function makeAuthValue(userId = 'user-1', role: 'user' | 'admin' = 'user'): AuthContextType {
  return {
    user: { id: userId, name: userId, email: `${userId}@example.test`, role },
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

function makeDaoValue() {
  const daos = [{ id: 'dao-1', name: 'Alpha Chama', role: 'member' as const }];
  return {
    daos,
    selectedDaoId: 'dao-1',
    selectedDao: daos[0],
    isLoading: false,
    error: null,
    membershipState: { status: 'ready' as const, daos },
    selectionState: { status: 'authorized' as const, daoId: 'dao-1' },
    refreshDaos: vi.fn(),
    selectDao: vi.fn(),
    clearSelectedDao: vi.fn(),
  };
}

function LocationProbe() {
  const loc = useLocation();
  const navigate = useNavigate();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('span', { 'data-testid': 'location' }, `${loc.pathname}${loc.search}`),
    React.createElement('button', { 'data-testid': 'navigate-home', onClick: () => navigate('/dashboard') }),
    React.createElement('button', { 'data-testid': 'navigate-wallet', onClick: () => navigate('/wallet') }),
    React.createElement('button', { 'data-testid': 'navigate-activity', onClick: () => navigate('/activity') }),
    React.createElement('button', { 'data-testid': 'navigate-community', onClick: () => navigate('/daos') }),
    React.createElement('button', { 'data-testid': 'navigate-okedi', onClick: () => navigate('/dashboard?environment=okedi') }),
    React.createElement('button', { 'data-testid': 'navigate-amara', onClick: () => navigate('/dashboard?environment=amara') }),
  );
}

function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Experience Phase 2 — Shared navigation and route compatibility', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    vi.mocked(authClient.get).mockResolvedValue({ activeSubprofile: 'okedi', details: null });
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

  function renderNavShell(initialEntry = '/wallet', role: 'user' | 'admin' = 'user') {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(
              AuthContext.Provider,
              { value: makeAuthValue('user-1', role) },
              React.createElement(
                PersonaProvider,
                null,
                React.createElement(
                  DaoContext.Provider,
                  { value: makeDaoValue() },
                  React.createElement(
                    Routes,
                    null,
                    React.createElement(Route, {
                      path: '*',
                      element: React.createElement(
                        React.Fragment,
                        null,
                        React.createElement(LocationProbe),
                        React.createElement(GlobalNav),
                        React.createElement(MobileNav),
                      ),
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  it('exposes shared route and capability metadata with admin gating', () => {
    expect(MAIN_NAV_ITEMS.map((i) => i.href)).toEqual(['/dashboard', '/wallet', '/daos', '/settings']);
    expect(MAIN_NAV_ITEMS.map((i) => i.label)).toEqual(['Home', 'Wallet', 'Community', 'Account']);
    expect(ENVIRONMENT_NAV_ITEMS.map((e) => e.href)).toEqual([
      '/dashboard?environment=okedi',
      '/trading',
      '/dashboard?environment=amara',
    ]);
    expect(MOBILE_PRIMARY_NAV_ITEMS.map((i) => i.to)).toEqual([
      '/dashboard',
      '/wallet',
      '/activity',
      '/daos',
    ]);
    expect(MOBILE_PRIMARY_NAV_ITEMS.map((i) => i.label)).toEqual([
      'Home',
      'Wallet',
      'Activity',
      'Community',
    ]);
    expect(MOBILE_TOP_NAV_ITEMS.map((i) => i.to)).toEqual(['/profile']);

    const userSections = getMoreMenuSections(false);
    const adminSections = getMoreMenuSections(true);
    expect(userSections.some((s) => s.title === 'Monitoring & Sync')).toBe(false);
    expect(adminSections.some((s) => s.title === 'Monitoring & Sync')).toBe(true);
  });

  it('enforces clean md-lg breakpoint ownership without overlapping GlobalNav and MobileNav', async () => {
    await act(async () => {
      root.render(renderNavShell('/wallet'));
    });
    await flushMicrotasks();

    const globalNav = container.querySelector('nav[aria-label="Global navigation"]');
    const mobileTopNav = container.querySelector('nav[aria-label="Mobile top navigation"]');
    const mobileBottomNav = container.querySelector('nav[aria-label="Mobile primary navigation"]');

    expect(globalNav?.className).toContain('hidden');
    expect(globalNav?.className).toContain('md:block');
    expect(globalNav?.className).toContain('h-16');
    expect(globalNav?.querySelector(':scope > div > div')?.className).toContain('h-full');
    expect(globalNav?.querySelector(':scope > div > div')?.className).not.toContain('flex-wrap');
    expect(globalNav?.querySelector('a[href="/dashboard"]')?.getAttribute('aria-label')).toBe('Mtaa Home');
    expect(globalNav?.querySelector('a[href="/daos"]')?.getAttribute('aria-label')).toBe('Community');
    MAIN_NAV_ITEMS.forEach((item) => {
      expect(globalNav?.querySelector(`a[aria-label="${item.label}"]`)).not.toBeNull();
    });
    expect(
      globalNav?.querySelector('button[aria-label^="Switch environment"]'),
    ).not.toBeNull();
    expect(mobileTopNav?.className).toContain('md:hidden');
    expect(mobileTopNav?.className).not.toContain('lg:hidden');
    expect(mobileBottomNav?.className).toContain('md:hidden');
    expect(globalNav?.getAttribute('data-environment')).toBe('home');
    expect(document.documentElement.dataset.environment).toBe('home');
  });

  it('uses environment data attributes and semantic token classes for environment navigation', async () => {
    await act(async () => {
      root.render(renderNavShell('/dashboard?environment=okedi'));
    });
    await flushMicrotasks();

    const globalNav = container.querySelector('nav[aria-label="Global navigation"]');
    expect(globalNav?.getAttribute('data-environment')).toBe('okedi');
    expect(document.documentElement.dataset.environment).toBe('okedi');

    const selectedEnvironmentControls = Array.from(
      container.querySelectorAll<HTMLElement>('[data-environment="okedi"]'),
    );
    expect(selectedEnvironmentControls.length).toBeGreaterThan(0);
    expect(selectedEnvironmentControls.every((element) => !element.hasAttribute('style'))).toBe(true);
  });

  it('marks active routes and shows DAO context only on DAO destinations in the desktop shell', async () => {
    await act(async () => {
      root.render(renderNavShell('/wallet/dashboard'));
    });
    await flushMicrotasks();

    const activeLinks = Array.from(container.querySelectorAll('a[aria-current="page"]'));
    expect(activeLinks.some((a) => a.getAttribute('href') === '/wallet')).toBe(true);
    expect(container.querySelector('nav[aria-label="Global navigation"] [data-dao-selector]')).toBeNull();

    await act(async () => {
      container.querySelector<HTMLAnchorElement>('a[href="/daos"]')?.click();
    });
    await flushMicrotasks();
    expect(
      container.querySelector('nav[aria-label="Global navigation"] [data-dao-selector]'),
    ).not.toBeNull();
    expect(
      container.querySelector('nav[aria-label="Global navigation"] [data-dao-selector] button')
        ?.getAttribute('aria-label'),
    ).toBe('Switch DAO context, current: Alpha Chama');
  });

  it('marks Activity as the current mobile destination and scopes DAO context to Okedi/community', async () => {
    await act(async () => {
      root.render(renderNavShell('/activity'));
    });
    await flushMicrotasks();

    expect(
      container.querySelector('nav[aria-label="Mobile primary navigation"] a[href="/activity"]')
        ?.getAttribute('aria-current'),
    ).toBe('page');
    expect(
      container.querySelector('nav[aria-label="Mobile primary navigation"] a[href="/dashboard"]')
        ?.getAttribute('aria-current'),
    ).toBeNull();
    expect(
      container.querySelector('nav[aria-label="Mobile top navigation"] [data-dao-selector]'),
    ).toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="navigate-okedi"]')?.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('[data-testid="location"]')?.textContent)
      .toBe('/dashboard?environment=okedi');
    expect(
      container.querySelector('nav[aria-label="Mobile top navigation"]')?.getAttribute('data-environment'),
    ).toBe('okedi');
    expect(
      container.querySelector('nav[aria-label="Mobile top navigation"] [data-dao-selector]'),
    ).not.toBeNull();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="navigate-amara"]')?.click();
    });
    await flushMicrotasks();
    expect(
      container.querySelector('nav[aria-label="Mobile top navigation"] [data-dao-selector]'),
    ).toBeNull();
  });

  it('identifies all five mobile destinations with route-aware active state', async () => {
    await act(async () => {
      root.render(renderNavShell('/dashboard'));
    });
    await flushMicrotasks();

    const destinations = [
      { control: 'navigate-home', href: '/dashboard', more: false },
      { control: 'navigate-wallet', href: '/wallet', more: false },
      { control: 'navigate-activity', href: '/activity', more: false },
      { control: 'navigate-community', href: '/daos', more: false },
      { control: 'navigate-amara', href: null, more: true },
    ] as const;

    for (const destination of destinations) {
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`[data-testid="${destination.control}"]`)?.click();
      });
      await flushMicrotasks();

      const currentLinks = Array.from(
        container.querySelectorAll('nav[aria-label="Mobile primary navigation"] a[aria-current="page"]'),
      );
      if (destination.more) {
        expect(currentLinks).toHaveLength(0);
        expect(
          container.querySelector('button[aria-label="More navigation options"]')?.getAttribute('aria-current'),
        ).toBe('page');
      } else {
        expect(currentLinks).toHaveLength(1);
        expect(currentLinks[0].getAttribute('href')).toBe(destination.href);
        expect(
          container.querySelector('button[aria-label="More navigation options"]')?.getAttribute('aria-current'),
        ).toBeNull();
      }
    }
  });

  it('uses the server-confirmed environment switch and stays in place on failure', async () => {
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ activeSubprofile: 'amara', details: null }), { status: 200 }),
    );

    await act(async () => {
      root.render(renderNavShell('/dashboard'));
    });
    await flushMicrotasks();

    const amaraButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to Amara"]',
    );
    expect(amaraButton?.getAttribute('aria-pressed')).toBe('false');
    await act(async () => {
      amaraButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(authClient.fetch).toHaveBeenCalledWith(
      '/api/personas/subprofile/switch',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ subprofile: 'amara' }),
      }),
    );
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/dashboard?environment=amara',
    );

    await act(async () => {
      root.render(null);
    });
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Switch unavailable' }), { status: 503 }),
    );
    await act(async () => {
      root.render(renderNavShell('/dashboard'));
    });
    await flushMicrotasks();
    const yukiButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Switch to Yuki"]',
    );
    await act(async () => {
      yukiButton?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/dashboard');
  });

  it('opens the account menu from the keyboard and restores focus on Escape', async () => {
    await act(async () => {
      root.render(renderNavShell('/wallet'));
    });
    await flushMicrotasks();

    const trigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="User profile menu"]',
    );
    trigger?.focus();
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await Promise.resolve();
    });

    expect(trigger?.getAttribute('aria-expanded')).toBe('true');
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    await act(async () => {
      menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('supports More dialog semantics, Escape focus return, account links, and server-confirmed environment switching', async () => {
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ activeSubprofile: 'amara', details: null }), { status: 200 }),
    );

    await act(async () => {
      root.render(renderNavShell('/dashboard'));
    });
    await flushMicrotasks();

    const moreBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More navigation options"]',
    );
    expect(moreBtn?.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      moreBtn?.click();
    });
    expect(moreBtn?.getAttribute('aria-expanded')).toBe('true');

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    const dialogId = dialog?.id;
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(dialog?.contains(document.activeElement)).toBe(true);
    const titleId = dialog?.getAttribute('aria-labelledby');
    const descriptionId = dialog?.getAttribute('aria-describedby');
    expect(titleId).toBeTruthy();
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(titleId ?? '')?.textContent).toBe('More');
    expect(document.getElementById(descriptionId ?? '')?.textContent).toContain('Environments');
    expect(moreBtn?.getAttribute('aria-controls')).toBe(dialog?.id);
    expect(
      document.getElementById(dialogId ?? '')?.querySelector('a[href="/session-settings"]')?.textContent,
    ).toContain('Security & Sessions');

    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(moreBtn);

    await act(async () => {
      moreBtn?.click();
    });
    const amaraBtn = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ).find((button) =>
      button.textContent?.includes('Amara'),
    );
    await act(async () => {
      amaraBtn?.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/dashboard?environment=amara',
    );
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('keeps the mobile More dialog open and the route unchanged when environment switching fails', async () => {
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Switch unavailable' }), { status: 503 }),
    );

    await act(async () => {
      root.render(renderNavShell('/dashboard'));
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="More navigation options"]')?.click();
    });
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
    const amaraButton = Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button') ?? [])
      .find((button) => button.textContent?.includes('Amara'));
    await act(async () => {
      amaraButton?.click();
      await Promise.resolve();
    });
    await flushMicrotasks();

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/dashboard');
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      container.querySelector('button[aria-label="More navigation options"]')?.getAttribute('aria-expanded'),
    ).toBe('true');
  });
});
