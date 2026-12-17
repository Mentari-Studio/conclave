/**
 * @fileoverview Dev servers a workspace runs for its Preview (`npm run dev`, a custom command).
 *
 * Owner decision (2026-12-17): a run config stores only a folder and a command; it runs on the machine
 * that holds the workspace's files (this ConclaveHub), only when the user presses Run, never by itself
 * and never at an agent's request (the routes refuse agent callers). The server stays on loopback; the
 * browser reaches it through the web-tab proxy, sandboxed.
 *
 * Processes are children of this server, in their own process group so Stop ends the whole tree
 * (`npm` → `vite` → esbuild). shortcut: a server restart ends them (no tmux session); move them into
 * tmux if dev servers must outlive a ConclaveHub restart.
 */

import { spawn, type ChildProcess } from 'node:child_process';

const MAX_LINES = 300;
const MAX_LINE = 2000;
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g;
const LOCAL_URL = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):\d{2,5}(?:\/[^\s'"`)]*)?/i;

export type RunState = 'idle' | 'starting' | 'running' | 'exited';

export interface RunStatus {
  state: RunState;
  /** The first local URL the command printed (`Local: http://localhost:5173/`), loopback-normalised. */
  url?: string;
  pid?: number;
  exitCode?: number | null;
  startedAt?: number;
  lines: string[];
}

interface Run {
  child: ChildProcess;
  status: RunStatus;
  partial: string;
  /** Last time a page asked for this run's status (the Preview page polls while open). */
  seen: number;
}

const runs = new Map<string, Run>();
/** A dev server nobody has looked at for this long is stopped. */
export const RUN_IDLE_MS = 30 * 60_000;
let sweeper: NodeJS.Timeout | undefined;
function sweepIdle(now = Date.now()): void {
  for (const [key, run] of runs) if (now - run.seen > RUN_IDLE_MS) void stopRun(key);
}

/** Pure: the local URL in one line of output, with a wildcard host pointed at loopback. */
export function detectLocalUrl(line: string): string | undefined {
  const m = LOCAL_URL.exec(line.replace(ANSI, ''));
  if (!m) return undefined;
  return m[0].replace(/\/\/(?:0\.0\.0\.0|localhost|\[::1?\])/i, '//127.0.0.1').replace(/[.,;:]+$/, '');
}

function append(run: Run, chunk: string): void {
  const text = run.partial + chunk.replace(ANSI, '').replace(/\r(?!\n)/g, '\n');
  const parts = text.split('\n');
  run.partial = parts.pop() ?? '';
  for (const raw of parts) {
    const line = raw.slice(0, MAX_LINE);
    run.status.lines.push(line);
    if (!run.status.url) {
      const url = detectLocalUrl(line);
      if (url) {
        run.status.url = url;
        run.status.state = 'running';
      }
    }
  }
  if (run.status.lines.length > MAX_LINES) run.status.lines.splice(0, run.status.lines.length - MAX_LINES);
}

export function runStatus(key: string): RunStatus {
  const run = runs.get(key);
  if (!run) return { state: 'idle', lines: [] };
  run.seen = Date.now();
  return { ...run.status, lines: [...run.status.lines] };
}

/** Starts `command` in `cwd` under a login shell. A run already going for the key is stopped first. */
export async function startRun(key: string, command: string, cwd: string, port?: number): Promise<RunStatus> {
  await stopRun(key);
  const child = spawn('bash', ['-lc', command], {
    cwd,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    // BROWSER=none: dev servers that open a browser tab on start (CRA, Vite --open) must not.
    env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '0', NO_COLOR: '1', CI: process.env.CI ?? '' },
  });
  sweeper ??= setInterval(sweepIdle, 60_000).unref();
  const run: Run = {
    child,
    partial: '',
    seen: Date.now(),
    status: {
      state: 'starting',
      pid: child.pid,
      startedAt: Date.now(),
      lines: [`$ ${command}`],
      ...(port ? { url: `http://127.0.0.1:${port}/` } : {}),
    },
  };
  runs.set(key, run);
  child.stdout?.setEncoding('utf8').on('data', (d: string) => append(run, d));
  child.stderr?.setEncoding('utf8').on('data', (d: string) => append(run, d));
  child.on('error', (err) => append(run, `\n[conclavehub] ${err.message}\n`));
  child.on('exit', (code, signal) => {
    if (run.partial) append(run, '\n');
    run.status.state = 'exited';
    run.status.exitCode = code;
    run.status.lines.push(`[conclavehub] exited ${signal ? `(${signal})` : `with code ${code}`}`);
  });
  return runStatus(key);
}

/** Ends the run's whole process group: TERM, then KILL after 3 s. */
export async function stopRun(key: string): Promise<void> {
  const run = runs.get(key);
  if (!run) return;
  runs.delete(key);
  if (run.status.state === 'exited' || !run.child.pid) return;
  const pid = run.child.pid;
  const kill = (sig: NodeJS.Signals) => {
    try {
      process.kill(-pid, sig);
    } catch {
      /* already gone */
    }
  };
  kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      kill('SIGKILL');
      resolve();
    }, 3000);
    run.child.once('exit', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** Ends every run (server shutdown). Synchronous: called from `process.on('exit')`. */
export function stopAllRuns(): void {
  for (const run of runs.values()) {
    if (run.child.pid && run.status.state !== 'exited') {
      try {
        process.kill(-run.child.pid, 'SIGTERM');
      } catch {
        /* already gone */
      }
    }
  }
  runs.clear();
}

process.once('exit', stopAllRuns);
