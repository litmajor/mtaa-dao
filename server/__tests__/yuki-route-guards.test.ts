import { describe, it, expect, vi } from 'vitest';
import { join } from 'path';

// The shared test setup mocks 'fs'; this test must read the real source files.
const { readFileSync, readdirSync } = await vi.importActual<typeof import('fs')>('fs');

/**
 * Static regression guard: every state-changing (POST/PUT/PATCH/DELETE) route under
 * routes/v1/yuki must sit behind an auth guard, either on the route itself or via a
 * preceding router.use(...). Read-only compute endpoints are listed explicitly.
 * Adding a new unguarded state-changing route fails this test.
 */
const DIR = join(__dirname, '../routes/v1/yuki');
const AUTH = /\b(isAuthenticated|authenticateToken|authenticate|requireAuth|requireRole|requireDAORole|requireAdmin)\b/;

// Pure computation / preview endpoints that spend nothing and write nothing.
const READ_ONLY_POST = new Set([
  'execute.ts POST /swap/preview',
  'execute.ts POST /bridge/preview',
  'intelligence.ts POST /funding-prediction',
  'intelligence.ts POST /liquidation-risk',
  'intelligence.ts POST /amm/sandwich-risk',
]);

function unguarded(): string[] {
  const out: string[] = [];
  for (const f of readdirSync(DIR).filter((n) => n.endsWith('.ts') && n !== 'index.ts')) {
    const s = readFileSync(join(DIR, f), 'utf8');
    const uses = [...s.matchAll(/router\.use\([^;]*?\);/gs)].filter((m) => AUTH.test(m[0])).map((m) => m.index!);
    const re = /router\.(post|put|patch|delete)\(\s*(['"`])([^'"`]*)\2([^{]*?)(?:async\s*)?\(\s*(?:req|_req)/gs;
    for (const m of s.matchAll(re)) {
      const guarded = AUTH.test(m[4]) || uses.some((u) => u < m.index!);
      const key = `${f} ${m[1].toUpperCase()} ${m[3]}`;
      if (!guarded && !READ_ONLY_POST.has(key)) out.push(key);
    }
  }
  return out;
}

describe('yuki route guards', () => {
  it('has no unguarded state-changing routes', () => {
    expect(unguarded()).toEqual([]);
  });

  it('scans a meaningful number of routes (detects a broken regex)', () => {
    let n = 0;
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.ts'))) {
      n += (readFileSync(join(DIR, f), 'utf8').match(/router\.(post|put|patch|delete)\(/g) || []).length;
    }
    expect(n).toBeGreaterThan(40);
  });
});
