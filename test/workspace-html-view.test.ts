/** Live Room Preview: POST /api/workspaces/:id/html-view admits only HTML inside the workspace's case folder. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { registerHtmlViewRoutes } from '../src/web/routes/html-view-routes.js';
import { CASES_DIR } from '../src/web/route-helpers.js';
import { agentsRoot, createAgent } from '../src/agents/agent-store.js';
import { createWorkspace, type Workspace } from '../src/agents/workspace-store.js';
import { resetConclaveHubDbForTests } from '../src/agents/conclavehub-db.js';

let app: FastifyInstance;
let ws: Workspace;
let outside: string;
const caseDir = join(CASES_DIR, 'preview-shop');

beforeAll(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveHubDbForTests();
  await createAgent({ id: 'mira', name: 'Mira' });
  ws = await createWorkspace({ name: 'Shop', caseName: 'preview-shop', lead: 'mira', agents: [] });
  await fs.mkdir(join(caseDir, 'site'), { recursive: true });
  await fs.mkdir(join(caseDir, '.hidden'), { recursive: true });
  await fs.writeFile(join(caseDir, 'site', 'index.html'), '<h1>Kopi</h1>');
  await fs.writeFile(join(caseDir, 'site', 'notes.txt'), 'x');
  await fs.writeFile(join(caseDir, '.hidden', 'page.html'), '<h1>no</h1>');
  outside = await fs.mkdtemp(join(tmpdir(), 'preview-out-'));
  await fs.writeFile(join(outside, 'evil.html'), '<h1>out</h1>');
  await fs.symlink(join(outside, 'evil.html'), join(caseDir, 'site', 'link.html'));
  app = Fastify();
  registerHtmlViewRoutes(app, {} as never);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await fs.rm(caseDir, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

const open = (path: string, id = ws.id) =>
  app.inject({ method: 'POST', url: `/api/workspaces/${id}/html-view`, payload: { path } });

describe('workspace html-view (Live Room Preview)', () => {
  it('mints a page for an HTML file in the case folder, by absolute or case-relative path', async () => {
    for (const path of [join(caseDir, 'site', 'index.html'), 'site/index.html']) {
      const r = await open(path);
      expect(r.statusCode).toBe(200);
      const url = r.json().data.url as string;
      expect(url).toMatch(/^\/html-view\/[^/]+\/index\.html$/);
      const page = await app.inject({ method: 'GET', url });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-security-policy']).toMatch(/sandbox/);
      expect(page.headers['content-security-policy']).not.toMatch(/allow-same-origin/);
    }
  });

  it('refuses files outside the case, symlinks out of it, hidden folders, non-HTML and unknown workspaces', async () => {
    expect((await open(join(outside, 'evil.html'))).statusCode).toBe(403);
    expect((await open('site/link.html')).statusCode).toBe(403);
    expect((await open('../preview-shop/../../etc/hosts.html')).statusCode).toBe(404);
    expect((await open('.hidden/page.html')).statusCode).toBe(403);
    expect((await open('site/notes.txt')).statusCode).toBe(400);
    expect((await open('site/missing.html')).statusCode).toBe(404);
    expect((await open('site/index.html', 'ws-nope')).statusCode).toBe(404);
  });
});
