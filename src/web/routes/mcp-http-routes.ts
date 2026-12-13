/**
 * @fileoverview Remote HTTP JSON-RPC 2.0 MCP Gateway (`POST /api/mcp`).
 *
 * Allows external MCP clients (Cursor, Claude Desktop, remote IDEs, automations) to call every
 * Conclave MCP tool directly over HTTP without spawning a local stdio process. Protected by the
 * same Conclave web server authentication as every other `/api/*` route.
 */
import type { FastifyInstance } from 'fastify';
import { createMcpServer, resolveMcpConfig } from '../../mcp-server.js';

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
    const payload = req.body;
    if (!payload || typeof payload !== 'object') {
      return reply.code(400).send({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Expected JSON-RPC 2.0 object body' },
      });
    }

    const responses: unknown[] = [];
    const config = resolveMcpConfig({
      url: deps.getLoopbackUrl(),
      allowAnySession: true,
      version: deps.version,
    });
    const server = createMcpServer({
      config,
      write: (msg) => {
        responses.push(msg);
      },
      log: () => {},
    });

    try {
      await server.handleLine(JSON.stringify(payload));
    } finally {
      server.close();
    }

    if (responses.length === 0) {
      return reply.code(202).send({ ok: true });
    }
    return reply.code(200).send(responses.length === 1 ? responses[0] : responses);
  });
}
