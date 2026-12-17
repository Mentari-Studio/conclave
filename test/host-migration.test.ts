import { describe, it, expect, beforeEach } from 'vitest';
import http from 'node:http';
import Fastify from 'fastify';
import { createAgent } from '../src/agents/agent-store.js';
import { db, putDoc, resetConclaveHubDbForTests } from '../src/agents/conclavehub-db.js';
import { createMember, resetHostForTests } from '../src/agents/host-members.js';
import { buildHostCandidates, discoverHost } from '../src/agents/host-discovery.js';
import { createMemberClient, readMemberConfig, writeMemberConfig } from '../src/agents/member-client.js';
import { registerHostRoutes } from '../src/web/routes/host-routes.js';

async function seedOldHost(): Promise<void> {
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
    'Hello from old host',
    JSON.stringify({ id: 'msg-1', text: 'Hello from old host' })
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
  resetHostForTests();
  resetConclaveHubDbForTests();
});

describe('host-to-member migration', () => {
  it('refuses both sides of a host transfer in Community Edition and leaves local data alone', async () => {
    await seedOldHost();
    const app = Fastify();
    registerHostRoutes(app);
    try {
      const send = await app.inject({
        method: 'POST',
        url: '/api/member/convert-from-host',
        payload: { hostUrl: 'http://127.0.0.1:9', token: 'amm_x', removeOldData: true },
      });
      expect(send.statusCode).toBe(403);
      expect(send.json().error).toMatch(/ConclaveHub Pro/);
      expect(db().prepare('SELECT COUNT(*) AS n FROM workspaces').get()?.n).toBe(1);
      expect(await readMemberConfig()).toBeUndefined();

      const { token } = createMember('home-pc');
      const receive = await app.inject({
        method: 'POST',
        url: '/api/host/m/migrate',
        headers: { authorization: `Bearer ${token}` },
        payload: { version: 2 },
      });
      expect(receive.statusCode).toBe(403);

      const exportForMember = await app.inject({
        method: 'POST',
        url: '/api/host/m/export-bundle',
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(exportForMember.statusCode).toBe(403);

      await writeMemberConfig({ hostUrl: 'http://127.0.0.1:9', token: 'amm_membertok', clis: [], cases: [] });
      const promote = await app.inject({
        method: 'POST',
        url: '/api/member/promote-to-host',
        payload: { newHostUrl: 'http://127.0.0.1:3155' },
      });
      expect(promote.statusCode).toBe(403);
      await writeMemberConfig({ hostUrl: '' });
    } finally {
      await app.close();
    }
  });

  it('follows host redirect automatically when hello returns migratedTo with a reissued token', async () => {
    await writeMemberConfig({
      hostUrl: 'http://old-host.local:3155',
      token: 'amm_oldtoken123456',
      clis: ['claude'],
      cases: ['shop-app'],
    });
    const fetchMock: typeof fetch = async (url) => {
      expect(String(url)).toBe('http://old-host.local:3155/api/host/m/hello');
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            memberId: 'mb-old11111',
            estop: false,
            migratedTo: {
              hostUrl: 'http://new-host.local:3155',
              token: 'amm_reissuedtoken999',
            },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };
    const client = createMemberClient({
      fetch: fetchMock,
      local: async () => ({ status: 200 }),
      localEstop: () => false,
      sessionAlive: () => false,
      sessionOutput: () => '',
    });
    const nextWait = await client.round();
    expect(nextWait).toBe(0);
    const updated = await readMemberConfig();
    expect(updated).toEqual({
      hostUrl: 'http://new-host.local:3155',
      token: 'amm_reissuedtoken999',
      clis: ['claude'],
      cases: ['shop-app'],
    });
  });

  it('auto-discovers host on default ports or custom port and returns firewall/port hint when unreachable', async () => {
    expect(buildHostCandidates('192.168.1.50')).toEqual([
      'http://192.168.1.50:3155',
      'https://192.168.1.50:3155',
      'http://192.168.1.50:3000',
      'https://192.168.1.50',
      'http://192.168.1.50',
    ]);
    expect(buildHostCandidates('192.168.1.50', 4444)).toEqual([
      'http://192.168.1.50:4444',
      'https://192.168.1.50:4444',
    ]);
    expect(buildHostCandidates('myhost.conclavehub.com')[0]).toBe('https://myhost.conclavehub.com');

    // Spin up a real host endpoint on an ephemeral port and discover it using bare IP + custom port
    const server = http.createServer((req, res) => {
      if (req.url === '/api/host/m/hello' && req.method === 'POST') {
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
    registerHostRoutes(app);

    try {
      const okProbe = await app.inject({
        method: 'POST',
        url: '/api/member/discover',
        payload: { address: '127.0.0.1', port, token: 'amm_ok' },
      });
      expect(okProbe.statusCode).toBe(200);
      expect(okProbe.json().data).toMatchObject({
        found: true,
        hostUrl: `http://127.0.0.1:${port}`,
        tokenValid: true,
      });

      const badPort = await discoverHost({ address: '127.0.0.1', port: 1 }, { timeoutMs: 300 });
      expect(badPort.found).toBe(false);
      expect(badPort.hint).toMatch(/custom port|firewall/i);
    } finally {
      await app.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
