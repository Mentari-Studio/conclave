/**
 * @fileoverview Zero-VPN TLS Relay Tunnel stub (Conclave Pro feature).
 */

import type { FastifyInstance } from 'fastify';

export interface RelayTunnelStatus {
  configured: boolean;
  proRequired: boolean;
  connected: boolean;
  relayUrl?: string;
  publicUrl?: string;
  reconnectAttempts: number;
  lastError?: string;
}

export interface RelayTunnelConfig {
  configured: boolean;
  relayUrl: string;
  token: string;
  publicUrl: string;
}

export function getRelayTunnelConfig(): RelayTunnelConfig {
  return { configured: false, relayUrl: '', token: '', publicUrl: '' };
}

export class RelayTunnelClient {
  constructor(_app: FastifyInstance) {}

  status(): RelayTunnelStatus {
    return {
      configured: false,
      proRequired: true,
      connected: false,
      reconnectAttempts: 0,
      lastError: 'Conclave Pro required for Zero-VPN TLS relay',
    };
  }

  start(): void {}

  stop(): void {}
}
