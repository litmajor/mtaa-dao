// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Money } from './money';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

describe('Money', () => {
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

  function renderMoney(props: React.ComponentProps<typeof Money>) {
    act(() => root.render(React.createElement(Money, props)));
  }

  it('renders genuine positive, negative, and zero values', () => {
    renderMoney({ amount: 1250, currency: 'USD' });
    expect(container.textContent).toContain('$1,250.00');

    renderMoney({ amount: -42.5, currency: 'USD' });
    expect(container.textContent).toContain('-$42.50');

    renderMoney({ amount: 0, currency: 'cUSD' });
    expect(container.textContent).toContain('0.0000 cUSD');
  });

  it('does not turn null, undefined, blank, or invalid strings into zero', () => {
    renderMoney({ amount: null, currency: 'USD' });
    expect(container.textContent).toContain('Unavailable');

    renderMoney({ amount: undefined, currency: 'USD' });
    expect(container.textContent).toContain('Unavailable');

    renderMoney({ amount: '', currency: 'KES' });
    expect(container.textContent).toContain('Unavailable');

    renderMoney({ amount: 'not-a-number', currency: 'KES' });
    expect(container.textContent).toContain('Unavailable');
  });

  it('rejects NaN and positive and negative Infinity', () => {
    renderMoney({ amount: Number.NaN, currency: 'USD' });
    expect(container.textContent).toContain('Unavailable');

    renderMoney({ amount: Number.POSITIVE_INFINITY, currency: 'USD' });
    expect(container.textContent).toContain('Unavailable');

    renderMoney({ amount: Number.NEGATIVE_INFINITY, currency: 'USD' });
    expect(container.textContent).toContain('Unavailable');
  });

  it('preserves supported currency formatting and caller precision', () => {
    renderMoney({ amount: '1234.5', currency: 'KES' });
    expect(container.textContent).toContain('KES 1,234.50');

    renderMoney({ amount: 1.23456, currency: 'ETH', decimals: 6 });
    expect(container.textContent).toContain('1.234560 ETH');

    renderMoney({ amount: 10 });
    expect(container.textContent).toContain('Unavailable');
  });

  it('preserves hidden-value privacy behavior', () => {
    renderMoney({ amount: 1250, currency: 'USD', hidden: true });
    const hidden = container.querySelector('[aria-label="Hidden financial value"]');
    expect(hidden?.textContent).toContain('••••••');
    expect(hidden?.textContent).toContain('USD');
  });

  it('renders genuine zero with missing currency as unavailable', () => {
    renderMoney({ amount: 0 });
    expect(container.textContent).toContain('Unavailable');
  });
});
