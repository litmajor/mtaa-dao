// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NotificationCenter from './NotificationCenter';

const mocks = vi.hoisted(() => ({
  useNotificationData: vi.fn(),
}));

vi.mock('@/contexts/auth-context', () => ({
  useAuth: () => ({ isAuthenticated: false }),
}));

vi.mock('../hooks/useNotifications', () => ({
  useNotifications: () => ({
    isConnected: false,
    requestNotificationPermission: vi.fn(),
  }),
  useNotificationData: mocks.useNotificationData,
}));

describe('NotificationCenter navigation trigger', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mocks.useNotificationData.mockReturnValue({
      data: { notifications: [], unreadCount: 2 },
      isLoading: false,
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('announces the notifications destination and unread count', async () => {
    const queryClient = new QueryClient();
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(NotificationCenter),
        ),
      );
      await Promise.resolve();
    });

    expect(container.querySelector('button[aria-label="Notifications, 2 unread"]')).not.toBeNull();
  });
});
