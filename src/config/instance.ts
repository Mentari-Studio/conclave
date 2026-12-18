/**
 * @fileoverview Per-instance isolation: data directory + tmux socket.
 *
 * ConclaveHub keeps all runtime state under `~/.conclavehub` and runs its tmux sessions
 * on a dedicated socket (`tmux -L conclavehub`). Both are PROCESS-WIDE and SHARED by
 * every ConclaveHub instance on the machine — so a second instance pointed at the
 * same socket will discover and attach to the first instance's live sessions,
 * and two instances sharing `~/.conclavehub/state.json` will clobber each other.
 *
 * To let a beta build coexist with a production one, this module derives both
 * the data dir and the tmux socket from a single "instance" name:
 *   - default (unset/empty) → `~/.conclavehub`      + `tmux -L conclavehub`        (prod layout)
 *   - `CONCLAVEHUB_INSTANCE=beta` → `~/.conclavehub-beta` + `tmux -L conclavehub-beta`
 *   - `CONCLAVEHUB_INSTANCE=foo`  → `~/.conclavehub-foo`  + `tmux -L conclavehub-foo`
 *
 * The DEFAULT is the production layout so this is safe to ship to master: an
 * existing install keeps reading `~/.conclavehub`. To run a beta ALONGSIDE prod,
 * launch it with `CONCLAVEHUB_INSTANCE=beta` (and a distinct port, see below) —
 * `scripts/run-beta.sh` does both. The port is unrelated to the instance and is
 * set separately via `--port` / `CONCLAVEHUB_PORT` (see `src/cli.ts`).
 *
 * Individual overrides still win: `CONCLAVEHUB_DATA_DIR` (absolute data dir) and
 * `CONCLAVEHUB_TMUX_SOCKET` (socket name, validated in tmux-manager).
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, renameSync } from 'node:fs';

/** The port ConclaveHub listens on and its clients look for, unless CONCLAVEHUB_PORT or --port says otherwise. */
export const DEFAULT_WEB_PORT = 3155;

/**
 * Instance name. Empty string (the default) = production layout (`~/.conclavehub`,
 * `-L conclavehub`), so this is safe on master and existing installs are untouched.
 * Set `CONCLAVEHUB_INSTANCE=beta` (e.g. via `scripts/run-beta.sh`) to run an
 * isolated beta alongside prod.
 */
export const CONCLAVEHUB_INSTANCE = process.env.CONCLAVEHUB_INSTANCE ?? '';

const INSTANCE_SUFFIX = CONCLAVEHUB_INSTANCE ? `-${CONCLAVEHUB_INSTANCE}` : '';

/** Data dir `~/.conclavehub[-<instance>]`, tmux socket `conclavehub[-<instance>]`. */
const DATA_DIR = () => join(homedir(), `.conclavehub${INSTANCE_SUFFIX}`);
const SOCKET = `conclavehub${INSTANCE_SUFFIX}`;
/** Data dir of the same instance before the Conclave -> ConclaveHub rename (2026-12). */
const LEGACY_DATA_DIR = () => join(homedir(), `.conclave${INSTANCE_SUFFIX}`);

/** Moves a pre-rename `~/.conclave[-<instance>]` to the new name once, so an upgrade keeps its data. */
export function migrateLegacyDataDir(dir: string, legacy: string): void {
  if (existsSync(dir) || !existsSync(legacy)) return;
  try {
    renameSync(legacy, dir);
  } catch {
    /* another process moved it first, or a different filesystem: the old dir stays as it was */
  }
}

/** Default tmux socket for this instance. `CONCLAVEHUB_TMUX_SOCKET` still overrides. */
export function defaultTmuxSocket(): string {
  return SOCKET;
}

/** Characters tmux accepts in a `-L` socket name. */
export const SAFE_TMUX_SOCKET_PATTERN = /^[a-zA-Z0-9_.-]+$/;

/**
 * This instance's tmux socket: the `CONCLAVEHUB_TMUX_SOCKET` override when it is a
 * safe name, else the instance default. Every process that runs `tmux -L` has
 * to resolve it through here (the server via TmuxManager, the TUI for its
 * degraded-mode listing), or a beta instance ends up driving prod's sessions.
 */
export function resolveTmuxSocketName(): string {
  const raw = process.env.CONCLAVEHUB_TMUX_SOCKET;
  if (raw !== undefined && SAFE_TMUX_SOCKET_PATTERN.test(raw)) return raw;
  return defaultTmuxSocket();
}

let _ensured = false;

/**
 * Absolute path to this instance's data directory (created on first use). All
 * persisted state (`state.json`, `mux-sessions.json`, settings, push keys,
 * lifecycle log, screenshots, certs, …) lives here.
 */
export function getDataDir(): string {
  const dir = process.env.CONCLAVEHUB_DATA_DIR || DATA_DIR();
  if (!_ensured) {
    if (!process.env.CONCLAVEHUB_DATA_DIR) migrateLegacyDataDir(dir, LEGACY_DATA_DIR());
    try {
      mkdirSync(dir, { recursive: true });
      _ensured = true;
    } catch {
      /* best-effort; individual writers also mkdir as needed */
    }
  }
  return dir;
}

/** Join one or more segments onto this instance's data directory. */
export function dataPath(...segments: string[]): string {
  return join(getDataDir(), ...segments);
}
