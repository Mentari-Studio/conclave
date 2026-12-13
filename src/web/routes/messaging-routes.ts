/**
 * @fileoverview Unified external messaging channel routes (Telegram + Gateway status).
 */
import type { FastifyInstance } from 'fastify';
import type { MessagingGateway } from '../../messaging-gateway.js';
import type { TelegramBridge } from '../../telegram-bridge.js';

export interface MessagingRouteDeps {
  gateway: MessagingGateway;
  telegram: TelegramBridge;
}

export function registerMessagingRoutes(app: FastifyInstance, deps: MessagingRouteDeps): void {
  app.get('/api/messaging/channels', async () => {
    await deps.telegram.ensureLoaded();
    return { channels: deps.gateway.listStatuses() };
  });

  app.get('/api/messaging/telegram', async () => {
    await deps.telegram.ensureLoaded();
    return {
      config: deps.telegram.getPublicConfig(),
      status: deps.telegram.status(),
    };
  });

  app.put('/api/messaging/telegram', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      const allowedChatIds = Array.isArray(body.allowedChatIds)
        ? body.allowedChatIds.map((x) => String(x).trim()).filter(Boolean)
        : typeof body.allowedChatIds === 'string'
          ? body.allowedChatIds
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      const status = await deps.telegram.updateConfig({
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.token === 'string' ? { token: body.token } : {}),
        ...(allowedChatIds !== undefined ? { allowedChatIds } : {}),
        ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
        ...(typeof body.channel === 'string' ? { channel: body.channel } : {}),
        ...(body.scope === 'all' || body.scope === 'attention' ? { scope: body.scope } : {}),
      });
      return { ok: true, config: deps.telegram.getPublicConfig(), status };
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid Telegram config' });
    }
  });

  app.post('/api/messaging/telegram/test', async (_req, reply) => {
    const result = await deps.telegram.sendTest();
    if (result.error && result.sent === 0) return reply.code(400).send({ ok: false, ...result });
    return { ok: true, ...result };
  });
}
