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
import type { WhatsAppBridge } from '../../whatsapp-bridge.js';
import type { MatrixBridge } from '../../matrix-bridge.js';
import {
  deleteEnterpriseChannel,
  listEnterpriseChannels,
  parseEnterpriseInbound,
  testEnterpriseChannel,
  upsertEnterpriseChannel,
} from '../../agents/enterprise-channels.js';
import { agentErrorReply } from './agent-routes.js';

export interface MessagingRouteDeps {
  gateway: MessagingGateway;
  telegram: TelegramBridge;
  slack?: SlackBridge;
  whatsapp?: WhatsAppBridge;
  matrix?: MatrixBridge;
  onEnterpriseInbound?: (msg: {
    provider: string;
    sender: string;
    text: string;
    workspaceId?: string;
    channel?: string;
  }) => Promise<void>;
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
          ...(typeof body.signingSecret === 'string' ? { signingSecret: body.signingSecret } : {}),
          ...(typeof body.channelId === 'string' ? { channelId: body.channelId } : {}),
          ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
          ...(typeof body.channel === 'string' ? { channel: body.channel } : {}),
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

    // Slack Events API two-way inbound webhook with exact raw-body HMAC-SHA256 verification.
    app.register(async (slackHook) => {
      slackHook.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
        const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
        (req as unknown as { rawBody?: Buffer }).rawBody = rawBuf;
        try {
          done(null, rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {});
        } catch (err) {
          done(err as Error);
        }
      });

      slackHook.post('/api/webhooks/slack', async (req, reply) => {
        const sig = req.headers['x-slack-signature'];
        const ts = req.headers['x-slack-request-timestamp'];
        const rawBuf = (req as unknown as { rawBody?: Buffer }).rawBody;
        const raw = rawBuf
          ? rawBuf.toString('utf8')
          : typeof req.body === 'string'
            ? req.body
            : JSON.stringify(req.body ?? {});
        const valid = await slack.verifySignature(
          raw,
          typeof ts === 'string' ? ts : undefined,
          typeof sig === 'string' ? sig : undefined
        );
        if (!valid) {
          return reply.code(401).send({ ok: false, error: 'Invalid Slack webhook signature' });
        }
        const res = await slack.handleInboundEvent(req.body);
        if (res.challenge) return { challenge: res.challenge };
        return { ok: true, processed: res.processed };
      });
    });
  }

  if (deps.whatsapp) {
    const wa = deps.whatsapp;
    app.get('/api/messaging/whatsapp', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      return { config: wa.getPublicConfig(), status: wa.status() };
    });

    app.put('/api/messaging/whatsapp', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const allowedNumbers = Array.isArray(body.allowedNumbers)
        ? body.allowedNumbers.map((x) => String(x).trim()).filter(Boolean)
        : typeof body.allowedNumbers === 'string'
          ? body.allowedNumbers
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      const status = wa.updateConfig({
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.accessToken === 'string' ? { accessToken: body.accessToken } : {}),
        ...(typeof body.appSecret === 'string' ? { appSecret: body.appSecret } : {}),
        ...(typeof body.phoneNumberId === 'string' ? { phoneNumberId: body.phoneNumberId } : {}),
        ...(typeof body.verifyToken === 'string' ? { verifyToken: body.verifyToken } : {}),
        ...(allowedNumbers !== undefined ? { allowedNumbers } : {}),
        ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
        ...(typeof body.channel === 'string' ? { channel: body.channel } : {}),
        ...(body.scope === 'all' || body.scope === 'attention' ? { scope: body.scope } : {}),
      });
      return { ok: true, config: wa.getPublicConfig(), status };
    });

    app.post('/api/messaging/whatsapp/test', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const result = await wa.sendTest();
      if (!result.ok) return reply.code(400).send(result);
      return result;
    });

    app.post('/api/messaging/whatsapp/pair', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const code = String((req.body as { code?: unknown } | undefined)?.code ?? '').trim();
      const res = wa.approvePairing(code);
      if (!res.approved) return reply.code(404).send({ ok: false, error: 'Invalid or expired pairing code' });
      return { ok: true, ...res, config: wa.getPublicConfig() };
    });

    // Meta WhatsApp Business Cloud API webhook verification & inbound delivery.
    // Scoped plugin preserves exact raw JSON bytes for X-Hub-Signature-256 HMAC verification.
    app.register(async (waHook) => {
      waHook.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
        const rawBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
        (req as unknown as { rawBody?: Buffer }).rawBody = rawBuf;
        try {
          done(null, rawBuf.length ? JSON.parse(rawBuf.toString('utf8')) : {});
        } catch (err) {
          done(err as Error);
        }
      });

      waHook.get('/api/webhooks/whatsapp', async (req, reply) => {
        const check = wa.verifyWebhookChallenge((req.query ?? {}) as Record<string, unknown>);
        if (!check.ok) return reply.code(403).send('Forbidden');
        return reply.type('text/plain').send(check.challenge ?? '');
      });

      waHook.post('/api/webhooks/whatsapp', async (req, reply) => {
        const sig = req.headers['x-hub-signature-256'];
        const rawBuf = (req as unknown as { rawBody?: Buffer }).rawBody;
        const raw = rawBuf
          ? rawBuf.toString('utf8')
          : typeof req.body === 'string'
            ? req.body
            : JSON.stringify(req.body ?? {});
        if (!wa.verifySignature(raw, typeof sig === 'string' ? sig : undefined)) {
          return reply.code(401).send({ ok: false, error: 'Invalid WhatsApp webhook signature' });
        }
        const res = await wa.handleInboundWebhook(req.body);
        return { ok: true, ...res };
      });
    });
  }

  if (deps.matrix) {
    const mx = deps.matrix;
    app.get('/api/messaging/matrix', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      return { config: mx.getPublicConfig(), status: mx.status() };
    });

    app.put('/api/messaging/matrix', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const roomIds = Array.isArray(body.roomIds)
        ? body.roomIds.map((x) => String(x).trim()).filter(Boolean)
        : typeof body.roomIds === 'string'
          ? body.roomIds
              .split(/[\s,]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
      const status = mx.updateConfig({
        ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled } : {}),
        ...(typeof body.homeserverUrl === 'string' ? { homeserverUrl: body.homeserverUrl } : {}),
        ...(typeof body.accessToken === 'string' ? { accessToken: body.accessToken } : {}),
        ...(roomIds !== undefined ? { roomIds } : {}),
        ...(typeof body.workspaceId === 'string' ? { workspaceId: body.workspaceId } : {}),
        ...(typeof body.channel === 'string' ? { channel: body.channel } : {}),
        ...(body.scope === 'all' || body.scope === 'attention' ? { scope: body.scope } : {}),
      });
      return { ok: true, config: mx.getPublicConfig(), status };
    });

    app.post('/api/messaging/matrix/test', async (req, reply) => {
      const no = denied(req, reply);
      if (no) return no;
      const result = await mx.sendTest();
      if (!result.ok) return reply.code(400).send(result);
      return result;
    });
  }

  // Enterprise Messaging Connectors (MS Teams, Google Chat) — Pro `enterprise-channels` (403 in CE).
  app.get('/api/messaging/enterprise', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    try {
      return { success: true, data: listEnterpriseChannels() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/messaging/enterprise', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    try {
      return { success: true, data: upsertEnterpriseChannel(req.body ?? {}) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/messaging/enterprise/:id', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    try {
      return { success: true, data: { deleted: deleteEnterpriseChannel(req.params.id) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/messaging/enterprise/:id/test', async (req, reply) => {
    const no = denied(req, reply);
    if (no) return no;
    try {
      return { success: true, data: await testEnterpriseChannel(req.params.id) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // Two-way inbound webhook for MS Teams & Google Chat (Pro `enterprise-channels`, 403 in CE).
  app.post<{ Params: { id: string } }>('/api/webhooks/enterprise/:id', async (req, reply) => {
    try {
      const parsed = parseEnterpriseInbound(req.params.id, req.body);
      if (!parsed) return { ok: true, accepted: false };
      await deps.onEnterpriseInbound?.(parsed);
      return { ok: true, accepted: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
