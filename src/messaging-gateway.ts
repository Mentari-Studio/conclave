/**
 * @fileoverview Pluggable External Messaging Gateway (OpenClaw / Hermes-style channel abstraction).
 *
 * Unifies outbound notifications and status reporting across all configured external messaging
 * channels (Discord, Telegram, and any future adapter) behind one small interface.
 */
import type { WebhookUrgency } from './types/push.js';

export interface GatewayMessage {
  event: string;
  title: string;
  body: string;
  urgency: WebhookUrgency;
  workspaceId?: string;
  sessionId?: string;
  sessionName?: string;
}

export interface ChannelAdapterStatus {
  id: string;
  label: string;
  enabled: boolean;
  configured: boolean;
  connected: boolean;
  detail?: string;
}

export interface ChannelAdapter {
  readonly id: string;
  readonly label: string;
  status(): ChannelAdapterStatus;
  notify(msg: GatewayMessage): Promise<void>;
  stop(): void;
}

export class MessagingGateway {
  private readonly adapters = new Map<string, ChannelAdapter>();

  register(adapter: ChannelAdapter): void {
    this.adapters.set(adapter.id, adapter);
  }

  get(id: string): ChannelAdapter | undefined {
    return this.adapters.get(id);
  }

  listStatuses(): ChannelAdapterStatus[] {
    return [...this.adapters.values()].map((a) => a.status());
  }

  async notifyAll(msg: GatewayMessage): Promise<void> {
    await Promise.allSettled([...this.adapters.values()].map((a) => a.notify(msg)));
  }

  stopAll(): void {
    for (const adapter of this.adapters.values()) {
      try {
        adapter.stop();
      } catch {
        /* best-effort shutdown */
      }
    }
  }
}
