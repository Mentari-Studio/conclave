import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '..');

describe('frontend public asset tooling', () => {
  it('exposes a public asset check script', () => {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };

    expect(pkg.scripts?.['check:public-assets']).toContain('scripts/check-public-assets.mjs');
  });

  it('keeps unified Conclave shells and scripts free of literal NUL bytes', () => {
    for (const rel of [
      'src/web/public/conclave/index.html',
      'src/web/public/conclave/terminal.html',
      'src/web/public/conclave/terminal.js',
      'src/web/public/conclave/app.js',
      'src/web/public/conclave/v2-panels.js',
    ]) {
      const buf = readFileSync(resolve(repoRoot, rel));
      expect(buf.includes(0), rel).toBe(false);
    }
  });

  it('runs the public asset check script', () => {
    expect(() => {
      execFileSync('npm', ['run', 'check:public-assets', '--silent'], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
    }).not.toThrow();
  });
});
