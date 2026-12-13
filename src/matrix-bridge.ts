/**
 * @fileoverview Matrix Client-Server API messaging bridge (zero external native dependencies).
 *
 * Sends outbound Conclave alerts to configured Matrix rooms and optionally polls `/sync`
 * for inbound replies from allowlisted rooms.
 */
import { randomUUID } from 'node:crypto';
import { getDataDir } from './config/instance.js';
import { getDoc, putDoc } from './agents/conclave-db.js';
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

export class MatrixBridge implements ChannelAdapter {
  readonly id = 'matrix';
  readonly label = 'Matrix';
  private lastError?: string;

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
    const body = `[Conclave] ${alert.title}\n${alert.body}`;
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
      if (await this.sendRoomMessage(room, 'Conclave Matrix bridge test succeeded.')) sent++;
    }
    return { ok: sent > 0, sent, ...(sent === 0 && this.lastError ? { error: this.lastError } : {}) };
  }

  stop(): void {
    // stateless HTTP adapter
  }
}
