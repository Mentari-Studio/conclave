/** Meeting routes: the user controls meetings; an agent acts only in its own meeting, by its tools. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs/promises';
import { agentsRoot, createAgent, recordAgentSession } from '../../src/agents/agent-store.js';
import { createWorkspace, getWorkspace } from '../../src/agents/workspace-store.js';
import { clearMeetings, getMeeting } from '../../src/agents/meeting-store.js';
import { createMeetingActivity } from '../../src/web/meeting-activity.js';
import { createMeetingService } from '../../src/web/meeting-service.js';
import { registerMeetingRoutes } from '../../src/web/routes/meeting-routes.js';
import { getAuthUser } from '../../src/web/route-helpers.js';
import { resetConclaveHubDbForTests } from '../../src/agents/conclavehub-db.js';

let app: FastifyInstance;
const delivered: string[] = [];
const broadcastReaction = vi.fn();

beforeEach(async () => {
  await fs.rm(agentsRoot(), { recursive: true, force: true });
  resetConclaveHubDbForTests();
  clearMeetings();
  await createAgent({ id: 'ann', name: 'Ann' });
  await createAgent({ id: 'bob', name: 'Bob' });
  await createWorkspace({ name: 'Shop', caseName: 'shop', agents: ['ann', 'bob'] });
  await recordAgentSession('sess-ann-00001', { agentId: 'ann', startedAt: 1, mode: 'claude', caseName: 'shop' });
  await recordAgentSession('sess-bob-00001', { agentId: 'bob', startedAt: 1, mode: 'claude', caseName: 'shop' });
  delivered.length = 0;
  app = Fastify({ logger: false });
  app.addHook('onRequest', async (req) => {
    if (req.headers['x-test-single-owner']) return;
    req.authUser = req.headers['x-test-admin']
      ? { username: 'admin', role: 'admin' }
      : { username: 'member', role: 'user' };
  });
  registerMeetingRoutes(
    app,
    createMeetingService({
      deliver: async (_ws, a) => void delivered.push(a),
      broadcast: () => {},
      post: async () => {},
    }),
    broadcastReaction,
    createMeetingActivity({
      meeting: getMeeting,
      workspace: getWorkspace,
      session: () => undefined,
      tasks: async () => [],
      connected: ({ username, clientId }) =>
        username === 'admin' && clientId === '4b9f9771-c806-445b-a802-4acf2ad35b30',
      authorize: async ({ username }) => username === 'admin',
      send: () => {},
    })
  );
  await app.ready();
});
afterEach(() => app.close());

const say = (sid: string, body: object) =>
  app.inject({
    method: 'POST',
    url: '/api/agents/self/meeting/say',
    headers: { 'x-conclavehub-parent-session': sid },
    payload: body,
  });

describe('meeting routes', () => {
  it('uses the same single-owner identity for presence and for the signed-in profile', async () => {
    const created = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/meetings',
      payload: { topic: 'Presence', mode: 'standup', participants: ['ann'] },
    });
    const id = created.json().data.id;
    // The single-owner path leaves authUser unset, as it does on the profile route.
    const identity = getAuthUser({} as Parameters<typeof getAuthUser>[0]);
    const presence = await app.inject({
      method: 'POST',
      url: `/api/meetings/${id}/presence`,
      headers: { 'x-test-single-owner': '1' },
      payload: { clientId: 'browser-one', open: true },
    });
    expect(presence.statusCode).toBe(200);
    expect(presence.json().data.users).toEqual([
      expect.objectContaining({ id: `user:${identity.username}`, username: identity.username }),
    ]);
  });

  it('create, start, agent turn, end', async () => {
    const c = await app.inject({
      method: 'POST',
      url: '/api/workspaces/shop/meetings',
      payload: { topic: 'Plan', mode: 'standup', participants: ['ann', 'bob'] },
    });
    expect(c.statusCode).toBe(201);
    const id = c.json().data.id;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/workspaces/shop/meetings',
          payload: { topic: 'x', participants: ['ann'], channel: 'nope' },
        })
      ).statusCode
    ).toBe(400);
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/start` })).statusCode).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(delivered).toEqual(['ann']);
    expect((await say('sess-bob-00001', { text: 'early' })).statusCode).toBe(409);
    const ok = await say('sess-ann-00001', { text: 'done X' });
    expect(ok.json().data).toMatchObject({ meeting: id, state: 'running' });
    expect((await say('sess-unknown-1', { text: 'x' })).statusCode).toBe(403);
    // agents cannot drive the user controls
    const r = await app.inject({
      method: 'POST',
      url: `/api/meetings/${id}/end`,
      headers: { 'x-conclavehub-parent-session': 'sess-ann-00001' },
    });
    expect(r.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/end` })).json().data.state).toBe('ended');
    expect((await app.inject({ method: 'POST', url: `/api/meetings/${id}/bogus` })).statusCode).toBe(404);
    expect((await app.inject({ url: '/api/workspaces/shop/meetings' })).json().data).toHaveLength(1);
  });
});
