// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FinancialContext, FinancialFreshness } from './financial-context';
import {
  EmptyState,
  ErrorState,
  GatedState,
  LoadingState,
  PartialState,
  StaleState,
  StatusBadge,
  SuccessState,
  UnauthorizedState,
} from './fintech-states';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('FinancialContext', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('shows explicit scope, currency, custody, source, and projected state', () => {
    act(() => root.render(React.createElement(FinancialContext, {
      scope: 'linked-exchange',
      currency: 'USD',
      custody: 'Exchange account',
      source: 'CCXT',
      asOf: '2026-12-23T10:00:00.000Z',
    })));

    expect(container.textContent).toContain('Linked exchange');
    expect(container.textContent).toContain('Currency: USD');
    expect(container.textContent).toContain('Custody: Exchange account');
    expect(container.textContent).toContain('Source: CCXT');
  });

  it('omits missing source and currency instead of inventing them', () => {
    act(() => root.render(React.createElement(FinancialContext, {
      scope: 'personal-wallet',
    })));
    expect(container.textContent).toContain('Personal wallet');
    expect(container.textContent).not.toContain('Currency:');
    expect(container.textContent).not.toContain('Source:');
  });

  it('distinguishes forecast, stale, and missing freshness', () => {
    act(() => root.render(React.createElement(FinancialContext, {
      scope: 'forecast',
      currency: 'USD',
      stale: true,
    })));
    expect(container.textContent).toContain('Projected / estimated');
    expect(container.textContent).toContain('Estimated / projected');
    expect(container.textContent).toContain('Stale');
    expect(container.textContent).toContain('Timestamp unavailable');

    act(() => root.render(React.createElement(FinancialFreshness, { unavailable: true })));
    expect(container.textContent).toContain('Freshness unavailable');

    act(() => root.render(React.createElement(FinancialFreshness, { stale: true })));
    expect(container.textContent).toContain('Stale');
  });
});

describe('Operational states', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('renders loading, empty, partial, stale, success, and gated states', () => {
    act(() => root.render(React.createElement(LoadingState, { label: 'Loading portfolio' })));
    expect(container.textContent).toContain('Loading portfolio');

    act(() => root.render(React.createElement(EmptyState, { title: 'No transactions', description: 'Nothing recorded' })));
    expect(container.textContent).toContain('No transactions');

    act(() => root.render(React.createElement(PartialState, { title: 'Partial data', message: 'One source failed' })));
    expect(container.textContent).toContain('Partial data');
    expect(container.textContent).toContain('One source failed');

    act(() => root.render(React.createElement(StaleState, { message: 'Last synced yesterday' })));
    expect(container.textContent).toContain('Stale data');

    act(() => root.render(React.createElement(SuccessState, { title: 'Confirmed', message: 'Transfer settled' })));
    expect(container.textContent).toContain('Confirmed');

    act(() => root.render(React.createElement(GatedState, { title: 'Feature gated', message: 'Enable Advanced Mode' })));
    expect(container.querySelector('[role="region"][aria-label="Feature gated"]')).not.toBeNull();
  });

  it('distinguishes empty, pending, and unknown status values', () => {
    act(() => root.render(React.createElement(StatusBadge, { status: '' })));
    expect(container.textContent).toContain('Unknown');
    expect(container.querySelector('[aria-label="Status: Unknown"]')).not.toBeNull();

    act(() => root.render(React.createElement(StatusBadge, { status: 'pending' })));
    expect(container.textContent).toContain('Pending');
    expect(container.querySelector('[aria-label="Status: Pending"]')).not.toBeNull();

    act(() => root.render(React.createElement(StatusBadge, { status: 'mystery-state' })));
    expect(container.textContent).toContain('mystery-state');
  });

  it('keeps error and unauthorized states as alerts and preserves retry action', () => {
    const retry = vi.fn();
    act(() => root.render(React.createElement(ErrorState, {
      title: 'Request failed',
      message: 'Could not load',
      onRetry: retry,
    })));
    const retryButton = container.querySelector<HTMLButtonElement>('button');
    act(() => retryButton?.click());
    expect(retry).toHaveBeenCalledOnce();

    act(() => root.render(React.createElement(UnauthorizedState, {
      title: 'Permission denied',
      message: 'Not allowed',
    })));
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Permission denied');
  });
});
