/**
 * @fileoverview Automatic OS Sandbox Enforcement (`bwrap` / Docker, Community Edition).
 *
 * Reads `SecurityPolicyConfig` (`sandboxMode: 'off' | 'non-main' | 'all'`, `sandboxReadonlyMounts`)
 * and builds deterministic Linux Bubblewrap (`bwrap`) or Docker container execution wrappers for
 * CLI agent subprocesses when sandboxing is enabled.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { loadSecurityPolicy, shouldSandboxSession, type SecurityPolicyConfig } from './policy.js';

export type SandboxRuntimeKind = 'bwrap' | 'docker' | 'none';

export interface SandboxRuntimeInfo {
  bwrap: boolean;
  docker: boolean;
  preferred: SandboxRuntimeKind;
}

export interface SandboxWrappedCommand {
  sandboxed: boolean;
  runtime: SandboxRuntimeKind;
  command: string;
  args: string[];
  readonlyMounts: boolean;
  reason?: string;
}

function hasBinary(bin: string): boolean {
  try {
    const res = spawnSync('which', [bin], { stdio: 'ignore', timeout: 2000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

export function detectSandboxRuntime(): SandboxRuntimeInfo {
  const bwrap = process.platform === 'linux' && hasBinary('bwrap');
  const docker = hasBinary('docker');
  const preferred: SandboxRuntimeKind = bwrap ? 'bwrap' : docker ? 'docker' : 'none';
  return { bwrap, docker, preferred };
}

/**
 * Wrap a subprocess command with Linux `bwrap` or `docker run` when `policy.sandboxMode` requires
 * sandboxing for the given session kind. Pure & testable (pass `runtime` explicitly in unit tests).
 */
export function buildSandboxCommand(opts: {
  command: string;
  args: string[];
  cwd: string;
  sessionKind?: 'main' | 'cron' | 'bridge' | 'external';
  policy?: SecurityPolicyConfig;
  runtime?: 'auto' | SandboxRuntimeKind;
  dockerImage?: string;
}): SandboxWrappedCommand {
  const policy = opts.policy ?? loadSecurityPolicy();
  const kind = opts.sessionKind ?? 'main';
  if (!shouldSandboxSession(policy, kind)) {
    return {
      sandboxed: false,
      runtime: 'none',
      command: opts.command,
      args: [...opts.args],
      readonlyMounts: policy.sandboxReadonlyMounts,
      reason: `sandboxMode=${policy.sandboxMode} does not sandbox ${kind} sessions`,
    };
  }

  const chosen: SandboxRuntimeKind =
    opts.runtime && opts.runtime !== 'auto' ? opts.runtime : detectSandboxRuntime().preferred;
  const absCwd = resolve(opts.cwd);
  const ro = policy.sandboxReadonlyMounts;

  if (chosen === 'bwrap') {
    const bwrapArgs = [
      '--die-with-parent',
      '--unshare-pid',
      '--unshare-ipc',
      '--proc',
      '/proc',
      '--dev',
      '/dev',
      '--tmpfs',
      '/tmp',
      '--ro-bind',
      '/usr',
      '/usr',
      '--ro-bind',
      '/bin',
      '/bin',
      '--ro-bind',
      '/lib',
      '/lib',
      ro ? '--ro-bind' : '--bind',
      absCwd,
      absCwd,
      '--chdir',
      absCwd,
      '--',
      opts.command,
      ...opts.args,
    ];
    return {
      sandboxed: true,
      runtime: 'bwrap',
      command: 'bwrap',
      args: bwrapArgs,
      readonlyMounts: ro,
    };
  }

  if (chosen === 'docker') {
    const image = opts.dockerImage?.trim() || process.env.CONCLAVEHUB_SANDBOX_IMAGE?.trim() || 'node:22-bookworm-slim';
    const mountSpec = `${absCwd}:/workspace${ro ? ':ro' : ''}`;
    const dockerArgs = [
      'run',
      '--rm',
      '--init',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=256',
      '--memory=1g',
      '-v',
      mountSpec,
      '-w',
      '/workspace',
      image,
      opts.command,
      ...opts.args,
    ];
    return {
      sandboxed: true,
      runtime: 'docker',
      command: 'docker',
      args: dockerArgs,
      readonlyMounts: ro,
    };
  }

  return {
    sandboxed: false,
    runtime: 'none',
    command: opts.command,
    args: [...opts.args],
    readonlyMounts: ro,
    reason: 'Neither bwrap nor docker is available on host PATH',
  };
}
