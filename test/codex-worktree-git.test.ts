/**
 * @fileoverview Tests for Codex Git worktree `.git` common-dir sandbox access (`--add-dir`).
 *
 * Inside a Git worktree, `.git` is a regular file pointing into `<mainRepo>/.git/worktrees/<name>`.
 * Codex's `workspace-write` sandbox only allows writes inside `cwd`, so staging or committing
 * fails unless ConclaveHub passes `--add-dir <mainRepo/.git>` at launch.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCli } from '../src/config/cli-registry/registry.js';
import { buildSpawnCommandFromRegistry, resolveWorktreeCommonGitDir } from '../src/session-cli-registry-bridge.js';

describe('Codex worktree common .git dir resolution', () => {
  let root: string;
  let repoDir: string;
  let wtDir: string;
  let plainDir: string;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-wt-git-')));
    repoDir = join(root, 'repo');
    wtDir = join(repoDir, '.claude', 'worktrees', 'feat-a');
    plainDir = join(root, 'plain');
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(plainDir, { recursive: true });

    execFileSync('git', ['-C', repoDir, 'init', '-b', 'main'], { stdio: 'ignore' });
    writeFileSync(join(repoDir, 'README.md'), '# test\n');
    execFileSync('git', ['-C', repoDir, 'add', '.'], { stdio: 'ignore' });
    execFileSync(
      'git',
      ['-C', repoDir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'],
      { stdio: 'ignore' }
    );
    execFileSync('git', ['-C', repoDir, 'worktree', 'add', '-b', 'wt-feat-a', wtDir], { stdio: 'ignore' });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('resolves the main repository .git directory for a real Git worktree', () => {
    expect(resolveWorktreeCommonGitDir(wtDir)).toBe(join(repoDir, '.git'));
  });

  it('returns undefined for a regular repository, non-git folder, or omitted workingDir', () => {
    expect(resolveWorktreeCommonGitDir(repoDir)).toBeUndefined();
    expect(resolveWorktreeCommonGitDir(plainDir)).toBeUndefined();
    expect(resolveWorktreeCommonGitDir(undefined)).toBeUndefined();
  });

  it('passes --add-dir to Codex when launched in a Git worktree, and omits it otherwise', () => {
    const codex = getCli('codex')!;
    const wtCmd = buildSpawnCommandFromRegistry(codex, {
      mode: 'codex',
      sessionId: 'sess-wt',
      workingDir: wtDir,
      claudeCliVersion: null,
    });
    expect(wtCmd).toContain(`--add-dir '${join(repoDir, '.git')}'`);

    const repoCmd = buildSpawnCommandFromRegistry(codex, {
      mode: 'codex',
      sessionId: 'sess-repo',
      workingDir: repoDir,
      claudeCliVersion: null,
    });
    expect(repoCmd).not.toContain('--add-dir');
  });

  it('does not add --add-dir to Claude launches in a worktree', () => {
    const claude = getCli('claude')!;
    const cmd = buildSpawnCommandFromRegistry(claude, {
      mode: 'claude',
      sessionId: 'sess-claude',
      workingDir: wtDir,
      claudeCliVersion: null,
    });
    expect(cmd).not.toContain('--add-dir');
  });
});
