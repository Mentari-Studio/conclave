/**
 * @fileoverview Declarative per-repository ConclaveHub configuration (`conclavehub.yaml` / `.conclavehub.yaml` / `conclavehub.json`).
 *
 * Inspired by Orca's `orca.yaml`: allows a repository to declare shared dependency folders
 * (symlinked across parallel git worktrees), setup/teardown scripts, and a default verification
 * command (`verify`). Zero external YAML dependency — parses the clean subset of YAML used
 * for repo config plus JSON fallback.
 */
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';

export interface WorktreeRepoConfig {
  /** Relative paths (e.g. `node_modules`, `.venv`, `.cache`) symlinked from repoRoot into new worktrees. */
  sharedPaths: string[];
  /** Optional shell command executed inside a newly created managed worktree. */
  setup?: string;
  /** Optional shell command executed inside a managed worktree before removal. */
  teardown?: string;
  /** Auto-cleanup worktree when a delegated task completes cleanly. */
  autoCleanupOnDone?: boolean;
}

export interface RepoConfig {
  sourceFile: string;
  verify?: string;
  worktree: WorktreeRepoConfig;
}

const CANDIDATE_FILES = ['conclavehub.yaml', '.conclavehub.yaml', 'conclavehub.yml', 'conclavehub.json'] as const;
const MAX_CONFIG_BYTES = 32 * 1024;
const HOOK_TIMEOUT_MS = 60_000;

function stripQuotes(s: string): string {
  const t = s.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function isSafeRelativePath(rel: string): boolean {
  const cleaned = normalize(rel)
    .replace(/\\/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') return false;
  if (isAbsolute(rel) || cleaned.startsWith('../') || cleaned.includes('/../')) return false;
  if (cleaned === '.git' || cleaned.startsWith('.git/') || cleaned === '.claude' || cleaned.startsWith('.claude/')) {
    return false;
  }
  return true;
}

/** Parse a minimal safe subset of YAML (top-level keys, `worktree:` nested map, and `- item` lists). */
export function parseRepoConfigYaml(raw: string): Omit<RepoConfig, 'sourceFile'> {
  const result: Omit<RepoConfig, 'sourceFile'> = {
    worktree: { sharedPaths: [] },
  };
  let section: '' | 'worktree' = '';
  let inSharedList = false;

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;

    if (indent === 0) {
      inSharedList = false;
      section = '';
      if (/^worktree\s*:\s*$/i.test(trimmed)) {
        section = 'worktree';
        continue;
      }
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.+)$/.exec(trimmed);
      if (m) {
        const key = m[1].toLowerCase();
        const val = stripQuotes(m[2]);
        if (key === 'verify' && val) result.verify = val.slice(0, 300);
      }
      continue;
    }

    if (section === 'worktree') {
      if (inSharedList && trimmed.startsWith('- ')) {
        const item = stripQuotes(trimmed.slice(2));
        if (isSafeRelativePath(item) && result.worktree.sharedPaths.length < 20) {
          result.worktree.sharedPaths.push(normalize(item));
        }
        continue;
      }
      inSharedList = false;
      const m = /^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
      if (!m) continue;
      const key = m[1];
      const val = m[2].trim();
      if (key === 'sharedPaths' || key === 'shared_paths' || key === 'shared') {
        if (val.startsWith('[') && val.endsWith(']')) {
          const items = val
            .slice(1, -1)
            .split(',')
            .map((x) => stripQuotes(x))
            .filter((x) => isSafeRelativePath(x));
          for (const item of items.slice(0, 20)) result.worktree.sharedPaths.push(normalize(item));
        } else {
          inSharedList = true;
        }
      } else if (key === 'setup' && val) {
        result.worktree.setup = stripQuotes(val).slice(0, 500);
      } else if (key === 'teardown' && val) {
        result.worktree.teardown = stripQuotes(val).slice(0, 500);
      } else if (key === 'autoCleanupOnDone' || key === 'auto_cleanup_on_done') {
        result.worktree.autoCleanupOnDone = /^(true|yes|1)$/i.test(stripQuotes(val));
      }
    }
  }
  result.worktree.sharedPaths = Array.from(new Set(result.worktree.sharedPaths));
  return result;
}

/** Read and parse `conclavehub.yaml` / `.conclavehub.yaml` / `conclavehub.json` at `repoRoot`, or null if absent. */
export async function readRepoConfig(repoRoot: string): Promise<RepoConfig | null> {
  for (const name of CANDIDATE_FILES) {
    const filePath = join(repoRoot, name);
    const st = await fs.stat(filePath).catch(() => undefined);
    if (!st || !st.isFile() || st.size > MAX_CONFIG_BYTES) continue;
    const raw = await fs.readFile(filePath, 'utf8').catch(() => '');
    if (!raw.trim()) continue;
    if (name.endsWith('.json')) {
      try {
        const parsed = JSON.parse(raw) as {
          verify?: unknown;
          worktree?: {
            sharedPaths?: unknown;
            setup?: unknown;
            teardown?: unknown;
            autoCleanupOnDone?: unknown;
          };
        };
        const sharedPaths = Array.isArray(parsed.worktree?.sharedPaths)
          ? parsed.worktree.sharedPaths
              .filter((x): x is string => typeof x === 'string' && isSafeRelativePath(x))
              .map((x) => normalize(x))
              .slice(0, 20)
          : [];
        return {
          sourceFile: name,
          ...(typeof parsed.verify === 'string' && parsed.verify.trim()
            ? { verify: parsed.verify.trim().slice(0, 300) }
            : {}),
          worktree: {
            sharedPaths: Array.from(new Set(sharedPaths)),
            ...(typeof parsed.worktree?.setup === 'string' && parsed.worktree.setup.trim()
              ? { setup: parsed.worktree.setup.trim().slice(0, 500) }
              : {}),
            ...(typeof parsed.worktree?.teardown === 'string' && parsed.worktree.teardown.trim()
              ? { teardown: parsed.worktree.teardown.trim().slice(0, 500) }
              : {}),
            ...(typeof parsed.worktree?.autoCleanupOnDone === 'boolean'
              ? { autoCleanupOnDone: parsed.worktree.autoCleanupOnDone }
              : {}),
          },
        };
      } catch {
        continue;
      }
    }
    return { sourceFile: name, ...parseRepoConfigYaml(raw) };
  }
  return null;
}

/** Symlink configured shared dependency paths from `repoRoot` into a newly created worktree. */
export async function linkSharedWorktreePaths(
  repoRoot: string,
  worktreePath: string,
  sharedPaths: readonly string[]
): Promise<{ linked: string[]; warnings: string[] }> {
  const linked: string[] = [];
  const warnings: string[] = [];
  const rootReal = await fs.realpath(repoRoot).catch(() => resolve(repoRoot));

  for (const rel of sharedPaths) {
    if (!isSafeRelativePath(rel)) continue;
    const src = resolve(repoRoot, rel);
    const dst = resolve(worktreePath, rel);
    const relFromRoot = relative(rootReal, src);
    if (relFromRoot.startsWith('..') || isAbsolute(relFromRoot)) continue;

    const srcStat = await fs.lstat(src).catch(() => undefined);
    if (!srcStat) continue; // nothing to share yet (e.g. node_modules not installed in main repo)

    const dstStat = await fs.lstat(dst).catch(() => undefined);
    if (dstStat) continue; // already exists in worktree

    try {
      await fs.mkdir(dirname(dst), { recursive: true });
      await fs.symlink(src, dst, srcStat.isDirectory() ? 'dir' : 'file');
      linked.push(rel);
    } catch (err) {
      warnings.push(`Could not symlink shared path "${rel}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { linked, warnings };
}

/** Remove only symlinks that match configured `sharedPaths` inside a worktree before `git worktree remove`. */
export async function unlinkSharedWorktreePaths(worktreePath: string, sharedPaths: readonly string[]): Promise<void> {
  for (const rel of sharedPaths) {
    if (!isSafeRelativePath(rel)) continue;
    const dst = resolve(worktreePath, rel);
    const st = await fs.lstat(dst).catch(() => undefined);
    if (st?.isSymbolicLink()) {
      await fs.unlink(dst).catch(() => undefined);
    }
  }
}

/** Run a bounded worktree setup/teardown shell hook in `cwd`. */
export function runWorktreeHook(
  command: string,
  cwd: string,
  timeoutMs = HOOK_TIMEOUT_MS
): Promise<{ ok: boolean; warning?: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn('sh', ['-lc', command], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1', CONCLAVEHUB_WORKTREE_DIR: cwd },
    });
    let stderr = '';
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf8')).slice(-800);
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({ ok: false, warning: `Worktree hook failed: ${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        resolvePromise({ ok: false, warning: `Worktree hook timed out after ${timeoutMs}ms` });
      } else if (code !== 0) {
        resolvePromise({ ok: false, warning: `Worktree hook exited ${code}: ${stderr.trim() || command}` });
      } else {
        resolvePromise({ ok: true });
      }
    });
  });
}
