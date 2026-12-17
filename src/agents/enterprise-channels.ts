/**
 * @fileoverview Enterprise Messaging Connectors (MS Teams, Google Chat) stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/agents/enterprise-channels.ts` (`enterprise-channels`).
 */
import { AgentStoreError } from './agent-store.js';

export interface EnterpriseChannelPublic {
  id: string;
  kind: 'msteams' | 'google-chat';
  name: string;
  enabled: boolean;
  hasWebhookUrl: boolean;
  workspaceId: string;
  channel: string;
  allowedEmails: string[];
}

const proRequired = () => new AgentStoreError('Enterprise messaging connectors require ConclaveHub Pro', 'forbidden');

export function listEnterpriseChannels(): EnterpriseChannelPublic[] {
  throw proRequired();
}

export function upsertEnterpriseChannel(_input: unknown): EnterpriseChannelPublic {
  throw proRequired();
}

export function deleteEnterpriseChannel(_id: string): boolean {
  throw proRequired();
}

export async function sendEnterpriseAlert(
  _alert: { title: string; body: string; urgency: string },
  _fetchImpl?: typeof fetch
): Promise<{ sent: number }> {
  return { sent: 0 };
}

export async function testEnterpriseChannel(
  _id: string,
  _fetchImpl?: typeof fetch
): Promise<{ ok: boolean; error?: string }> {
  throw proRequired();
}

export function parseEnterpriseInbound(
  _id: string,
  _payload: unknown
): { provider: 'msteams' | 'google-chat'; sender: string; text: string; workspaceId: string; channel: string } | null {
  throw proRequired();
}
