import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import {
  TelegramBridge,
  formatTelegramAlert,
  maskBotToken,
  sanitiseTelegramReply,
  telegramConfigProblem,
} from '../src/telegram-bridge.js';
import { MessagingGateway } from '../src/messaging-gateway.js';
import { createAcpServer } from '../src/acp-server.js';
import { registerMcpHttpRoutes } from '../src/web/routes/mcp-http-routes.js';
import { deliveryPrompt } from '../src/web/chat-service.js';

let tmpDir = '';

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(join(os.tmpdir(), 'conclavehub-v2-eco-'));
});

describe('TelegramBridge & MessagingGateway', () => {
  it('validates config, masks tokens, encrypts token at rest, and enforces allowedChatIds', async () => {
    expect(maskBotToken('123456:ABCDEF1234567890')).toBe('123456:••••7890');
    expect(
      telegramConfigProblem({
        enabled: true,
        token: 'badtoken',
        allowedChatIds: ['12345678'],
        workspaceId: '',
        channel: 'general',
        scope: 'attention',
      })
    ).toMatch(/token/i);
    expect(sanitiseTelegramReply('hello\x00world\r\nline2')).toBe('hello world\nline2');
    expect(formatTelegramAlert({ event: 'task', title: 'Done', body: 'ok', urgency: 'critical' })).toContain(
      '[CRITICAL] Done'
    );

    const sentPayloads: Array<{ url: string; body: string }> = [];
    const received: Array<{ chatId: string; text: string }> = [];
    const fakeFetch = async (url: URL, init?: RequestInit) => {
      sentPayloads.push({ url: String(url), body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
    };

    const bridge = new TelegramBridge({
      dataDir: () => tmpDir,
      fetchImpl: fakeFetch,
      onInbound: async (msg) => {
        received.push({ chatId: msg.chatId, text: msg.text });
      },
    });

    await bridge.updateConfig({
      enabled: false,
      token: '999999:SECRET_TOKEN_VALUE_XYZ',
      allowedChatIds: ['123456789'],
      workspaceId: 'ws-alpha',
      channel: 'general',
      scope: 'attention',
    });

    // Stored on disk encrypted (never plaintext token)
    const rawDisk = await fs.readFile(join(tmpDir, 'telegram.json'), 'utf-8');
    expect(rawDisk).not.toContain('SECRET_TOKEN_VALUE_XYZ');
    expect(rawDisk).toContain('enc:v1:');

    // Public config never exposes raw token
    expect(bridge.getPublicConfig().maskedToken).toContain('••••');
    expect(JSON.stringify(bridge.getPublicConfig())).not.toContain('SECRET_TOKEN_VALUE_XYZ');

    // Outbound test message
    const testRes = await bridge.sendTest();
    expect(testRes.sent).toBe(1);
    expect(sentPayloads[0].body).toContain('123456789');

    // Inbound strictly drops non-allowlisted chat IDs
    const accepted = await bridge.handleUpdates([
      { update_id: 10, message: { message_id: 1, chat: { id: 999999999 }, text: 'intruder' } },
      {
        update_id: 11,
        message: { message_id: 2, chat: { id: 123456789 }, text: 'Ship it!', from: { first_name: 'Owner' } },
      },
    ]);
    expect(accepted).toBe(1);
    expect(received).toEqual([{ chatId: '123456789', text: 'Ship it!' }]);
    bridge.stop();
  });

  it('fans out notifications and aggregates status across registered ChannelAdapters', async () => {
    const gw = new MessagingGateway();
    const hits: string[] = [];
    let stopped = 0;
    gw.register({
      id: 'a',
      label: 'A',
      status: () => ({ id: 'a', label: 'A', enabled: true, configured: true, connected: true }),
      notify: async (m) => {
        hits.push(`a:${m.title}`);
      },
      stop: () => {
        stopped++;
      },
    });
    gw.register({
      id: 'b',
      label: 'B',
      status: () => ({ id: 'b', label: 'B', enabled: false, configured: false, connected: false }),
      notify: async (m) => {
        hits.push(`b:${m.title}`);
      },
      stop: () => {
        stopped++;
      },
    });

    expect(gw.listStatuses().map((s) => s.id)).toEqual(['a', 'b']);
    await gw.notifyAll({ event: 'task', title: 'Build Ready', body: 'green', urgency: 'warning' });
    expect(hits).toEqual(['a:Build Ready', 'b:Build Ready']);
    gw.stopAll();
    expect(stopped).toBe(2);
  });
});

describe('ACP stdio JSON-RPC server', () => {
  it('handles initialize, agents/list, session/new, session/prompt, and shutdown', async () => {
    const out: Array<Record<string, unknown>> = [];
    const acp = createAcpServer({
      config: { apiUrl: 'http://127.0.0.1:3000', version: '1.52.0', agentId: 'lead' },
      write: (msg) => out.push(msg),
      request: async (_ctx, opts) => {
        if (opts.method === 'GET' && opts.path === '/api/agents') {
          return { status: 200, text: '', json: { success: true, data: [{ id: 'lead', name: 'Lead' }] } as never };
        }
        if (opts.method === 'POST' && opts.path === '/api/sessions') {
          return { status: 200, text: '', json: { success: true, data: { session: { id: 'sess-acp-1' } } } as never };
        }
        if (opts.method === 'POST' && opts.path.includes('/interactive')) {
          return { status: 200, text: '', json: { success: true, data: { ok: true } } as never };
        }
        if (opts.method === 'POST' && opts.path.includes('/input')) {
          return { status: 200, text: '', json: { success: true, data: { ok: true } } as never };
        }
        if (opts.method === 'GET' && opts.path.includes('/wait')) {
          return { status: 200, text: '', json: { success: true, data: { status: 'idle' } } as never };
        }
        if (opts.method === 'GET' && opts.path.includes('/last-response')) {
          return { status: 200, text: '', json: { success: true, data: { text: 'All tests passed.' } } as never };
        }
        if (opts.method === 'GET' && opts.path.includes('/terminal')) {
          return { status: 200, text: '', json: { success: true, data: { output: 'All tests passed.' } } as never };
        }
        return { status: 404, text: '', json: {} as never };
      },
    });

    await acp.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }));
    expect((out[0].result as { agentInfo: { name: string } }).agentInfo.name).toBe('conclavehub');

    await acp.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'agents/list', params: {} }));
    expect((out[1].result as { agents: Array<{ id: string }> }).agents[0].id).toBe('lead');

    await acp.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'session/new', params: { cwd: '/tmp' } }));
    const sessionId = (out[2].result as { sessionId: string }).sessionId;
    expect(sessionId).toMatch(/^acp-/);

    await acp.handleLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'session/prompt',
        params: { sessionId, prompt: [{ type: 'text', text: 'Run tests' }] },
      })
    );
    expect(out[3].method).toBe('session/update');
    expect((out[4].result as { stopReason: string }).stopReason).toBe('end_turn');

    await acp.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'shutdown', params: {} }));
    expect((out[5].result as { ok: boolean }).ok).toBe(true);
    acp.close();
  });
});

describe('Remote HTTP MCP Gateway', () => {
  it('serves /api/mcp/info and JSON-RPC tools/list over POST /api/mcp', async () => {
    const app = Fastify();
    registerMcpHttpRoutes(app, { getLoopbackUrl: () => 'http://127.0.0.1:3000', version: '1.52.0' });

    const info = await app.inject({ method: 'GET', url: '/api/mcp/info' });
    expect(info.statusCode).toBe(200);
    expect(info.json().endpoint).toMatch(/\/api\/mcp$/);

    const list = await app.inject({
      method: 'POST',
      url: '/api/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      },
    });
    expect(list.statusCode).toBe(200);
    const tools = (list.json().result?.tools ?? []) as Array<{ name: string }>;
    const names = tools.map((t) => t.name);
    expect(names).toContain('ask_user');
    expect(names).toContain('cron_list');
    expect(names).toContain('worktree_diff');
    await app.close();
  });
});

describe('Active per-turn memory recall in deliveryPrompt', () => {
  it('injects data-fenced recalled memory snippets when hits are provided', () => {
    const prompt = deliveryPrompt(
      { id: 'ws-1', name: 'Core', caseName: 'core', agents: ['lead'], createdAt: 1 } as never,
      {
        id: 'm-1',
        channel: 'general',
        text: 'Fix billing locks',
        author: { kind: 'human', id: 'u-1', name: 'Owner' },
        at: 1,
      } as never,
      'Owner',
      { recalled: ['[memory] Use PostgreSQL advisory locks for webhook idempotency'] }
    );
    expect(prompt).toContain('<recalled-memory');
    expect(prompt).toContain('PostgreSQL advisory locks');
  });
});
