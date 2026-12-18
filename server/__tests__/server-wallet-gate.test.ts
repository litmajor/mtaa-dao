import { describe, it, expect, vi, afterEach } from 'vitest';
import { join } from 'path';
import { serverWalletExecutionGate } from '../middleware/serverWalletExecution';

// The shared test setup mocks 'fs'; read the real source files.
const { readFileSync, readdirSync } = await vi.importActual<typeof import('fs')>('fs');

const res = () => { const r: any = { statusCode: 0, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: any) => { r.body = b; return r; }; return r; };

describe('serverWalletExecutionGate', () => {
  afterEach(() => { delete process.env.SERVER_WALLET_EXECUTION_ENABLED; });

  it('is closed by default', () => {
    const r = res(); const next = vi.fn();
    serverWalletExecutionGate({} as any, r, next);
    expect(r.statusCode).toBe(403);
    expect(r.body.code).toBe('ROUTE_DISABLED');
    expect(next).not.toHaveBeenCalled();
  });

  it('stays closed for anything but the exact value true', () => {
    for (const v of ['1', 'TRUE', 'yes', '']) {
      process.env.SERVER_WALLET_EXECUTION_ENABLED = v;
      const r = res(); const next = vi.fn();
      serverWalletExecutionGate({} as any, r, next);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('opens only on an explicit operator opt-in', () => {
    process.env.SERVER_WALLET_EXECUTION_ENABLED = 'true';
    const next = vi.fn();
    serverWalletExecutionGate({} as any, res(), next);
    expect(next).toHaveBeenCalledOnce();
  });
});

describe('every route that spends from a platform wallet is gated', () => {
  const DIR = join(__dirname, '../routes/v1/yuki');
  const SPEND = /(bridgeIntegration\.initiate\(|crossChainService\.initiateTransfer\(|crossChainSwapService\.executeSwap\(|dexService\.executeSwap\(|dexService\.executeMultipleSwaps\()/;

  function ungated(): string[] {
    const out: string[] = [];
    for (const f of readdirSync(DIR).filter((n) => n.endsWith('.ts') && n !== 'index.ts')) {
      const s = readFileSync(join(DIR, f), 'utf8');
      const starts = [...s.matchAll(/router\.(get|post|put|patch|delete)\(/g)].map((m) => m.index!);
      starts.forEach((st, i) => {
        const block = s.slice(st, starts[i + 1] ?? s.length);
        if (SPEND.test(block) && !/serverWalletExecutionGate|executionDisabled/.test(block)) {
          out.push(`${f}: ${block.slice(0, 60).replace(/\s+/g, ' ')}`);
        }
      });
    }
    return out;
  }

  it('finds no ungated executor call', () => expect(ungated()).toEqual([]));

  it('actually scans the spending routes (detects a broken scanner)', () => {
    let n = 0;
    for (const f of readdirSync(DIR).filter((x) => x.endsWith('.ts'))) {
      const s = readFileSync(join(DIR, f), 'utf8');
      n += (s.match(/serverWalletExecutionGate|executionDisabled/g) || []).length;
    }
    expect(n).toBeGreaterThanOrEqual(6);
  });
});
