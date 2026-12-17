/**
 * @fileoverview `conclavehub acp`: Agent Client Protocol (ACP) JSON-RPC 2.0 stdio server.
 *
 * Lets ACP-compatible editors (VS Code, Zed, JetBrains, Neovim) connect directly to ConclaveHub's
 * persistent agents, memory, skills, and workspaces over stdio JSON-RPC 2.0:
 *   - `initialize`      — handshake & capabilities
 *   - `agents/list`     — discover ConclaveHub agents
 *   - `session/new`     — bind an ACP session to a ConclaveHub agent + working directory
 *   - `session/prompt`  — dispatch a prompt to the agent session, wait for completion, stream updates
 *   - `session/cancel`  — interrupt an in-flight agent turn
 *   - `shutdown`        — clean close
 */
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { httpRequest, type AgentContext, type ApiRequest } from './cli-agent.js';
import { credentialsFrom, readConclaveHubEnvFile } from './conclavehub-credentials.js';
import { getErrorMessage } from './types.js';

export interface AcpConfig {
  apiUrl?: string;
  version: string;
  agentId?: string;
}

interface AcpSession {
  id: string;
  conclavehubSessionId?: string;
  agentId?: string;
  cwd: string;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function createAcpServer(opts: {
  config: AcpConfig;
  write: (msg: Record<string, unknown>) => void;
  log?: (line: string) => void;
  request?: ApiRequest;
}) {
  const log = opts.log ?? (() => {});
  const request = opts.request ?? httpRequest;
  const sessions = new Map<string, AcpSession>();
  const inflight = new Map<string, AbortController>();
  const auth = credentialsFrom(process.env, readConclaveHubEnvFile());
  const apiUrl = (opts.config.apiUrl || process.env.CONCLAVEHUB_API_URL || '').replace(/\/+$/, '');

  const sendResult = (id: string | number | null, result: unknown) => {
    opts.write({ jsonrpc: '2.0', id, result });
  };
  const sendError = (id: string | number | null, code: number, message: string) => {
    opts.write({ jsonrpc: '2.0', id, error: { code, message } });
  };
  const sendNotification = (method: string, params: Record<string, unknown>) => {
    opts.write({ jsonrpc: '2.0', method, params });
  };

  async function api(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal
  ) {
    if (!apiUrl) throw new Error('CONCLAVEHUB_API_URL or --url is required for conclavehub acp');
    const ctx: AgentContext = { apiUrl, auth, selfId: '' };
    return request(ctx, { method, path, body, signal });
  }

  function unwrap(res: { json?: unknown }): Record<string, unknown> {
    const j = (res.json ?? {}) as Record<string, unknown>;
    if (j.data && typeof j.data === 'object' && !Array.isArray(j.data)) return j.data as Record<string, unknown>;
    return j;
  }

  async function handleRequest(id: string | number | null, method: string, params: Record<string, unknown>) {
    switch (method) {
      case 'initialize': {
        sendResult(id, {
          protocolVersion: 1,
          agentInfo: { name: 'conclavehub', version: opts.config.version },
          agentCapabilities: {
            loadSession: false,
            promptCapabilities: { image: false, audio: false, embeddedContext: true },
            conclavehub: { multiAgent: true, memory: true, skills: true, worktrees: true },
          },
        });
        return;
      }

      case 'agents/list': {
        const res = await api('GET', '/api/agents');
        if (res.status < 200 || res.status >= 300) {
          sendError(id, -32000, `Failed to list agents (HTTP ${res.status})`);
          return;
        }
        const raw = res.json as { data?: unknown; agents?: unknown[] } | undefined;
        const agents = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw?.agents) ? raw.agents : [];
        sendResult(id, { agents });
        return;
      }

      case 'session/new': {
        const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? params.cwd.trim() : process.cwd();
        const agentId =
          typeof params.agentId === 'string' && params.agentId.trim() ? params.agentId.trim() : opts.config.agentId;
        const sessionId = `acp-${randomUUID().slice(0, 12)}`;
        sessions.set(sessionId, { id: sessionId, cwd, agentId });
        sendResult(id, { sessionId });
        return;
      }

      case 'session/prompt': {
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
        const session = sessions.get(sessionId);
        if (!session) {
          sendError(id, -32602, `Unknown ACP session "${sessionId}"`);
          return;
        }
        const promptParts = Array.isArray(params.prompt)
          ? params.prompt
              .map((p) =>
                p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string'
                  ? (p as { text: string }).text
                  : ''
              )
              .filter(Boolean)
          : typeof params.prompt === 'string'
            ? [params.prompt]
            : [];
        const promptText = promptParts.join('\n').trim();
        if (!promptText) {
          sendError(id, -32602, 'Prompt text cannot be empty');
          return;
        }

        const controller = new AbortController();
        inflight.set(sessionId, controller);
        try {
          if (!session.conclavehubSessionId) {
            const startRes = await api(
              'POST',
              '/api/sessions',
              {
                workingDir: session.cwd,
                mode: 'claude',
                name: `ACP ${session.agentId || 'agent'}`,
              },
              controller.signal
            );
            const started = unwrap(startRes);
            const createdId =
              (started.session as { id?: string } | undefined)?.id ??
              (typeof started.id === 'string' ? started.id : undefined);
            if (!createdId) {
              sendError(id, -32000, `Failed to start ConclaveHub session (HTTP ${startRes.status})`);
              return;
            }
            const bootRes = await api(
              'POST',
              `/api/sessions/${encodeURIComponent(createdId)}/interactive`,
              {},
              controller.signal
            );
            if (bootRes.status < 200 || bootRes.status >= 300) {
              sendError(id, -32000, `Failed to boot ConclaveHub session PTY (HTTP ${bootRes.status})`);
              return;
            }
            session.conclavehubSessionId = createdId;
          }

          await api(
            'POST',
            `/api/sessions/${encodeURIComponent(session.conclavehubSessionId)}/input`,
            { input: `${promptText}\r` },
            controller.signal
          );

          const waitRes = await api(
            'GET',
            `/api/sessions/${encodeURIComponent(session.conclavehubSessionId)}/wait?timeout=45000&fresh=1`,
            undefined,
            controller.signal
          );
          const lastRes = await api(
            'GET',
            `/api/sessions/${encodeURIComponent(session.conclavehubSessionId)}/last-response`,
            undefined,
            controller.signal
          ).catch(() => ({ status: 0, json: undefined, text: '' }));
          const lastBody = lastRes.status >= 200 && lastRes.status < 300 ? unwrap(lastRes) : {};
          let rawText =
            typeof lastBody.text === 'string' && lastBody.text.trim()
              ? lastBody.text
              : typeof lastBody.response === 'string' && lastBody.response.trim()
                ? lastBody.response
                : '';
          if (!rawText) {
            const outRes = await api(
              'GET',
              `/api/sessions/${encodeURIComponent(session.conclavehubSessionId)}/terminal?tail=4000`,
              undefined,
              controller.signal
            );
            const outBody = unwrap(outRes);
            rawText =
              typeof outBody.terminalBuffer === 'string'
                ? outBody.terminalBuffer
                : typeof outBody.output === 'string'
                  ? outBody.output
                  : typeof outBody.text === 'string'
                    ? outBody.text
                    : outRes.text || '';
          }
          const text = rawText.trim() || 'Turn completed.';

          sendNotification('session/update', {
            sessionId,
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text },
            },
          });

          const status = typeof unwrap(waitRes).status === 'string' ? (unwrap(waitRes).status as string) : undefined;
          sendResult(id, { stopReason: status === 'cancelled' ? 'cancelled' : 'end_turn' });
        } catch (err) {
          if (controller.signal.aborted) {
            sendResult(id, { stopReason: 'cancelled' });
          } else {
            log(`conclavehub acp: prompt failed: ${getErrorMessage(err)}`);
            sendError(id, -32000, getErrorMessage(err));
          }
        } finally {
          inflight.delete(sessionId);
        }
        return;
      }

      case 'session/cancel': {
        const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
        inflight.get(sessionId)?.abort();
        const session = sessions.get(sessionId);
        if (session?.conclavehubSessionId) {
          await api('POST', `/api/sessions/${encodeURIComponent(session.conclavehubSessionId)}/input`, {
            input: '\x1b',
          }).catch(() => {});
        }
        if (id !== undefined) sendResult(id, { ok: true });
        return;
      }

      case 'shutdown': {
        for (const c of inflight.values()) c.abort();
        inflight.clear();
        sendResult(id, { ok: true });
        return;
      }

      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  }

  return {
    async handleLine(line: string): Promise<void> {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed: JsonRpcRequest;
      try {
        parsed = JSON.parse(trimmed) as JsonRpcRequest;
      } catch {
        sendError(null, -32700, 'Parse error');
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof parsed.method !== 'string') {
        sendError(parsed?.id ?? null, -32600, 'Invalid JSON-RPC request');
        return;
      }
      const params = parsed.params && typeof parsed.params === 'object' ? parsed.params : {};
      await handleRequest(parsed.id ?? null, parsed.method, params);
    },
    close(): void {
      for (const c of inflight.values()) c.abort();
      inflight.clear();
    },
  };
}

export async function runAcpStdio(
  config: AcpConfig,
  io: { stdin: NodeJS.ReadableStream; stdout: NodeJS.WritableStream; stderr: NodeJS.WritableStream } = process
): Promise<void> {
  const log = (line: string) => io.stderr.write(`${line}\n`);
  const server = createAcpServer({
    config,
    write: (msg) => io.stdout.write(`${JSON.stringify(msg)}\n`),
    log,
  });
  log(`conclavehub acp ${config.version} listening on stdio`);
  const lines = createInterface({ input: io.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    void server.handleLine(line).catch((err: unknown) => log(`conclavehub acp: ${getErrorMessage(err)}`));
  });
  await new Promise<void>((resolve) => lines.on('close', () => resolve()));
  server.close();
}
