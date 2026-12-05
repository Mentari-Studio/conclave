import { describe, it, expect, beforeEach } from 'vitest';
import http from 'node:http';
import Fastify from 'fastify';
import { createAgent } from '../src/agents/agent-store.js';
import { db, putDoc, resetConclaveDbForTests } from '../src/agents/conclave-db.js';
import { createMember, resetHubForTests } from '../src/agents/hub-members.js';
import { buildHubCandidates, discoverHub } from '../src/agents/hub-discovery.js';
import { exportHubMigrationBundle, importHubMigrationBundle, purgeOldHubData } from '../src/agents/hub-migration.js';
import { readMemberConfig } from '../src/agents/member-client.js';
import { registerHubRoutes } from '../src/web/routes/hub-routes.js';

async function seedOldHub(): Promise<void> {
  await createAgent({
    id: 'architect',
    name: 'Architect',
    preferredCli: 'claude',
  });
  const now = Date.now();
  const d = db();
  d.prepare(
    `INSERT INTO workspaces (id, name, case_name, host, lead_agent, sensitive, created_at, updated_at, doc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'ws-shop',
    'Shop App',
    'shop-app',
    'local',
    'architect',
    0,
    now,
    now,
    JSON.stringify({ id: 'ws-shop', name: 'Shop App', caseName: 'shop-app', host: 'local', leadAgent: 'architect' })
  );
  d.prepare(
    `INSERT INTO messages (id, ws, channel, thread, ts, text, doc)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'msg-1',
    'ws-shop',
    'general',
    null,
    now,
    'Hello from old hub',
    JSON.stringify({ id: 'msg-1', text: 'Hello from old hub' })
  );
  d.prepare(
    `INSERT INTO meetings (id, ws, channel, state, created_at, updated_at, doc)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run('mtg-1', 'ws-shop', 'general', 'ended', now, now, JSON.stringify({ id: 'mtg-1', state: 'ended' }));
  d.prepare(
    `INSERT INTO tasks (id, case_name, state, from_agent, to_agent, dedupe_key, worker_session_id, created_at, updated_at, doc)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    'task-1',
    'shop-app',
    'done',
    'architect',
    'architect',
    'dk-1',
    null,
    now,
    now,
    JSON.stringify({ id: 'task-1' })
  );
  putDoc('org', 'global', { name: 'My Team' });
}

beforeEach(() => {
  resetHubForTests();
  resetConclaveDbForTests();
});

describe('hub-to-member migration', () => {
  it('exports hub state, imports with local workspaces rewritten to memberId, and purges old hub safely', async () => {
    await seedOldHub();
    const { bundle, localCaseNames } = await exportHubMigrationBundle();
    expect(localCaseNames).toEqual(['shop-app']);
    expect(bundle.tables.workspaces).toHaveLength(1);
    expect(bundle.tables.messages).toHaveLength(1);

    // Simulate importing into a fresh target hub
    resetConclaveDbForTests();
    const { member } = createMember('home-pc');
    const imported = await importHubMigrationBundle(bundle, member.id);
    expect(imported.workspaces).toBe(1);
    expect(imported.messages).toBe(1);
    expect(imported.meetings).toBe(1);
    expect(imported.tasks).toBe(1);
    expect(imported.docs).toBe(1);
    expect(imported.agentsWritten).toBeGreaterThanOrEqual(1);

    const wsRow = db().prepare('SELECT host, doc FROM workspaces WHERE id = ?').get('ws-shop');
    expect(wsRow?.host).toBe(member.id);
    expect(JSON.parse(String(wsRow?.doc)).host).toBe(member.id);

    // Purging old hub removes hub rows while keeping member-config intact
    putDoc('member-config', 'global', {
      hubUrl: 'https://cloud.example',
      token: 'amm_test',
      clis: ['claude'],
      cases: ['shop-app'],
    });
    const purged = await purgeOldHubData();
    expect(purged.workspaces).toBe(1);
    expect(purged.messages).toBe(1);
    expect(db().prepare('SELECT COUNT(*) AS n FROM workspaces').get()?.n).toBe(0);
    expect((await readMemberConfig())?.hubUrl).toBe('https://cloud.example');
  });

  it('converts hub to member over HTTP only after verified ACK and aborts safely on auth failure', async () => {
    await seedOldHub();

    // Mock new Cloud Hub receiving /api/hub/m/migrate on an ephemeral port
    let receivedPayload: unknown = null;
    const remoteHub = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/api/hub/m/migrate' && req.method === 'POST') {
          if (req.headers.authorization !== 'Bearer amm_valid_token') {
            res.writeHead(401, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Member token refused' }));
            return;
          }
          receivedPayload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              success: true,
              data: { memberId: 'mem-cloud-1', imported: { workspaces: 1, messages: 1, agentsWritten: 2 } },
            })
          );
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => remoteHub.listen(0, '127.0.0.1', resolve));
    const port = (remoteHub.address() as { port: number }).port;
    const remoteUrl = `http://127.0.0.1:${port}`;

    const app = Fastify();
    registerHubRoutes(app);

    try {
      // 1. Wrong token -> fails safely, local hub data remains untouched
      const badRes = await app.inject({
        method: 'POST',
        url: '/api/member/convert-from-hub',
        payload: { hubUrl: remoteUrl, token: 'amm_wrong', removeOldData: true },
      });
      expect(badRes.statusCode).toBe(403);
      expect(db().prepare('SELECT COUNT(*) AS n FROM workspaces').get()?.n).toBe(1);
      expect(await readMemberConfig()).toBeUndefined();

      // 2. Valid token -> syncs, configures member mode with auto-detected local cases, and purges old hub data
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/member/convert-from-hub',
        payload: { hubUrl: remoteUrl, token: 'amm_valid_token', clis: ['claude'], removeOldData: true },
      });
      expect(okRes.statusCode).toBe(200);
      const body = okRes.json();
      expect(body.success).toBe(true);
      expect(body.data.memberId).toBe('mem-cloud-1');
      expect(body.data.removedOldData).toBe(true);
      expect(receivedPayload).toBeTruthy();

      const cfg = await readMemberConfig();
      expect(cfg?.hubUrl).toBe(remoteUrl);
      expect(cfg?.cases).toEqual(['shop-app']);
      expect(db().prepare('SELECT COUNT(*) AS n FROM workspaces').get()?.n).toBe(0);
      expect(db().prepare('SELECT COUNT(*) AS n FROM messages').get()?.n).toBe(0);
    } finally {
      await app.close();
      await new Promise<void>((resolve) => remoteHub.close(() => resolve()));
    }
  });

  it('auto-discovers hub on default ports or custom port and returns firewall/port hint when unreachable', async () => {
    expect(buildHubCandidates('192.168.1.50')).toEqual([
      'http://192.168.1.50:3155',
      'https://192.168.1.50:3155',
      'http://192.168.1.50:3000',
      'https://192.168.1.50',
      'http://192.168.1.50',
    ]);
    expect(buildHubCandidates('192.168.1.50', 4444)).toEqual(['http://192.168.1.50:4444', 'https://192.168.1.50:4444']);
    expect(buildHubCandidates('myhub.conclave.cloud')[0]).toBe('https://myhub.conclave.cloud');

    // Spin up a real hub endpoint on an ephemeral port and discover it using bare IP + custom port
    const server = http.createServer((req, res) => {
      if (req.url === '/api/hub/m/hello' && req.method === 'POST') {
        if (req.headers.authorization === 'Bearer amm_ok') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: true, data: { memberId: 'm-1', estop: false } }));
        } else {
          res.writeHead(401, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ success: false, errorCode: 'UNAUTHORIZED', error: 'Member token refused' }));
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;

    const app = Fastify();
    registerHubRoutes(app);

    try {
      const okProbe = await app.inject({
        method: 'POST',
        url: '/api/member/discover',
        payload: { address: '127.0.0.1', port, token: 'amm_ok' },
      });
      expect(okProbe.statusCode).toBe(200);
      expect(okProbe.json().data).toMatchObject({
        found: true,
        hubUrl: `http://127.0.0.1:${port}`,
        tokenValid: true,
      });

      const badPort = await discoverHub({ address: '127.0.0.1', port: 1 }, { timeoutMs: 300 });
      expect(badPort.found).toBe(false);
      expect(badPort.hint).toMatch(/custom port|firewall/i);
    } finally {
      await app.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
