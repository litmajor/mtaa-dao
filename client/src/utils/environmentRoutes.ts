import type { SubprofileType } from '@/contexts/persona-context';

export type MtaaEnvironment = SubprofileType;
export type MtaaDestination = 'home' | MtaaEnvironment;

export type ResolvedEnvironmentRoute =
  | { kind: 'home' }
  | { kind: 'environment'; environment: MtaaEnvironment }
  | { kind: 'invalid'; rawEnvironment: string };

const YUKI_ROUTE_PREFIXES = [
  '/yuki-dashboard',
  '/trading',
  '/exchange-markets',
  '/defi-dex',
  '/builder',
  '/strategy',
] as const;

export function isSupportedEnvironment(value: string): value is MtaaEnvironment {
  return value === 'okedi' || value === 'yuki' || value === 'amara';
}

export function buildEnvironmentUrl(destination: MtaaDestination): string {
  switch (destination) {
    case 'home':
      return '/dashboard';
    case 'okedi':
      return '/dashboard?environment=okedi';
    case 'amara':
      return '/dashboard?environment=amara';
    case 'yuki':
      return '/yuki-dashboard';
  }
}

export function resolveEnvironmentRoute(
  pathname: string,
  search = '',
): ResolvedEnvironmentRoute {
  if (
    YUKI_ROUTE_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    return { kind: 'environment', environment: 'yuki' };
  }

  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  if (!params.has('environment')) {
    return { kind: 'home' };
  }

  const raw = params.get('environment') ?? '';
  const normalized = raw.trim().toLowerCase();
  if (isSupportedEnvironment(normalized)) {
    return { kind: 'environment', environment: normalized };
  }

  return { kind: 'invalid', rawEnvironment: raw };
}
