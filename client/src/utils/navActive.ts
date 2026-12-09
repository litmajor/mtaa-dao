/**
 * Route-matching helpers shared by GlobalNav and MobileNav.
 *
 * Matching is segment-aware: "/wallet" matches "/wallet" and "/wallet/batch-transfer"
 * but NOT "/wallet-setup", so sibling routes sharing a prefix don't light up the wrong item.
 */

function normalize(path: string): string {
  if (!path) return '/';
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path;
  return trimmed || '/';
}

/** True when `pathname` equals `target` or is nested beneath it. */
export function isRouteActive(pathname: string, target: string, options: { exact?: boolean } = {}): boolean {
  const current = normalize(pathname);
  const base = normalize(target.split(/[?#]/)[0]);
  if (current === base) return true;
  if (options.exact || base === '/') return false;
  return current.startsWith(`${base}/`);
}

/** True when `pathname` is active for any of the given targets. */
export function isAnyRouteActive(pathname: string, targets: readonly string[]): boolean {
  return targets.some((target) => isRouteActive(pathname, target));
}
