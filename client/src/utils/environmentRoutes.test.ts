import { describe, expect, it } from 'vitest';
import {
  buildEnvironmentUrl,
  resolveEnvironmentRoute,
} from './environmentRoutes';

describe('environmentRoutes', () => {
  it('builds canonical URLs for Home, Okedi, Yuki, and Amara', () => {
    expect(buildEnvironmentUrl('home')).toBe('/dashboard');
    expect(buildEnvironmentUrl('okedi')).toBe('/dashboard?environment=okedi');
    expect(buildEnvironmentUrl('amara')).toBe('/dashboard?environment=amara');
    expect(buildEnvironmentUrl('yuki')).toBe('/yuki-dashboard');
  });

  it('resolves /dashboard without environment query as Home', () => {
    expect(resolveEnvironmentRoute('/dashboard', '')).toEqual({ kind: 'home' });
    expect(resolveEnvironmentRoute('/dashboard', '?foo=bar')).toEqual({ kind: 'home' });
  });

  it('resolves explicit environment query values', () => {
    expect(resolveEnvironmentRoute('/dashboard', '?environment=okedi')).toEqual({
      kind: 'environment',
      environment: 'okedi',
    });
    expect(resolveEnvironmentRoute('/dashboard', '?environment=amara')).toEqual({
      kind: 'environment',
      environment: 'amara',
    });
    expect(resolveEnvironmentRoute('/dashboard', '?environment=AMARA')).toEqual({
      kind: 'environment',
      environment: 'amara',
    });
  });

  it('resolves Yuki routes regardless of query', () => {
    expect(resolveEnvironmentRoute('/yuki-dashboard', '')).toEqual({
      kind: 'environment',
      environment: 'yuki',
    });
    expect(resolveEnvironmentRoute('/trading', '')).toEqual({
      kind: 'environment',
      environment: 'yuki',
    });
    expect(resolveEnvironmentRoute('/exchange-markets', '')).toEqual({
      kind: 'environment',
      environment: 'yuki',
    });
    expect(resolveEnvironmentRoute('/builder/strat-1', '')).toEqual({
      kind: 'environment',
      environment: 'yuki',
    });
  });

  it('returns invalid for unknown or empty environment query values', () => {
    expect(resolveEnvironmentRoute('/dashboard', '?environment=unknown')).toEqual({
      kind: 'invalid',
      rawEnvironment: 'unknown',
    });
    expect(resolveEnvironmentRoute('/dashboard', '?environment=')).toEqual({
      kind: 'invalid',
      rawEnvironment: '',
    });
  });
});
