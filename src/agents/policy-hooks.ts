/**
 * @fileoverview Org-enforced DLP & compliance pre-tool policy hooks stub (ConclaveHub Pro feature).
 *
 * Full admin-locked pre-tool policy enforcement lives in `conclavehub-pro/src/agents/policy-hooks.ts`.
 */
import { AgentStoreError } from './agent-store.js';

export interface OrgPolicyRule {
  id: string;
  name: string;
  toolPattern: string;
  argBlockPattern?: string;
  action: 'deny' | 'require_approval';
  enabled: boolean;
  createdAt: number;
}

export interface OrgPolicyDecision {
  allow: boolean;
  reason?: string;
  policyName?: string;
}

const proRequired = () => new AgentStoreError('Organization policy hooks require ConclaveHub Pro', 'forbidden');

export async function runOrgBeforeToolPolicy(_ctx: {
  tool: string;
  args: Record<string, unknown>;
  agentId?: string;
  sessionId?: string;
  username?: string;
}): Promise<OrgPolicyDecision> {
  return { allow: true };
}

export function listOrgPolicyRules(): OrgPolicyRule[] {
  throw proRequired();
}

export function createOrgPolicyRule(_input: unknown): OrgPolicyRule {
  throw proRequired();
}

export function deleteOrgPolicyRule(_id: string): boolean {
  throw proRequired();
}
