/**
 * @fileoverview Matrix Client-Server API messaging bridge (zero external native dependencies).
 *
 * Sends outbound ConclaveHub alerts to configured Matrix rooms and optionally polls `/sync`
 * for inbound replies from allowlisted rooms.
 */
import { randomUUID } from 'node:crypto';
import { getDataDir } from './config/instance.js';
import { getDoc, putDoc } from './agents/conclavehub-db.js';
import { openSecret, sealSecret } from './secret-box.js';
import type { ChannelAdapter, ChannelAdapterStatus, GatewayMessage } from './messaging-gateway.js';

export interface StoredMatrixConfig {
  enabled: boolean;
  homeserverUrl: string;
  accessTokenEnc?: string;
  roomIds: string[];
  workspaceId: string;
  channel: string;
  scope: 'all' | 'attention';
}

export interface MatrixInboundMessage {
  roomId: string;
  sender: string;
  text: string;
  workspaceId: string;
  channel: string;
}

export class MatrixBridge implements ChannelAdapter {
  readonly id = 'matrix';
  readonly label = 'Matrix';
  private lastError?: string;
  private syncToken?: string;
  private selfUserId?: string;
  private polling = false;
  private pollAbort: AbortController | null = null;
  private readonly seenEvents = new Set<string>();

  constructor(private readonly deps: { onInbound?: (msg: MatrixInboundMessage) => Promise<void> | void } = {}) {}

  private readConfig(): StoredMatrixConfig {
    const raw = getDoc<StoredMatrixConfig>('matrix-config', 'global');
    return {
      enabled: !!raw?.enabled,
      homeserverUrl: raw?.homeserverUrl ?? '',
      accessTokenEnc: raw?.accessTokenEnc,
      roomIds: Array.isArray(raw?.roomIds) ? raw.roomIds : [],
      workspaceId: raw?.workspaceId ?? '',
      channel: raw?.channel ?? 'general',
      scope: raw?.scope === 'all' ? 'all' : 'attention',
    };
  }

  private accessToken(cfg: StoredMatrixConfig): string | undefined {
    return cfg.accessTokenEnc ? openSecret(getDataDir(), cfg.accessTokenEnc) : undefined;
  }

  getPublicConfig() {
    const cfg = this.readConfig();
    return {
      enabled: cfg.enabled,
      homeserverUrl: cfg.homeserverUrl,
      hasAccessToken: !!cfg.accessTokenEnc,
      roomIds: cfg.roomIds,
      workspaceId: cfg.workspaceId,
      channel: cfg.channel,
      scope: cfg.scope,
    };
  }

  updateConfig(patch: {
    enabled?: boolean;
    homeserverUrl?: string;
    accessToken?: string;
    roomIds?: string[];
    workspaceId?: string;
    channel?: string;
    scope?: 'all' | 'attention';
  }): ChannelAdapterStatus {
    const cur = this.readConfig();
    const next: StoredMatrixConfig = {
      ...cur,
      ...(typeof patch.enabled === 'boolean' ? { enabled: patch.enabled } : {}),
      ...(typeof patch.homeserverUrl === 'string'
        ? { homeserverUrl: patch.homeserverUrl.trim().replace(/\/+$/, '') }
        : {}),
      ...(Array.isArray(patch.roomIds) ? { roomIds: patch.roomIds.map((r) => r.trim()).filter(Boolean) } : {}),
      ...(typeof patch.workspaceId === 'string' ? { workspaceId: patch.workspaceId.trim() } : {}),
      ...(typeof patch.channel === 'string' && patch.channel.trim() ? { channel: patch.channel.trim() } : {}),
      ...(patch.scope === 'all' || patch.scope === 'attention' ? { scope: patch.scope } : {}),
    };
    if (patch.accessToken && patch.accessToken !== '__KEEP__') {
      next.accessTokenEnc = sealSecret(getDataDir(), patch.accessToken.trim());
    }
    putDoc('matrix-config', 'global', next);
    return this.status();
  }

  status(): ChannelAdapterStatus {
    const cfg = this.readConfig();
    const configured = !!cfg.homeserverUrl && !!cfg.accessTokenEnc && cfg.roomIds.length > 0;
    return {
      id: this.id,
      label: this.label,
      enabled: cfg.enabled,
      configured,
      connected: cfg.enabled && configured,
      detail: this.lastError || `${cfg.roomIds.length} room(s)`,
    };
  }

  async sendRoomMessage(roomId: string, body: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
    const cfg = this.readConfig();
    const token = this.accessToken(cfg);
    if (!cfg.homeserverUrl || !token) return false;
    const txnId = randomUUID();
    const url = `${cfg.homeserverUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${encodeURIComponent(txnId)}`;
    try {
      const res = await fetchImpl(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ msgtype: 'm.text', body: body.slice(0, 4000) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.lastError = `Matrix HTTP ${res.status}`;
        return false;
      }
      this.lastError = undefined;
      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'network error';
      return false;
    }
  }

  async notify(alert: GatewayMessage): Promise<void> {
    const cfg = this.readConfig();
    if (!cfg.enabled || cfg.roomIds.length === 0) return;
    if (cfg.scope === 'attention' && alert.urgency === 'info') return;
    const body = `[ConclaveHub] ${alert.title}\n${alert.body}`;
    for (const room of cfg.roomIds) {
      await this.sendRoomMessage(room, body);
    }
  }

  async sendTest(): Promise<{ ok: boolean; sent: number; error?: string }> {
    const cfg = this.readConfig();
    if (!cfg.homeserverUrl || !cfg.accessTokenEnc) {
      return { ok: false, sent: 0, error: 'Configure Matrix homeserver URL and access token first.' };
    }
    if (cfg.roomIds.length === 0) return { ok: false, sent: 0, error: 'Add at least one Matrix room ID first.' };
    let sent = 0;
    for (const room of cfg.roomIds) {
      if (await this.sendRoomMessage(room, 'ConclaveHub Matrix bridge test succeeded.')) sent++;
    }
    return { ok: sent > 0, sent, ...(sent === 0 && this.lastError ? { error: this.lastError } : {}) };
  }

  async pollSyncOnce(fetchImpl: typeof fetch = fetch): Promise<{ processed: number }> {
    const cfg = this.readConfig();
    const token = this.accessToken(cfg);
    if (!cfg.enabled || !cfg.homeserverUrl || !token || cfg.roomIds.length === 0) return { processed: 0 };
    const headers = { authorization: `Bearer ${token}` };
    if (!this.selfUserId) {
      const who = await fetchImpl(`${cfg.homeserverUrl}/_matrix/client/v3/account/whoami`, {
        headers,
        signal: AbortSignal.timeout(8000),
      }).catch(() => undefined);
      if (who?.ok) {
        const d = (await who.json().catch(() => ({}))) as { user_id?: string };
        if (d.user_id) this.selfUserId = d.user_id;
      }
    }
    const qs = this.syncToken ? `?timeout=15000&since=${encodeURIComponent(this.syncToken)}` : '?timeout=0';
    const res = await fetchImpl(`${cfg.homeserverUrl}/_matrix/client/v3/sync${qs}`, {
      headers,
      signal: this.pollAbort?.signal ?? AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      this.lastError = `Matrix sync HTTP ${res.status}`;
      return { processed: 0 };
    }
    const data = (await res.json().catch(() => ({}))) as {
      next_batch?: string;
      rooms?: {
        join?: Record<
          string,
          {
            timeline?: {
              events?: Array<{
                event_id?: string;
                type?: string;
                sender?: string;
                content?: { body?: string; msgtype?: string };
              }>;
            };
          }
        >;
      };
    };
    const initial = !this.syncToken;
    if (data.next_batch) this.syncToken = data.next_batch;
    if (initial) return { processed: 0 }; // skip historical backlog on first sync
    const allowed = new Set(cfg.roomIds);
    let processed = 0;
    for (const [roomId, room] of Object.entries(data.rooms?.join ?? {})) {
      if (!allowed.has(roomId)) continue;
      for (const ev of room.timeline?.events ?? []) {
        if (ev.type !== 'm.room.message' || !ev.content?.body) continue;
        if (this.selfUserId && ev.sender === this.selfUserId) continue;
        if (ev.event_id) {
          if (this.seenEvents.has(ev.event_id)) continue;
          this.seenEvents.add(ev.event_id);
          if (this.seenEvents.size > 500) {
            const first = this.seenEvents.values().next().value;
            if (first) this.seenEvents.delete(first);
          }
        }
        await this.deps.onInbound?.({
          roomId,
          sender: ev.sender || 'matrix-user',
          text: String(ev.content.body).slice(0, 4000),
          workspaceId: cfg.workspaceId,
          channel: cfg.channel,
        });
        processed++;
      }
    }
    this.lastError = undefined;
    return { processed };
  }

  start(): void {
    if (this.polling || !this.deps.onInbound) return;
    const cfg = this.readConfig();
    if (!cfg.enabled || !cfg.homeserverUrl || !cfg.accessTokenEnc || cfg.roomIds.length === 0) return;
    this.polling = true;
    this.pollAbort = new AbortController();
    void (async () => {
      while (this.polling) {
        try {
          await this.pollSyncOnce();
        } catch {
          await new Promise((r) => setTimeout(r, 5000));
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
