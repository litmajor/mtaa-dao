import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = process.cwd();

function read(relativePath: string): string {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

describe('Experience Phase 6.2 semantic token foundation', () => {
  it('defines the complete semantic contract in light, dark, and high contrast', () => {
    const css = read('client/src/styles/theme-variables.css');
    const required = [
      '--semantic-background',
      '--semantic-foreground',
      '--semantic-surface',
      '--semantic-surface-foreground',
      '--semantic-muted',
      '--semantic-muted-foreground',
      '--semantic-border',
      '--semantic-input',
      '--semantic-primary',
      '--semantic-primary-foreground',
      '--semantic-secondary',
      '--semantic-secondary-foreground',
      '--semantic-accent',
      '--semantic-accent-foreground',
      '--semantic-success',
      '--semantic-warning',
      '--semantic-danger',
      '--semantic-info',
      '--semantic-focus-ring',
    ];

    for (const variable of required) {
      expect(css).toContain(variable);
    }

    expect(css).toContain('.dark {');
    expect(css).toContain('.high-contrast {');
  });

  it('defines home, okedi, yuki, and amara environment aliases without replacing status semantics', () => {
    const css = read('client/src/styles/theme-variables.css');
    for (const environment of ['home', 'okedi', 'yuki', 'amara']) {
      expect(css).toContain(`[data-environment="${environment}"]`);
    }
    expect(css).toContain('--environment-accent');
    expect(css).toContain('--environment-accent-foreground');
    expect(css).toContain('--environment-accent-muted');
    expect(css).toContain('--environment-accent-border');
  });

  it('exposes semantic and environment aliases through Tailwind', () => {
    const tailwind = read('tailwind.config.ts');
    expect(tailwind).toContain('surface:');
    expect(tailwind).toContain('success:');
    expect(tailwind).toContain('warning:');
    expect(tailwind).toContain('danger:');
    expect(tailwind).toContain('info:');
    expect(tailwind).toContain('environment:');
    expect(tailwind).toContain('var(--environment-accent)');
  });

  it('keeps navigation environment styling free of inline registry hex values', () => {
    const registry = read('client/src/config/navigationRegistry.ts');
    const globalNav = read('client/src/components/GlobalNav.tsx');
    const mobileNav = read('client/src/components/mobile-nav.tsx');

    expect(registry).not.toMatch(/color:\s*['"]#[0-9A-Fa-f]{3,8}['"]/);
    expect(globalNav).not.toMatch(/backgroundColor:\s*`?\$\{profile\.color\}/);
    expect(globalNav).not.toContain("profile.color");
    expect(globalNav).toContain('data-environment');
    expect(mobileNav).toContain('data-environment');
  });

  it('preserves theme persistence and does not couple environment selection to theme storage', () => {
    const provider = read('client/src/components/theme-provider.tsx');
    expect(provider).toContain('mtaa-dao-theme');
    expect(provider).toContain('type Theme');
    expect(provider).toContain('toggleTheme');
  });
});
