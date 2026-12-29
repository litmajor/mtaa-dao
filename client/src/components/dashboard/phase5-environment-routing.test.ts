// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext, { type AuthContextType } from '@/contexts/auth-context';
import { PersonaProvider, useEnvironmentSwitch } from '@/contexts/persona-context';
import { PersonalizedDashboard } from './PersonalizedDashboard';
import { authClient } from '@/utils/authClient';

vi.mock('@/utils/authClient', () => ({
  authClient: {
    get: vi.fn(),
    post: vi.fn(),
    fetch: vi.fn(),
  },
}));

vi.mock('./OkediDashboard', () => ({
  default: () => React.createElement('div', { 'data-testid': 'okedi-view' }, 'Okedi Mock'),
}));

vi.mock('./AmaraDashboard', () => ({
  AmaraDashboard: () => React.createElement('div', { 'data-testid': 'amara-view' }, 'Amara Mock'),
}));

vi.mock('./MtaaHome', () => ({
  MtaaHome: () => {
    const { switchEnvironment, error } = useEnvironmentSwitch();
    return React.createElement(
      'div',
      { 'data-testid': 'mtaa-home-view' },
      React.createElement('span', null, 'Mtaa Home'),
      React.createElement(
        'button',
        {
          onClick: () => {
            void switchEnvironment('amara').catch(() => {});
          },
        },
        'Switch to Amara',
      ),
      error ? React.createElement('div', null, error) : null,
    );
  },
}));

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

function LocationProbe() {
  const loc = useLocation();
  return React.createElement('span', { 'data-testid': 'location' }, `${loc.pathname}${loc.search}`);
}

function flushMicrotasks() {
  return act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('Phase 5 — Environment route authority & explicit switching', () => {
  let container: HTMLDivElement;
  let root: Root;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ data: {} }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ) as any;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    globalThis.fetch = originalFetch;
  });

  function renderAt(initialEntry: string) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        React.createElement(
          AuthContext.Provider,
          { value: makeAuthValue('user-1') },
          React.createElement(
            PersonaProvider,
            null,
            React.createElement(
              Routes,
              null,
              React.createElement(Route, {
                path: '/dashboard',
                element: React.createElement(
                  React.Fragment,
                  null,
                  React.createElement(LocationProbe),
                  React.createElement(PersonalizedDashboard),
                ),
              }),
              React.createElement(Route, {
                path: '/trading',
                element: React.createElement(
                  React.Fragment,
                  null,
                  React.createElement(LocationProbe),
                  React.createElement('div', null, 'Yuki Trading Route'),
                ),
              }),
            ),
          ),
        ),
      ),
    );
  }

  it('renders Mtaa Home at /dashboard without environment query even when stored preference is amara, and does not mutate preference', async () => {
    vi.mocked(authClient.get).mockResolvedValue({
      activeSubprofile: 'amara',
      details: null,
    });

    await act(async () => {
      root.render(renderAt('/dashboard'));
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Mtaa Home');
    expect(container.textContent).not.toContain('Okedi Mock');
    expect(container.textContent).not.toContain('Amara Mock');
    expect(authClient.fetch).not.toHaveBeenCalled();
  });

  it('renders explicit /dashboard?environment=okedi over conflicting amara preference without mutating preference', async () => {
    vi.mocked(authClient.get).mockResolvedValue({
      activeSubprofile: 'amara',
      details: null,
    });

    await act(async () => {
      root.render(renderAt('/dashboard?environment=okedi'));
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Okedi Mock');
    expect(container.textContent).not.toContain('Choose an environment');
    expect(authClient.fetch).not.toHaveBeenCalled();
  });

  it('renders invalid-environment state for unknown query and does not mount Home or environment dashboard', async () => {
    vi.mocked(authClient.get).mockResolvedValue({
      activeSubprofile: 'okedi',
      details: null,
    });

    await act(async () => {
      root.render(renderAt('/dashboard?environment=bogus'));
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Unknown Environment');
    expect(container.textContent).toContain('bogus');
    expect(container.textContent).not.toContain('Okedi Mock');
    expect(container.textContent).not.toContain('Choose an environment');
  });

  it('navigates only after server-confirmed switch and stays on current route when switch fails', async () => {
    vi.mocked(authClient.get).mockResolvedValue({
      activeSubprofile: 'okedi',
      details: null,
    });

    // 1. Failed switch keeps route at /dashboard and shows error
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Switch rejected' }), { status: 500 }),
    );

    await act(async () => {
      root.render(renderAt('/dashboard'));
    });
    await flushMicrotasks();

    const switchToAmaraBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Switch to Amara'),
    );
    await act(async () => {
      switchToAmaraBtn?.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/dashboard');
    expect(container.textContent).toContain('Switch rejected');

    // 2. Confirmed switch navigates to /dashboard?environment=amara
    vi.mocked(authClient.fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ activeSubprofile: 'amara', details: null }), { status: 200 }),
    );

    await act(async () => {
      switchToAmaraBtn?.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe(
      '/dashboard?environment=amara',
    );
    expect(container.textContent).toContain('Amara Mock');
  });
});
