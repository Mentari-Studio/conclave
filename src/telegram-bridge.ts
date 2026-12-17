/**
 * @fileoverview Two-way Telegram Bot bridge for ConclaveHub (OpenClaw / Hermes-style messaging channel).
 *
 * Security invariants:
 * - Bot token is encrypted at rest via `secret-box.ts` (`telegram.json`, mode 0600) and never returned,
 *   logged, or leaked into error messages.
 * - Only messages from numeric `allowedChatIds` are accepted; all other chats are ignored immediately.
 * - Outbound messages are secret-redacted and length-bounded before sending.
 * - Network/API failures back off and never crash the ConclaveHub server or sessions.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { getDataDir } from './config/instance.js';
import { openSecret, sealSecret } from './secret-box.js';
import { redactSecrets } from './security/secret-redactor.js';
import type { WebhookUrgency } from './types/push.js';

export interface TelegramConfig {
  enabled: boolean;
  token: string;
  allowedChatIds: string[];
  workspaceId: string;
  channel: string;
  scope: 'attention' | 'all';
}

export const DEFAULT_TELEGRAM_CONFIG: TelegramConfig = {
  enabled: false,
  token: '',
  allowedChatIds: [],
  workspaceId: '',
  channel: 'general',
  scope: 'attention',
};

export interface TelegramAlert {
  event: string;
  title: string;
  body: string;
  urgency: WebhookUrgency;
  workspaceId?: string;
  sessionId?: string;
}

export interface TelegramInboundMessage {
  chatId: string;
  senderName: string;
  text: string;
  messageId: number;
}

export interface TelegramStatus {
  enabled: boolean;
  configured: boolean;
  polling: boolean;
  allowedChatCount: number;
  workspaceId: string;
  channel: string;
  scope: 'attention' | 'all';
  lastError?: string;
  lastSentAt?: number;
  lastReceivedAt?: number;
}

const CONFIG_FILE = 'telegram.json';
const API_BASE = 'https://api.telegram.org';
const CHAT_ID_RE = /^-?\d{5,20}$/;
const MAX_MSG_CHARS = 3800;
const SEND_TIMEOUT_MS = 8000;
const POLL_TIMEOUT_S = 20;

export function maskBotToken(token: string): string {
  const t = token.trim();
  if (!t) return '';
  const colon = t.indexOf(':');
  if (colon > 0 && t.length > colon + 6) return `${t.slice(0, colon + 1)}••••${t.slice(-4)}`;
  return t.length <= 6 ? '••••' : `••••${t.slice(-4)}`;
}

export function telegramConfigProblem(cfg: TelegramConfig): string | undefined {
  if (!cfg.enabled) return undefined;
  if (!cfg.token.trim()) return 'Bot token is required when Telegram is enabled';
  if (!cfg.token.includes(':')) return 'Telegram bot token should look like 123456:ABC-DEF...';
  if (cfg.allowedChatIds.length === 0) return 'At least one allowed Telegram chat ID is required';
  for (const id of cfg.allowedChatIds) {
    if (!CHAT_ID_RE.test(id)) return `Invalid Telegram chat ID "${id}" (expected numeric ID)`;
  }
  return undefined;
}

export function sanitiseTelegramReply(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const isControl = (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    out += isControl ? ' ' : raw[i];
  }
  return out
    .replace(/\r?\n+/g, '\n')
    .trim()
    .slice(0, 2000);
}

export function formatTelegramAlert(alert: TelegramAlert): string {
  const badge = alert.urgency === 'critical' ? '[CRITICAL]' : alert.urgency === 'warning' ? '[CONCLAVEHUB]' : '[INFO]';
  const cleanTitle = redactSecrets(alert.title).trim();
  const cleanBody = redactSecrets(alert.body).trim();
  const full = cleanBody ? `${badge} ${cleanTitle}\n\n${cleanBody}` : `${badge} ${cleanTitle}`;
  return full.length > MAX_MSG_CHARS ? `${full.slice(0, MAX_MSG_CHARS - 1)}…` : full;
}

export interface TelegramBridgeDeps {
  dataDir?: () => string;
  fetchImpl?: (url: URL, init?: RequestInit) => Promise<Response>;
  onInbound?: (msg: TelegramInboundMessage) => Promise<void>;
}

export class TelegramBridge {
  private cfg: TelegramConfig = { ...DEFAULT_TELEGRAM_CONFIG };
  private loaded = false;
  private polling = false;
  private pollAbort: AbortController | null = null;
  private offset = 0;
  private lastError: string | undefined;
  private lastSentAt: number | undefined;
  private lastReceivedAt: number | undefined;
  private readonly getDir: () => string;
  private readonly fetchImpl: (url: URL, init?: RequestInit) => Promise<Response>;
  private readonly onInbound?: (msg: TelegramInboundMessage) => Promise<void>;

  constructor(deps: TelegramBridgeDeps = {}) {
    this.getDir = deps.dataDir ?? getDataDir;
    this.fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
    this.onInbound = deps.onInbound;
  }

  private configPath(): string {
    return join(this.getDir(), CONFIG_FILE);
  }

  async ensureLoaded(): Promise<TelegramConfig> {
    if (this.loaded) return this.cfg;
    this.loaded = true;
    try {
      const raw = await fs.readFile(this.configPath(), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<TelegramConfig>;
      const openedToken = parsed.token ? (openSecret(this.getDir(), String(parsed.token)) ?? '') : '';
      this.cfg = {
        enabled: Boolean(parsed.enabled),
        token: openedToken,
        allowedChatIds: Array.isArray(parsed.allowedChatIds)
          ? parsed.allowedChatIds.map((x) => String(x).trim()).filter(Boolean)
          : [],
        workspaceId: typeof parsed.workspaceId === 'string' ? parsed.workspaceId.trim() : '',
        channel: typeof parsed.channel === 'string' && parsed.channel.trim() ? parsed.channel.trim() : 'general',
        scope: parsed.scope === 'all' ? 'all' : 'attention',
      };
      if (this.cfg.enabled && !telegramConfigProblem(this.cfg)) {
        this.startPolling();
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.lastError = 'Failed to read telegram.json';
      }
    }
    return this.cfg;
  }

  getPublicConfig(): Omit<TelegramConfig, 'token'> & { hasToken: boolean; maskedToken: string } {
    return {
      enabled: this.cfg.enabled,
      hasToken: Boolean(this.cfg.token),
      maskedToken: maskBotToken(this.cfg.token),
      allowedChatIds: [...this.cfg.allowedChatIds],
      workspaceId: this.cfg.workspaceId,
      channel: this.cfg.channel,
      scope: this.cfg.scope,
    };
  }

  status(): TelegramStatus {
    return {
      enabled: this.cfg.enabled,
      configured: Boolean(this.cfg.token && this.cfg.allowedChatIds.length > 0),
      polling: this.polling,
      allowedChatCount: this.cfg.allowedChatIds.length,
      workspaceId: this.cfg.workspaceId,
      channel: this.cfg.channel,
      scope: this.cfg.scope,
      ...(this.lastError ? { lastError: this.lastError } : {}),
      ...(this.lastSentAt ? { lastSentAt: this.lastSentAt } : {}),
      ...(this.lastReceivedAt ? { lastReceivedAt: this.lastReceivedAt } : {}),
    };
  }

  async updateConfig(patch: Partial<TelegramConfig>): Promise<TelegramStatus> {
    await this.ensureLoaded();
    const nextToken =
      patch.token === undefined ? this.cfg.token : patch.token === '__KEEP__' ? this.cfg.token : patch.token.trim();
    const next: TelegramConfig = {
      enabled: patch.enabled ?? this.cfg.enabled,
      token: nextToken,
      allowedChatIds:
        patch.allowedChatIds !== undefined
          ? patch.allowedChatIds.map((x) => String(x).trim()).filter(Boolean)
          : this.cfg.allowedChatIds,
      workspaceId: patch.workspaceId !== undefined ? patch.workspaceId.trim() : this.cfg.workspaceId,
      channel: patch.channel !== undefined ? patch.channel.trim() || 'general' : this.cfg.channel,
      scope: patch.scope === 'all' ? 'all' : patch.scope === 'attention' ? 'attention' : this.cfg.scope,
    };
    const problem = telegramConfigProblem(next);
    if (problem) throw new Error(problem);

    const dir = this.getDir();
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const stored = {
      ...next,
      token: next.token ? sealSecret(dir, next.token) : '',
    };
    const tmp = `${this.configPath()}.tmp.${process.pid}`;
    await fs.writeFile(tmp, JSON.stringify(stored, null, 2), { mode: 0o600 });
    await fs.rename(tmp, this.configPath());

    this.cfg = next;
    this.lastError = undefined;
    this.stop();
    if (this.cfg.enabled) this.startPolling();
    return this.status();
  }

  private async sendMessage(chatId: string, text: string): Promise<boolean> {
    if (!this.cfg.token) return false;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), SEND_TIMEOUT_MS);
    try {
      const res = await this.fetchImpl(new URL(`${API_BASE}/bot${this.cfg.token}/sendMessage`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        this.lastError = `Telegram API HTTP ${res.status}`;
        return false;
      }
      this.lastSentAt = Date.now();
      this.lastError = undefined;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message.replace(this.cfg.token, '[redacted]') : 'Network error';
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async notify(alert: TelegramAlert): Promise<number> {
    await this.ensureLoaded();
    if (!this.cfg.enabled || !this.cfg.token || this.cfg.allowedChatIds.length === 0) return 0;
    if (this.cfg.scope === 'attention' && alert.urgency === 'info') return 0;
    const text = formatTelegramAlert(alert);
    let sent = 0;
    for (const chatId of this.cfg.allowedChatIds) {
      if (await this.sendMessage(chatId, text)) sent++;
    }
    return sent;
  }

  async sendTest(): Promise<{ sent: number; total: number; error?: string }> {
    await this.ensureLoaded();
    if (!this.cfg.token || this.cfg.allowedChatIds.length === 0) {
      return { sent: 0, total: 0, error: 'Configure bot token and allowed chat IDs first' };
    }
    const text = formatTelegramAlert({
      event: 'test',
      title: 'ConclaveHub Telegram Bridge Connected',
      body: 'Replies sent from this chat route directly to your configured ConclaveHub workspace or pending Decision Gates.',
      urgency: 'warning',
    });
    let sent = 0;
    for (const chatId of this.cfg.allowedChatIds) {
      if (await this.sendMessage(chatId, text)) sent++;
    }
    return { sent, total: this.cfg.allowedChatIds.length, ...(this.lastError ? { error: this.lastError } : {}) };
  }

  private async transcribeVoiceFile(fileId: string): Promise<string | null> {
    const sttUrl = process.env.CONCLAVEHUB_STT_URL?.trim() || 'https://api.openai.com/v1/audio/transcriptions';
    const apiKey = process.env.CONCLAVEHUB_STT_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim() || '';
    if (!this.cfg.token || (!process.env.CONCLAVEHUB_STT_URL?.trim() && !apiKey)) return null;
    try {
      const metaRes = await this.fetchImpl(
        new URL(`${API_BASE}/bot${this.cfg.token}/getFile?file_id=${encodeURIComponent(fileId)}`),
        { signal: AbortSignal.timeout(SEND_TIMEOUT_MS) }
      );
      if (!metaRes.ok) return null;
      const meta = (await metaRes.json()) as { ok?: boolean; result?: { file_path?: string } };
      const filePath = meta?.result?.file_path;
      if (!filePath) return null;

      const fileRes = await this.fetchImpl(new URL(`${API_BASE}/file/bot${this.cfg.token}/${filePath}`), {
        signal: AbortSignal.timeout(15_000),
      });
      if (!fileRes.ok) return null;
      const audioBytes = await fileRes.arrayBuffer();
      const form = new FormData();
      const ext = filePath.split('.').pop() || 'ogg';
      form.append('file', new Blob([audioBytes], { type: 'audio/ogg' }), `voice.${ext}`);
      form.append('model', process.env.CONCLAVEHUB_STT_MODEL?.trim() || 'whisper-1');

      const sttRes = await this.fetchImpl(new URL(sttUrl), {
        method: 'POST',
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
        body: form,
        signal: AbortSignal.timeout(25_000),
      });
      if (!sttRes.ok) return null;
      const parsed = (await sttRes.json()) as { text?: string };
      return parsed.text?.trim() || null;
    } catch {
      return null;
    }
  }

  /** Process one batch of Telegram getUpdates results (exposed for unit tests). */
  async handleUpdates(
    updates: Array<{
      update_id?: number;
      message?: {
        message_id?: number;
        text?: string;
        caption?: string;
        voice?: { file_id?: string; duration?: number };
        audio?: { file_id?: string; duration?: number; title?: string };
        photo?: Array<{ file_id?: string }>;
        document?: { file_id?: string; file_name?: string; mime_type?: string };
        chat?: { id?: number | string };
        from?: { first_name?: string; username?: string };
      };
    }>
  ): Promise<number> {
    const allowed = new Set(this.cfg.allowedChatIds);
    let accepted = 0;
    for (const upd of updates) {
      if (typeof upd.update_id === 'number' && upd.update_id >= this.offset) {
        this.offset = upd.update_id + 1;
      }
      const msg = upd.message;
      const chatId = msg?.chat?.id !== undefined ? String(msg.chat.id) : '';
      if (!chatId || !allowed.has(chatId)) continue;
      let rawText = msg?.text ?? '';
      if (!rawText && msg?.voice?.file_id) {
        const transcript = await this.transcribeVoiceFile(msg.voice.file_id);
        const dur = typeof msg.voice.duration === 'number' ? `${msg.voice.duration}s` : 'audio';
        rawText = transcript ? `[Voice note] ${transcript}` : `[Voice note (${dur})]`;
        if (msg.caption) rawText += ` — ${msg.caption}`;
      } else if (!rawText && msg?.audio) {
        const label = msg.audio.title || 'audio';
        rawText = `[Audio: ${label}]${msg.caption ? ` ${msg.caption}` : ''}`;
      } else if (!rawText && Array.isArray(msg?.photo) && msg.photo.length > 0) {
        rawText = `[Photo]${msg.caption ? ` ${msg.caption}` : ''}`;
      } else if (!rawText && msg?.document) {
        const fname = msg.document.file_name || 'file';
        rawText = `[Document: ${fname}]${msg.caption ? ` ${msg.caption}` : ''}`;
      }
      const text = sanitiseTelegramReply(rawText);
      if (!text) continue;
      this.lastReceivedAt = Date.now();
      accepted++;
      if (this.onInbound) {
        await this.onInbound({
          chatId,
          senderName: msg?.from?.first_name || msg?.from?.username || `Telegram:${chatId}`,
          text,
          messageId: msg?.message_id ?? 0,
        }).catch(() => {});
      }
    }
    return accepted;
  }

  startPolling(): void {
    if (this.polling || !this.cfg.enabled || !this.cfg.token || !this.onInbound) return;
    this.polling = true;
    const ctrl = new AbortController();
    this.pollAbort = ctrl;
    void (async () => {
      let backoffMs = 2000;
      while (!ctrl.signal.aborted && this.polling) {
        try {
          const url = new URL(
            `${API_BASE}/bot${this.cfg.token}/getUpdates?timeout=${POLL_TIMEOUT_S}&offset=${this.offset}`
          );
          const res = await this.fetchImpl(url, { signal: ctrl.signal });
          if (!res.ok) {
            this.lastError = `Telegram poll HTTP ${res.status}`;
            await new Promise((r) => setTimeout(r, backoffMs));
            backoffMs = Math.min(backoffMs * 2, 60_000);
            continue;
          }
          const body = (await res.json()) as { ok?: boolean; result?: unknown[] };
          backoffMs = 2000;
          if (body.ok && Array.isArray(body.result) && body.result.length > 0) {
            await this.handleUpdates(body.result as Parameters<TelegramBridge['handleUpdates']>[0]);
          }
        } catch {
          if (ctrl.signal.aborted) break;
          await new Promise((r) => setTimeout(r, backoffMs));
          backoffMs = Math.min(backoffMs * 2, 60_000);
        }
      }
    })();
  }

  stop(): void {
    this.polling = false;
    this.pollAbort?.abort();
    this.pollAbort = null;
  }
}
