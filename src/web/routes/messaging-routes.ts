/**
 * @fileoverview Unified external messaging channel routes (Telegram + Gateway status).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import { isAdmin } from '../route-helpers.js';
import type { MessagingGateway } from '../../messaging-gateway.js';
import type { SlackBridge } from '../../slack-bridge.js';
import type { TelegramBridge } from '../../telegram-bridge.js';

export interface MessagingRouteDeps {
  gateway: MessagingGateway;
  telegram: TelegramBridge;
  slack?: SlackBridge;
}

export function registerMessagingRoutes(app: FastifyInstance, deps: MessagingRouteDeps): void {
  const denied = (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    return null;
  };

  app.get('/api/messaging/channels', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    await deps.telegram.ensureLoaded();
    return { channels: deps.gateway.listStatuses() };
  });

  app.get('/api/messaging/telegram', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    await deps.telegram.ensureLoaded();
    return {
      config: deps.telegram.getPublicConfig(),
      status: deps.telegram.status(),
    };
  });

  app.put('/api/messaging/telegram', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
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

  app.post('/api/messaging/telegram/test', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    const result = await deps.telegram.sendTest();
    if (result.error && result.sent === 0) return reply.code(400).send({ ok: false, ...result });
    return { ok: true, ...result };
  });

  if (deps.slack) {
    const slack = deps.slack;
    app.get('/api/messaging/slack', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      await slack.ensureLoaded();
      return { config: slack.getPublicConfig(), status: slack.status() };
    });

    app.put('/api/messaging/slack', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const body = (req.body ?? {}) as Record<string, unknown>;
      try {
        const status = await slack.updateConfig({
          ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
          ...(typeof body.token === 'string' ? { token: body.token } : {}),
          ...(typeof body.channelId === 'string' ? { channelId: body.channelId } : {}),
          ...(body.scope === 'all' || body.scope === 'attention' ? { scope: body.scope } : {}),
        });
        return { ok: true, config: slack.getPublicConfig(), status };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : 'Invalid Slack config' });
      }
    });

    app.post('/api/messaging/slack/test', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const result = await slack.sendTest();
      if (!result.ok) return reply.code(400).send(result);
      return result;
    });
  }
}
