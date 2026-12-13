/**
 * @fileoverview Remote HTTP JSON-RPC 2.0 MCP Gateway (`POST /api/mcp`).
 *
 * Allows external MCP clients (Cursor, Claude Desktop, remote IDEs, automations) to call every
 * Conclave MCP tool directly over HTTP without spawning a local stdio process. Protected by the
 * same Conclave web server authentication as every other `/api/*` route.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createMcpServer, resolveMcpConfig } from '../../mcp-server.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import { isAdmin } from '../route-helpers.js';
import { AGENT_TOKEN_HEADER } from '../conclave-auth.js';
import {
  approvePluginFile,
  listDiscoveredPlugins,
  readPluginConfig,
  runAfterToolPlugins,
  runBeforeToolPipeline,
  writePluginConfig,
} from '../../agents/plugin-runtime.js';
import { createOrgPolicyRule, deleteOrgPolicyRule, listOrgPolicyRules } from '../../agents/policy-hooks.js';
import { agentErrorReply, agentGate } from './agent-routes.js';

export interface McpHttpRouteDeps {
  getLoopbackUrl: () => string;
  version: string;
}

export function registerMcpHttpRoutes(app: FastifyInstance, deps: McpHttpRouteDeps): void {
  app.get('/api/mcp/info', async (req) => {
    const proto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || req.protocol;
    const host = req.headers.host || '127.0.0.1:3000';
    const endpoint = `${proto}://${host}/api/mcp`;
    return {
      endpoint,
      transport: 'jsonrpc-http',
      protocolVersions: ['2026-07-28', '2025-11-25', '2025-03-26', '2024-11-05'],
      stdioCommand: 'conclave mcp --url ' + `${proto}://${host}`,
      acpCommand: 'conclave acp --url ' + `${proto}://${host}`,
      sampleClientConfig: {
        mcpServers: {
          conclave: {
            type: 'http',
            url: endpoint,
          },
        },
      },
    };
  });

  app.post('/api/mcp', async (req, reply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      return reply.code(403).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: 'Admin access required for remote HTTP MCP in multi-user mode' },
      });
    }
    const payload = req.body;
    if (!payload || typeof payload !== 'object') {
      return reply.code(400).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Expected JSON-RPC 2.0 object body' },
      });
    }

    const responses: unknown[] = [];
    const baseConfig = resolveMcpConfig({
      url: deps.getLoopbackUrl(),
      allowAnySession: true,
      version: deps.version,
    });
    const sessionHeader = req.headers['x-conclave-parent-session'];
    const tokenHeader = req.headers[AGENT_TOKEN_HEADER];
    const selfId = typeof sessionHeader === 'string' && sessionHeader.trim() ? sessionHeader.trim() : baseConfig.selfId;
    const agentToken =
      typeof tokenHeader === 'string' && tokenHeader.trim() ? tokenHeader.trim() : baseConfig.agentToken;
    const config = { ...baseConfig, ...(selfId ? { selfId } : {}), ...(agentToken ? { agentToken } : {}) };
    const server = createMcpServer({
      config,
      write: (msg) => {
        responses.push(msg);
      },
      log: () => {},
    });

    const rpcObj = payload as {
      id?: string | number | null;
      method?: string;
      params?: { name?: string; arguments?: Record<string, unknown> };
    };
    let effectivePayload: unknown = payload;
    const isToolCall = rpcObj.method === 'tools/call' && typeof rpcObj.params?.name === 'string';
    const callStartedAt = Date.now();
    let toolArgs: Record<string, unknown> =
      rpcObj.params?.arguments && typeof rpcObj.params.arguments === 'object' ? rpcObj.params.arguments : {};
    if (isToolCall) {
      const decision = await runBeforeToolPipeline({
        tool: rpcObj.params!.name!,
        args: toolArgs,
        sessionId: selfId,
        username: req.authUser?.username,
      });
      if (!decision.allow) {
        return reply.code(200).send({
          jsonrpc: '2.0',
          id: rpcObj.id ?? null,
          result: {
            content: [
              {
                type: 'text',
                text: `Tool blocked (${decision.blockedBy || 'policy'}): ${decision.reason || 'denied'}`,
              },
            ],
            isError: true,
          },
        });
      }
      toolArgs = decision.args;
      effectivePayload = { ...rpcObj, params: { ...rpcObj.params, arguments: toolArgs } };
    }

    try {
      await server.handleLine(JSON.stringify(effectivePayload));
      if (isToolCall) {
        await runAfterToolPlugins({
          tool: rpcObj.params!.name!,
          args: toolArgs,
          sessionId: selfId,
          username: req.authUser?.username,
          ok: true,
          durationMs: Date.now() - callStartedAt,
        });
      }
    } finally {
      server.close();
    }

    if (responses.length === 0) {
      return reply.code(202).send({ ok: true });
    }
    return reply.code(200).send(responses.length === 1 ? responses[0] : responses);
  });

  // Local JS Plugin SDK routes (opt-in + SHA-256 pinned in ~/.conclave/plugins/*.mjs).
  app.get('/api/plugins', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    return { success: true, data: { config: readPluginConfig(), plugins: await listDiscoveredPlugins() } };
  });

  app.put('/api/plugins/config', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const b = z
        .object({ enabled: z.boolean() })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: writePluginConfig(b) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/plugins/approve', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const b = z
        .object({ file: z.string().min(1).max(120) })
        .strict()
        .parse(req.body ?? {});
      return { success: true, data: await approvePluginFile(b.file) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Org-enforced DLP / compliance pre-tool policy hooks (Pro `policy-hooks`; CE refuses 403).
  app.get('/api/policy-hooks', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: listOrgPolicyRules() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/policy-hooks', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: createOrgPolicyRule(req.body ?? {}) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/policy-hooks/:id', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      return { success: true, data: { deleted: deleteOrgPolicyRule(req.params.id) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
