import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getClaudeBinaryPath } from './claude-cli-resolver.js';
import { resolveCodexBinaryPath } from './codex-cli-resolver.js';

export type CliAuthState = 'signed-in' | 'signed-out' | 'plan-required' | 'unknown';

export interface CliAuthStatus {
  state: CliAuthState;
  access?: 'API key' | 'ChatGPT' | 'Pro' | 'Max' | 'Team' | 'Enterprise';
}

const run = promisify(execFile);
const unknown: CliAuthStatus = { state: 'unknown' };
const claudePlans = new Map<string, CliAuthStatus['access']>([
  ['pro', 'Pro'],
  ['max', 'Max'],
  ['team', 'Team'],
  ['enterprise', 'Enterprise'],
]);

async function readStatus(binary: string, args: string[]) {
  try {
    return { code: 0, ...(await run(binary, args, { timeout: 5_000, maxBuffer: 32_768, windowsHide: true })) };
  } catch (error) {
    const result = error as { code?: number; stdout?: string; stderr?: string };
    if (result.code === 1) return { code: 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
    return null;
  }
}

async function claudeStatus(): Promise<CliAuthStatus> {
  const result = await readStatus(getClaudeBinaryPath(), ['auth', 'status']);
  if (!result) return unknown;
  try {
    const data = JSON.parse(result.stdout);
    if (data?.loggedIn === false) return { state: 'signed-out' };
    if (result.code !== 0 || data?.loggedIn !== true) return unknown;
    if (data.authMethod === 'api_key') return { state: 'signed-in', access: 'API key' };
    if (data.authMethod === 'claude.ai') {
      if (data.subscriptionType === 'free') return { state: 'plan-required' };
      const access = claudePlans.get(data.subscriptionType);
      if (access) return { state: 'signed-in', access };
    }
    return { state: 'signed-in' };
  } catch {
    return unknown;
  }
}

async function codexStatus(): Promise<CliAuthStatus> {
  const binary = resolveCodexBinaryPath();
  if (!binary) return unknown;
  const result = await readStatus(binary, ['login', 'status']);
  if (!result) return unknown;
  const output = `${result.stdout}\n${result.stderr}`;
  if (result.code === 1) return /^Not logged in\s*$/im.test(output) ? { state: 'signed-out' } : unknown;
  if (/^Logged in using ChatGPT\b/im.test(output)) return { state: 'signed-in', access: 'ChatGPT' };
  if (/^Logged in using (?:an? )?API key\b/im.test(output)) return { state: 'signed-in', access: 'API key' };
  return /^Logged in\b/im.test(output) ? { state: 'signed-in' } : unknown;
}

const probes = new Map<string, () => Promise<CliAuthStatus>>([
  ['claude', claudeStatus],
  ['codex', codexStatus],
]);

/** Only fixed stock probes may read auth status. Never expose their raw output. */
export async function probeCliAuth(id: string): Promise<CliAuthStatus> {
  return (await probes.get(id)?.()) ?? unknown;
}
