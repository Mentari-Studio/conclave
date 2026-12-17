/**
 * @fileoverview WhatsApp Business Cloud API two-way messaging bridge with 6-digit DM pairing.
 *
 * Uses Meta's official Graph API + webhook verification (zero headless browser or QR binary deps):
 *   - Outbound: sends formatted alerts & Decision Gates to allowlisted E.164 phone numbers.
 *   - Inbound: verifies optional HMAC-SHA256 `X-Hub-Signature-256`, enforces allowlist, and issues
 *     a 6-digit pairing code to unknown numbers so the owner can approve them in ConclaveHub Settings.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { getDataDir } from './config/instance.js';
import { getDoc, putDoc } from './agents/conclavehub-db.js';
import { openSecret, sealSecret } from './secret-box.js';
import type { ChannelAdapter, ChannelAdapterStatus, GatewayMessage } from './messaging-gateway.js';

export interface StoredWhatsAppConfig {
  enabled: boolean;
  accessTokenEnc?: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecretEnc?: string;
  allowedNumbers: string[];
  workspaceId: string;
  channel: string;
  scope: 'all' | 'attention';
}

export interface PendingPairing {
  code: string;
  from: string;
  name?: string;
  createdAt: number;
}

const PAIRING_TTL_MS = 15 * 60_000;
const GRAPH_VERSION = 'v20.0';

function normalizePhone(raw: string): string {
  return raw.replace(/[^\d]/g, '').slice(0, 20);
}

export class WhatsAppBridge implements ChannelAdapter {
  readonly id = 'whatsapp';
  readonly label = 'WhatsApp Business Cloud';
  private pendingPairings = new Map<string, PendingPairing>();
  private lastError?: string;
  private onInbound?: (msg: { from: string; text: string; workspaceId: string; channel: string }) => Promise<void>;

  constructor(opts?: {
    onInbound?: (msg: { from: string; text: string; workspaceId: string; channel: string }) => Promise<void>;
  }) {
    this.onInbound = opts?.onInbound;
  }

  private readConfig(): StoredWhatsAppConfig {
    const raw = getDoc<StoredWhatsAppConfig>('whatsapp-config', 'global');
    return {
      enabled: !!raw?.enabled,
      accessTokenEnc: raw?.accessTokenEnc,
      phoneNumberId: raw?.phoneNumberId ?? '',
      verifyToken: raw?.verifyToken ?? 'conclavehub-whatsapp-verify',
      appSecretEnc: raw?.appSecretEnc,
      allowedNumbers: Array.isArray(raw?.allowedNumbers) ? raw.allowedNumbers : [],
      workspaceId: raw?.workspaceId ?? '',
      channel: raw?.channel ?? 'general',
      scope: raw?.scope === 'all' ? 'all' : 'attention',
    };
  }

  private accessToken(cfg: StoredWhatsAppConfig): string | undefined {
    return cfg.accessTokenEnc ? openSecret(getDataDir(), cfg.accessTokenEnc) : undefined;
  }

  private appSecret(cfg: StoredWhatsAppConfig): string | undefined {
    return cfg.appSecretEnc ? openSecret(getDataDir(), cfg.appSecretEnc) : undefined;
  }

  getPublicConfig() {
    const cfg = this.readConfig();
    this.prunePairings();
    return {
      enabled: cfg.enabled,
      hasAccessToken: !!cfg.accessTokenEnc,
      hasAppSecret: !!cfg.appSecretEnc,
      phoneNumberId: cfg.phoneNumberId,
      verifyToken: cfg.verifyToken,
      allowedNumbers: cfg.allowedNumbers,
      workspaceId: cfg.workspaceId,
      channel: cfg.channel,
      scope: cfg.scope,
      pendingPairings: [...this.pendingPairings.values()],
    };
  }

  updateConfig(patch: {
    enabled?: boolean;
    accessToken?: string;
    appSecret?: string;
    phoneNumberId?: string;
    verifyToken?: string;
    allowedNumbers?: string[];
    workspaceId?: string;
    channel?: string;
    scope?: 'all' | 'attention';
  }): ChannelAdapterStatus {
    const cur = this.readConfig();
    const next: StoredWhatsAppConfig = {
      ...cur,
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
      ...(typeof patch.phoneNumberId === 'string' ? { phoneNumberId: patch.phoneNumberId.trim() } : {}),
      ...(typeof patch.verifyToken === 'string' && patch.verifyToken.trim()
        ? { verifyToken: patch.verifyToken.trim() }
        : {}),
      ...(Array.isArray(patch.allowedNumbers)
        ? { allowedNumbers: patch.allowedNumbers.map(normalizePhone).filter(Boolean) }
        : {}),
      ...(typeof patch.workspaceId === 'string' ? { workspaceId: patch.workspaceId.trim() } : {}),
      ...(typeof patch.channel === 'string' && patch.channel.trim() ? { channel: patch.channel.trim() } : {}),
      ...(patch.scope === 'all' || patch.scope === 'attention' ? { scope: patch.scope } : {}),
    };
    if (patch.accessToken && patch.accessToken !== '__KEEP__') {
      next.accessTokenEnc = sealSecret(getDataDir(), patch.accessToken.trim());
    }
    if (patch.appSecret && patch.appSecret !== '__KEEP__') {
      next.appSecretEnc = sealSecret(getDataDir(), patch.appSecret.trim());
    }
    putDoc('whatsapp-config', 'global', next);
    return this.status();
  }

  status(): ChannelAdapterStatus {
    const cfg = this.readConfig();
    const configured = !!cfg.accessTokenEnc && !!cfg.phoneNumberId;
    return {
      id: this.id,
      label: this.label,
      enabled: cfg.enabled,
      configured,
      connected: cfg.enabled && configured,
      detail: this.lastError || `${cfg.allowedNumbers.length} paired number(s)`,
    };
  }

  private prunePairings(): void {
    const now = Date.now();
    for (const [code, p] of this.pendingPairings) {
      if (now - p.createdAt > PAIRING_TTL_MS) this.pendingPairings.delete(code);
    }
  }

  approvePairing(code: string): { approved: boolean; number?: string } {
    this.prunePairings();
    const p = this.pendingPairings.get(code.trim());
    if (!p) return { approved: false };
    this.pendingPairings.delete(p.code);
    const cur = this.readConfig();
    const numbers = Array.from(new Set([...cur.allowedNumbers, p.from]));
    this.updateConfig({ allowedNumbers: numbers });
    return { approved: true, number: p.from };
  }

  verifyWebhookChallenge(query: Record<string, unknown>): { ok: boolean; challenge?: string } {
    const cfg = this.readConfig();
    if (query['hub.mode'] === 'subscribe' && query['hub.verify_token'] === cfg.verifyToken) {
      return { ok: true, challenge: String(query['hub.challenge'] ?? '') };
    }
    return { ok: false };
  }

  verifySignature(rawBody: string, header?: string): boolean {
    const cfg = this.readConfig();
    const secret = this.appSecret(cfg);
    if (!secret) return true;
    if (!header?.startsWith('sha256=')) return false;
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    const actual = header.slice(7).trim();
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'));
  }

  async sendText(to: string, body: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const cfg = this.readConfig();
    const token = this.accessToken(cfg);
    if (!token || !cfg.phoneNumberId) return false;
    try {
      const res = await fetchImpl(`https://graph.facebook.com/${GRAPH_VERSION}/${cfg.phoneNumberId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: normalizePhone(to),
          type: 'text',
          text: { body: body.slice(0, 4000) },
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.lastError = `WhatsApp HTTP ${res.status}`;
        return false;
      }
      this.lastError = undefined;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'network error';
      return false;
    }
  }

  async handleInboundWebhook(
    payload: unknown,
    fetchImpl: typeof fetch = fetch
  ): Promise<{ processed: number; pairedPrompts: number }> {
    const cfg = this.readConfig();
    if (!cfg.enabled) return { processed: 0, pairedPrompts: 0 };
    const root = payload as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
            messages?: Array<{
              from?: string;
              type?: string;
              text?: { body?: string };
              audio?: { id?: string; voice?: boolean };
              image?: { id?: string; caption?: string };
              document?: { id?: string; filename?: string; caption?: string };
            }>;
          };
        }>;
      }>;
    };
    let processed = 0;
    let pairedPrompts = 0;
    for (const entry of root?.entry ?? []) {
      for (const ch of entry.changes ?? []) {
        const val = ch.value;
        const contacts = new Map((val?.contacts ?? []).map((c) => [normalizePhone(c.wa_id ?? ''), c.profile?.name]));
        for (const msg of val?.messages ?? []) {
          const from = normalizePhone(msg.from ?? '');
          let text = msg.text?.body?.trim() ?? '';
          if (!text && msg.type === 'audio') {
            text = msg.audio?.voice ? '[Voice note]' : '[Audio message]';
          } else if (!text && msg.type === 'image') {
            text = `[Image]${msg.image?.caption ? ` ${msg.image.caption.trim()}` : ''}`;
          } else if (!text && msg.type === 'document') {
            const fname = msg.document?.filename || 'file';
            text = `[Document: ${fname}]${msg.document?.caption ? ` ${msg.document.caption.trim()}` : ''}`;
          }
          if (!from || !text) continue;
          if (!cfg.allowedNumbers.includes(from)) {
            this.prunePairings();
            const existing = [...this.pendingPairings.values()].find((p) => p.from === from);
            const code = existing?.code ?? String(randomInt(100000, 999999));
            if (!existing) {
              this.pendingPairings.set(code, { code, from, name: contacts.get(from), createdAt: Date.now() });
            }
            await this.sendText(
              from,
              `ConclaveHub DM pairing required. Approve code ${code} in Settings -> Channels -> WhatsApp.`,
              fetchImpl
            );
            pairedPrompts++;
            continue;
          }
          await this.onInbound?.({ from, text, workspaceId: cfg.workspaceId, channel: cfg.channel });
          processed++;
        }
      }
    }
    return { processed, pairedPrompts };
  }

  async notify(alert: GatewayMessage): Promise<void> {
    const cfg = this.readConfig();
    if (!cfg.enabled || cfg.allowedNumbers.length === 0) return;
    if (cfg.scope === 'attention' && alert.urgency === 'info') return;
    const text = `[ConclaveHub] ${alert.title}\n${alert.body}`;
    for (const num of cfg.allowedNumbers) {
      await this.sendText(num, text);
    }
  }

  async sendTest(): Promise<{ ok: boolean; sent: number; error?: string }> {
    const cfg = this.readConfig();
    if (!cfg.accessTokenEnc || !cfg.phoneNumberId) {
      return { ok: false, sent: 0, error: 'Configure WhatsApp access token and Phone Number ID first.' };
    }
    if (cfg.allowedNumbers.length === 0) {
      return { ok: false, sent: 0, error: 'Add at least one allowed phone number first.' };
    }
    let sent = 0;
    for (const num of cfg.allowedNumbers) {
      if (await this.sendText(num, 'ConclaveHub WhatsApp Business Cloud gateway test succeeded.')) sent++;
    }
    return { ok: sent > 0, sent, ...(sent === 0 && this.lastError ? { error: this.lastError } : {}) };
  }

  stop(): void {
    this.pendingPairings.clear();
  }
}
