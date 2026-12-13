/**
 * @fileoverview Slack Bot Gateway (ChannelAdapter for MessagingGateway).
 *
 * Uses Slack Web API (`chat.postMessage`) with a Bot User OAuth Token (`xoxb-...`) encrypted at
 * rest via `secret-box.ts`. Zero external dependencies.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import type { ChannelAdapter, ChannelAdapterStatus, GatewayMessage } from './messaging-gateway.js';
import { openSecret, sealSecret } from './secret-box.js';

export interface SlackConfig {
  enabled: boolean;
  token: string;
  channelId: string;
  scope: 'all' | 'attention';
}

export interface SlackPublicConfig {
  enabled: boolean;
  hasToken: boolean;
  channelId: string;
  scope: 'all' | 'attention';
}

interface SlackDiskFile {
  enabled: boolean;
  tokenSealed?: string;
  channelId: string;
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
      this.config = {
        enabled: disk.enabled === true,
        token,
        channelId: typeof disk.channelId === 'string' ? disk.channelId.trim() : '',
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
      channelId: this.config.channelId,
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
    const next: SlackConfig = {
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : this.config.enabled,
      token: nextToken,
      channelId: typeof patch.channelId === 'string' ? patch.channelId.trim() : this.config.channelId,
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
      channelId: next.channelId,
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
    return this.postSlack(':white_check_mark: *Conclave* Slack gateway test message succeeded.');
  }

  stop(): void {
    /* stateless outbound client */
  }
}
