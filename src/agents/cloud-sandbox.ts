/**
 * @fileoverview Cloud Sandbox Execution Providers (E2B, Daytona, Modal) stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/agents/cloud-sandbox.ts` (`cloud-sandboxes`).
 */
import { AgentStoreError } from './agent-store.js';

export type CloudSandboxProvider = 'e2b' | 'daytona' | 'modal';

export interface CloudSandboxPublicConfig {
  enabled: boolean;
  provider: CloudSandboxProvider;
  endpointUrl: string;
  templateId: string;
  hasApiKey: boolean;
  timeoutMs: number;
}

export interface CloudSandboxExecResult {
  provider: CloudSandboxProvider;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const proRequired = () =>
  new AgentStoreError('Cloud sandboxes (E2B, Daytona, Modal) require ConclaveHub Pro', 'forbidden');

export function getCloudSandboxConfig(): CloudSandboxPublicConfig {
  throw proRequired();
}

export function saveCloudSandboxConfig(_patch: unknown): CloudSandboxPublicConfig {
  throw proRequired();
}

export async function execInCloudSandbox(
  _input: { command: string; cwd?: string; timeoutMs?: number },
  _fetchImpl?: typeof fetch
): Promise<CloudSandboxExecResult> {
  throw proRequired();
}
