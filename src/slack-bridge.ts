/**
 * @fileoverview Slack Bot Gateway (ChannelAdapter for MessagingGateway).
 *
 * Uses Slack Web API (`chat.postMessage`) with a Bot User OAuth Token (`xoxb-...`) encrypted at
 * rest via `secret-box.ts`. Zero external dependencies.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelAdapter, ChannelAdapterStatus, GatewayMessage } from './messaging-gateway.js';
import { openSecret, sealSecret } from './secret-box.js';

export interface SlackInboundMessage {
  channelId: string;
  user: string;
  text: string;
  workspaceId: string;
  channel: string;
}

export interface SlackConfig {
  enabled: boolean;
  token: string;
  signingSecret?: string;
  channelId: string;
  workspaceId?: string;
  channel?: string;
  scope: 'all' | 'attention';
}

export interface SlackPublicConfig {
  enabled: boolean;
  hasToken: boolean;
  hasSigningSecret: boolean;
  channelId: string;
  workspaceId: string;
  channel: string;
  scope: 'all' | 'attention';
}

interface SlackDiskFile {
  enabled: boolean;
  tokenSealed?: string;
  signingSecretSealed?: string;
  channelId: string;
  workspaceId?: string;
  channel?: string;
  scope: 'all' | 'attention';
}

const SLACK_API = 'https://slack.com/api/chat.postMessage';

export class SlackBridge implements ChannelAdapter {
  readonly id = 'slack';
  readonly label = 'Slack';

  private config: SlackConfig = { enabled: false, token: '', channelId: '', scope: 'attention' };
  private loaded = false;
  private lastError = '';

  constructor(
    private readonly deps: {
      dataDir: () => string;
      fetchImpl?: (target: URL, init?: RequestInit) => Promise<Response>;
      onInbound?: (msg: SlackInboundMessage) => Promise<void> | void;
    }
  ) {}

  private filePath(): string {
    return join(this.deps.dataDir(), 'slack-bridge.json');
  }

  async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.filePath(), 'utf8');
      const disk = JSON.parse(raw) as Partial<SlackDiskFile>;
      const token = disk.tokenSealed ? (openSecret(this.deps.dataDir(), disk.tokenSealed) ?? '') : '';
      const signingSecret = disk.signingSecretSealed
        ? (openSecret(this.deps.dataDir(), disk.signingSecretSealed) ?? '')
        : '';
      this.config = {
        enabled: disk.enabled === true,
        token,
        signingSecret,
        channelId: typeof disk.channelId === 'string' ? disk.channelId.trim() : '',
        workspaceId: typeof disk.workspaceId === 'string' ? disk.workspaceId.trim() : '',
        channel: typeof disk.channel === 'string' && disk.channel.trim() ? disk.channel.trim() : 'general',
        scope: disk.scope === 'all' ? 'all' : 'attention',
      };
    } catch {
      /* not configured yet */
    }
  }

  getPublicConfig(): SlackPublicConfig {
    return {
      enabled: this.config.enabled,
      hasToken: this.config.token.length > 0,
      hasSigningSecret: Boolean(this.config.signingSecret),
      channelId: this.config.channelId,
      workspaceId: this.config.workspaceId ?? '',
      channel: this.config.channel ?? 'general',
      scope: this.config.scope,
    };
  }

  status(): ChannelAdapterStatus {
    const configured = Boolean(this.config.token && this.config.channelId);
    return {
      id: this.id,
      label: this.label,
      enabled: this.config.enabled,
      configured,
      connected: this.config.enabled && configured && !this.lastError,
      ...(this.lastError ? { detail: this.lastError } : {}),
    };
  }

  async updateConfig(patch: Partial<SlackConfig>): Promise<ChannelAdapterStatus> {
    await this.ensureLoaded();
    const nextToken = patch.token === undefined || patch.token === '__KEEP__' ? this.config.token : patch.token.trim();
    const nextSecret =
      patch.signingSecret === undefined || patch.signingSecret === '__KEEP__'
        ? this.config.signingSecret
        : patch.signingSecret.trim();
    const next: SlackConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.config.enabled,
      token: nextToken,
      signingSecret: nextSecret,
      channelId: typeof patch.channelId === 'string' ? patch.channelId.trim() : this.config.channelId,
      workspaceId: typeof patch.workspaceId === 'string' ? patch.workspaceId.trim() : (this.config.workspaceId ?? ''),
      channel:
        typeof patch.channel === 'string' && patch.channel.trim()
          ? patch.channel.trim()
          : (this.config.channel ?? 'general'),
      scope: patch.scope === 'all' || patch.scope === 'attention' ? patch.scope : this.config.scope,
    };
    if (next.enabled && (!next.token || !next.channelId)) {
      throw new Error('Slack Bot Token and Channel ID are required before enabling.');
    }
    this.config = next;
    this.lastError = '';
    const disk: SlackDiskFile = {
      enabled: next.enabled,
      ...(next.token ? { tokenSealed: sealSecret(this.deps.dataDir(), next.token) } : {}),
      ...(next.signingSecret ? { signingSecretSealed: sealSecret(this.deps.dataDir(), next.signingSecret) } : {}),
      channelId: next.channelId,
      workspaceId: next.workspaceId,
      channel: next.channel,
      scope: next.scope,
    };
    await fs.mkdir(this.deps.dataDir(), { recursive: true });
    await fs.writeFile(this.filePath(), JSON.stringify(disk, null, 2), { mode: 0o600 });
    return this.status();
  }

  private async postSlack(text: string): Promise<{ ok: boolean; error?: string }> {
    const doFetch = this.deps.fetchImpl ?? ((u: URL, init?: RequestInit) => fetch(u, init));
    try {
      const res = await doFetch(new URL(SLACK_API), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${this.config.token}`,
        },
        body: JSON.stringify({ channel: this.config.channelId, text }),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || data.ok === false) {
        const err = data.error || `HTTP ${res.status}`;
        this.lastError = err;
        return { ok: false, error: err };
      }
      this.lastError = '';
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      return { ok: false, error: msg };
    }
  }

  async notify(msg: GatewayMessage): Promise<void> {
    await this.ensureLoaded();
    if (!this.config.enabled || !this.config.token || !this.config.channelId) return;
    if (this.config.scope === 'attention' && msg.urgency === 'info') return;
    const prefix =
      msg.urgency === 'critical' ? ':rotating_light:' : msg.urgency === 'warning' ? ':warning:' : ':speech_balloon:';
    const text = `${prefix} *${msg.title}*${msg.sessionName ? ` (${msg.sessionName})` : ''}\n${msg.body}`;
    await this.postSlack(text);
  }

  async sendTest(): Promise<{ ok: boolean; error?: string }> {
    await this.ensureLoaded();
    if (!this.config.token || !this.config.channelId) {
      return { ok: false, error: 'Configure Slack Bot Token and Channel ID first.' };
    }
    return this.postSlack(':white_check_mark: *ConclaveHub* Slack gateway test message succeeded.');
  }

  async verifySignature(
    rawBody: string,
    timestamp: string | undefined,
    signature: string | undefined
  ): Promise<boolean> {
    await this.ensureLoaded();
    if (!this.config.signingSecret) return false;
    if (!timestamp || !signature) return false;
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) return false;
    const expected = `v0=${createHmac('sha256', this.config.signingSecret).update(`v0:${timestamp}:${rawBody}`).digest('hex')}`;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signature, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async handleInboundEvent(payload: unknown): Promise<{ challenge?: string; processed: number }> {
    await this.ensureLoaded();
    const body = payload as {
      type?: string;
      challenge?: string;
      event?: { type?: string; bot_id?: string; subtype?: string; user?: string; text?: string; channel?: string };
    };
    if (body?.type === 'url_verification' && typeof body.challenge === 'string') {
      return { challenge: body.challenge, processed: 0 };
    }
    const ev = body?.event;
    if (
      body?.type === 'event_callback' &&
      ev &&
      (ev.type === 'message' || ev.type === 'app_mention') &&
      !ev.bot_id &&
      !ev.subtype &&
      typeof ev.text === 'string' &&
      ev.text.trim()
    ) {
      if (this.config.channelId && ev.channel && ev.channel !== this.config.channelId) {
        return { processed: 0 };
      }
      await this.deps.onInbound?.({
        channelId: ev.channel || this.config.channelId,
        user: ev.user || 'slack-user',
        text: ev.text.trim().slice(0, 4000),
        workspaceId: this.config.workspaceId ?? '',
        channel: this.config.channel ?? 'general',
      });
      return { processed: 1 };
    }
    return { processed: 0 };
  }

  stop(): void {
    /* stateless client */
  }
}
