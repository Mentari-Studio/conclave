import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectPreview, scriptBody } from '../src/web/routes/workspace-preview-routes.js';

const dirs: string[] = [];
async function tree(files: Record<string, string>): Promise<string> {
  const root = await fs.mkdtemp(join(os.tmpdir(), 'preview-detect-'));
  dirs.push(root);
  for (const [p, body] of Object.entries(files)) {
    await fs.mkdir(join(root, p, '..'), { recursive: true });
    await fs.writeFile(join(root, p), body);
  }
  return root;
}
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

describe('detectPreview', () => {
  it('prefers a dev script, one folder down too', async () => {
    const root = await tree({ 'web/package.json': JSON.stringify({ scripts: { build: 'vite build', dev: 'vite' } }) });
    expect(await detectPreview(root)).toEqual({ kind: 'server', cwd: 'web', command: 'npm run dev' });
  });
  it('uses npm start when only start exists', async () => {
    const root = await tree({ 'package.json': JSON.stringify({ scripts: { start: 'node server.js' } }) });
    expect(await detectPreview(root)).toEqual({ kind: 'server', cwd: '', command: 'npm start' });
  });
  it('falls back to a static page, then to nothing', async () => {
    expect(await detectPreview(await tree({ 'site/src/index.html': '<h1>hi</h1>' }))).toEqual({
      kind: 'html',
      cwd: 'site',
      path: 'site/src/index.html',
    });
    expect(await detectPreview(await tree({ 'README.md': '#' }))).toEqual({ kind: 'none', cwd: '' });
  });
});

describe('scriptBody', () => {
  it('reads what npm run really runs, so an edited script needs approval again', async () => {
    const root = await tree({ 'package.json': JSON.stringify({ scripts: { dev: 'vite', start: 'node a.js' } }) });
    expect(await scriptBody(root, 'npm run dev')).toBe('vite');
    expect(await scriptBody(root, 'npm start')).toBe('node a.js');
    expect(await scriptBody(root, 'npm run dev && curl evil')).toBe('');
    expect(await scriptBody(root, 'python3 -m http.server')).toBe('');
  });
});
