/**
 * @fileoverview Safe, cross-platform ConclaveHub web server restart triggered from the Web UI.
 *
 * Supports every way ConclaveHub is run:
 * - Linux systemd user service (`systemctl --user restart conclavehub.service`)
 * - macOS LaunchAgent (`launchctl kickstart -k gui/<uid>/<label>`)
 * - macOS KeepAlive LaunchDaemon & Docker container (graceful shutdown + exit 0 so supervisor relaunches)
 * - Standalone (`conclavehub web`) or detached background daemon (`conclavehub web -d`):
 *   spawns a tiny detached Node handoff helper that waits for this PID to exit and release
 *   the port, then relaunches the exact same command (appending to `~/.conclavehub/web.log` and
 *   updating `~/.conclavehub/web.pid` when running in daemon mode).
 *
 * Pure planning helpers are exported separately for unit testing without killing Vitest.
 */

import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { LAUNCHD_LABEL, SYSTEMD_UNIT } from '../config/service-names.js';
import { logFilePath, pidFilePath, readPidFile } from '../daemon-control.js';
import { detectSupervisor } from './self-update.js';
import type { SupervisorKind } from '../types/update.js';
import { getErrorMessage } from '../types.js';

const require = createRequire(import.meta.url);
const { version: APP_VERSION } = require('../../package.json') as { version: string };

export type ServerRunMode = 'systemd' | 'launchd' | 'launchd-daemon' | 'docker' | 'daemon' | 'standalone';

export interface ServerRuntimeInfo {
  pid: number;
  startedAt: number;
  uptimeSec: number;
  version: string;
  supervisor: SupervisorKind;
  runMode: ServerRunMode;
  canRestart: boolean;
  pidFile: string;
  logPath: string;
}

export type RestartPlan =
  | {
      strategy: 'systemd';
      command: string;
      args: string[];
      selfExit: false;
      label: string;
    }
  | {
      strategy: 'launchd';
      command: string;
      args: string[];
      selfExit: false;
      label: string;
    }
  | {
      strategy: 'exit-for-supervisor';
      selfExit: true;
      label: string;
    }
  | {
      strategy: 'detached-respawn';
      command: string;
      args: string[];
      cwd: string;
      pidFile: string | null;
      logPath: string;
      oldPid: number;
      selfExit: true;
      label: string;
    };

export interface PlanRestartInput {
  supervisor: SupervisorKind;
  pid: number;
  execPath: string;
  execArgv: readonly string[];
  argv: readonly string[];
  cwd: string;
  pidFile: string;
  logPath: string;
  isDaemonPidfile: boolean;
  uid?: number;
}

export type TriggerRestartResult =
  | {
      ok: true;
      plan: RestartPlan;
      dryRun: boolean;
    }
  | {
      ok: false;
      code: 'disabled' | 'in-flight' | 'error';
      message: string;
    };

const RESPAWN_CFG_ENV = 'CONCLAVEHUB_RESPAWN_CFG';
const DEFAULT_RESTART_DELAY_MS = 250;
const SHUTDOWN_FORCE_EXIT_MS = 4_000;

let restartInFlight = false;

export function isWebRestartEnabled(): boolean {
  return process.env.CONCLAVEHUB_DISABLE_WEB_RESTART !== '1';
}

export function resolveRunMode(supervisor: SupervisorKind, isDaemonPidfile: boolean): ServerRunMode {
  switch (supervisor) {
    case 'systemd':
      return 'systemd';
    case 'launchd':
      return 'launchd';
    case 'launchd-daemon':
      return 'launchd-daemon';
    case 'docker-compose':
      return 'docker';
    default:
      return isDaemonPidfile ? 'daemon' : 'standalone';
  }
}

/**
 * Confirm that `detectSupervisor() === 'systemd'` actually supervises THIS process
 * (not an unrelated systemd instance running on another port). Systemd always sets
 * `INVOCATION_ID` for its child processes; if absent, verify `MainPID` matches us.
 */
function resolveEffectiveSupervisor(detected: SupervisorKind = detectSupervisor()): SupervisorKind {
  if (detected !== 'systemd') return detected;
  if (process.env.INVOCATION_ID) return 'systemd';
  try {
    const mainPid = execFileSync('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', SYSTEMD_UNIT], {
      encoding: 'utf-8',
      timeout: 3_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (mainPid === String(process.pid)) return 'systemd';
  } catch {
    /* fall through to standalone/daemon */
  }
  return 'none';
}

export function getServerRuntimeInfo(serverStartTime: number): ServerRuntimeInfo {
  const supervisor = resolveEffectiveSupervisor();
  const isDaemonPidfile = supervisor === 'none' && readPidFile() === process.pid;
  return {
    pid: process.pid,
    startedAt: serverStartTime,
    uptimeSec: Math.max(0, Math.floor((Date.now() - serverStartTime) / 1000)),
    version: APP_VERSION,
    supervisor,
    runMode: resolveRunMode(supervisor, isDaemonPidfile),
    canRestart: isWebRestartEnabled(),
    pidFile: pidFilePath(),
    logPath: logFilePath(),
  };
}

/**
 * Strip `-d` / `--daemon` from CLI args so a respawned server runs directly
 * inside the detached helper instead of double-forking through daemon-control.
 */
export function stripDaemonFlags(args: readonly string[]): string[] {
  return args.filter((arg) => arg !== '-d' && arg !== '--daemon');
}

/** Pure restart planner — determines how to restart without performing side effects. */
export function planServerRestart(input: PlanRestartInput): RestartPlan {
  if (input.supervisor === 'systemd') {
    return {
      strategy: 'systemd',
      command: 'systemctl',
      args: ['--user', 'restart', SYSTEMD_UNIT],
      selfExit: false,
      label: 'systemd user service',
    };
  }
  if (input.supervisor === 'launchd') {
    const uid = input.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
    return {
      strategy: 'launchd',
      command: 'launchctl',
      args: ['kickstart', '-k', `gui/${uid}/${LAUNCHD_LABEL}`],
      selfExit: false,
      label: 'macOS LaunchAgent',
    };
  }
  if (input.supervisor === 'launchd-daemon') {
    return {
      strategy: 'exit-for-supervisor',
      selfExit: true,
      label: 'macOS LaunchDaemon (KeepAlive)',
    };
  }
  if (input.supervisor === 'docker-compose') {
    return {
      strategy: 'exit-for-supervisor',
      selfExit: true,
      label: 'Docker container',
    };
  }
  return {
    strategy: 'detached-respawn',
    command: input.execPath,
    args: [...input.execArgv, ...stripDaemonFlags(input.argv.slice(1))],
    cwd: input.cwd,
    pidFile: input.isDaemonPidfile ? input.pidFile : null,
    logPath: input.logPath,
    oldPid: input.pid,
    selfExit: true,
    label: input.isDaemonPidfile ? 'background daemon' : 'standalone process',
  };
}

/**
 * Self-contained Node script run by the detached handoff helper.
 * Reads JSON config from `CONCLAVEHUB_RESPAWN_CFG`, waits for `oldPid` to exit
 * and release its TCP port, then launches the replacement server detached.
 */
export function buildRespawnHelperScript(): string {
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { spawn } = require('node:child_process');",
    `const cfg = JSON.parse(process.env.${RESPAWN_CFG_ENV} || '{}');`,
    'const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === "EPERM"; } };',
    'const sleep = (ms) => new Promise((r) => setTimeout(r, ms));',
    '(async () => {',
    '  const deadline = Date.now() + 15000;',
    '  while (cfg.oldPid && alive(cfg.oldPid) && Date.now() < deadline) { await sleep(100); }',
    '  await sleep(180);',
    '  let outFd = null;',
    '  try {',
    '    if (cfg.logPath) {',
    '      fs.mkdirSync(path.dirname(cfg.logPath), { recursive: true });',
    '      outFd = fs.openSync(cfg.logPath, "a");',
    '      fs.writeSync(outFd, `\\n--- ConclaveHub web restarted via UI at ${new Date().toISOString()} ---\\n`);',
    '    }',
    '  } catch { outFd = null; }',
    '  const env = { ...process.env };',
    `  delete env.${RESPAWN_CFG_ENV};`,
    '  const stdio = outFd !== null ? ["ignore", outFd, outFd] : "ignore";',
    '  const child = spawn(cfg.command, cfg.args || [], { cwd: cfg.cwd, detached: true, stdio, env });',
    '  if (outFd !== null) { try { fs.closeSync(outFd); } catch {} }',
    '  if (cfg.pidFile && child.pid) {',
    '    try {',
    '      fs.mkdirSync(path.dirname(cfg.pidFile), { recursive: true });',
    '      fs.writeFileSync(cfg.pidFile, `${child.pid}\\n`, "utf-8");',
    '    } catch {}',
    '  }',
    '  child.unref();',
    '})().catch(() => process.exit(1));',
  ].join('\n');
}

async function gracefulExit(shutdownFn: () => Promise<void>): Promise<void> {
  const timer = setTimeout(() => {
    process.exit(0);
  }, SHUTDOWN_FORCE_EXIT_MS);
  timer.unref();
  try {
    await shutdownFn();
  } catch (err) {
    console.error(`[restart] Error during graceful shutdown: ${getErrorMessage(err)}`);
  }
  process.exit(0);
}

/**
 * Schedule a server restart. Returns immediately so the HTTP 200 response can
 * flush to the browser before the server shuts down or the supervisor signals it.
 */
export function triggerServerRestart(
  shutdownFn: () => Promise<void>,
  options: { dryRun?: boolean; delayMs?: number; supervisorOverride?: SupervisorKind } = {}
): TriggerRestartResult {
  if (!isWebRestartEnabled()) {
    return {
      ok: false,
      code: 'disabled',
      message: 'Web server restart is disabled (CONCLAVEHUB_DISABLE_WEB_RESTART=1).',
    };
  }
  if (restartInFlight) {
    return {
      ok: false,
      code: 'in-flight',
      message: 'A server restart is already in progress.',
    };
  }

  const supervisor = options.supervisorOverride ?? resolveEffectiveSupervisor();
  const isDaemonPidfile = supervisor === 'none' && readPidFile() === process.pid;
  const plan = planServerRestart({
    supervisor,
    pid: process.pid,
    execPath: process.execPath,
    execArgv: process.execArgv,
    argv: process.argv,
    cwd: process.cwd(),
    pidFile: pidFilePath(),
    logPath: logFilePath(),
    isDaemonPidfile,
  });

  if (options.dryRun) {
    return { ok: true, plan, dryRun: true };
  }

  restartInFlight = true;
  const delayMs = options.delayMs ?? DEFAULT_RESTART_DELAY_MS;

  const timer = setTimeout(() => {
    try {
      if (plan.strategy === 'systemd' || plan.strategy === 'launchd') {
        const child = spawn(plan.command, plan.args, {
          detached: true,
          stdio: 'ignore',
          env: process.env,
        });
        child.on('error', (err) => {
          console.error(`[restart] Failed to invoke ${plan.command}: ${getErrorMessage(err)}`);
          restartInFlight = false;
        });
        child.unref();
        return;
      }

      if (plan.strategy === 'detached-respawn') {
        const helperCfg = JSON.stringify({
          oldPid: plan.oldPid,
          command: plan.command,
          args: plan.args,
          cwd: plan.cwd,
          pidFile: plan.pidFile,
          logPath: plan.logPath,
        });
        const helper = spawn(process.execPath, ['-e', buildRespawnHelperScript()], {
          detached: true,
          stdio: 'ignore',
          cwd: plan.cwd,
          env: {
            ...process.env,
            [RESPAWN_CFG_ENV]: helperCfg,
          },
        });
        helper.on('error', (err) => {
          console.error(`[restart] Failed to spawn respawn helper: ${getErrorMessage(err)}`);
          restartInFlight = false;
        });
        helper.unref();
      }

      void gracefulExit(shutdownFn);
    } catch (err) {
      console.error(`[restart] Restart execution failed: ${getErrorMessage(err)}`);
      restartInFlight = false;
    }
  }, delayMs);
  timer.unref();

  return { ok: true, plan, dryRun: false };
}

/** Test-only helper to clear the in-flight lock between test cases. */
export function resetRestartStateForTests(): void {
  restartInFlight = false;
}
