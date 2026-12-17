/**
 * @fileoverview Workspace-scoped file tree, read, and write routes powering the built-in Monaco code editor.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentStoreError } from '../../agents/agent-store.js';
import { getWorkspace } from '../../agents/workspace-store.js';
import { isBlockedAttachmentPath, isUnderTree, loadAttachmentGuardConfig } from '../../config/attachment-guard.js';
import { getAuthUser } from '../route-helpers.js';
import { gitMissingError, gitSpawnAllowed } from '../../utils/git-availability.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { resolveCasePath } from './case-routes.js';

const execFileAsync = promisify(execFile);
/** Every git this file starts goes through the gate (test/git-spawn-gate.test.ts). */
const execGit = (args: string[], opts: { cwd: string; timeout: number; maxBuffer?: number }) => {
  if (!gitSpawnAllowed()) return Promise.reject(gitMissingError());
  return execFileAsync('git', args, opts);
};
const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  'dist',
  'build',
  '.cache',
  '__pycache__',
  '.venv',
]);
const MAX_EDITOR_BYTES = 2 * 1024 * 1024;

export async function resolveWorkspaceRoot(wsId: string, req: Parameters<typeof getAuthUser>[0]): Promise<string> {
  const ws = await getWorkspace(wsId);
  if (!ws) throw new AgentStoreError('Workspace not found', 'not_found');
  if (!ws.caseName) throw new AgentStoreError('Workspace has no linked local folder', 'invalid');
  const raw = await resolveCasePath(ws.caseName, getAuthUser(req));
  return fs.realpath(raw);
}

async function resolveSafeFile(rootDir: string, relPath: string): Promise<string> {
  const clean = relPath.replace(/^\/+/, '').trim();
  if (!clean || clean.includes('\0')) throw new AgentStoreError('Invalid file path', 'invalid');
  const target = resolve(rootDir, clean);
  if (!isUnderTree(target, rootDir)) throw new AgentStoreError('Path escapes workspace folder', 'forbidden');
  const guard = await loadAttachmentGuardConfig();
  if (isBlockedAttachmentPath(target, guard.blockedTrees)) {
    throw new AgentStoreError('Access to this path is blocked by security policy', 'forbidden');
  }
  return target;
}

async function gitStatusMap(rootDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const { stdout } = await execGit(['status', '--porcelain=v1'], {
      cwd: rootDir,
      timeout: 3000,
      maxBuffer: 256 * 1024,
    });
    for (const line of stdout.split('\n')) {
      if (line.length < 4) continue;
      const code = line.slice(0, 2).trim() || 'M';
      const file = line.slice(3).trim().replace(/^"|"$/g, '');
      if (file) map.set(file, code);
    }
  } catch {
    // not a git repo or git unavailable
  }
  return map;
}

interface TreeEntry {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  size?: number;
  gitStatus?: string;
}

async function listTree(
  rootDir: string,
  dir: string,
  gitMap: Map<string, string>,
  depth = 0,
  out: TreeEntry[] = []
): Promise<TreeEntry[]> {
  if (depth > 4 || out.length >= 400) return out;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const ent of entries) {
    if (out.length >= 400) break;
    if (ent.isDirectory() && SKIP_DIRS.has(ent.name)) continue;
    const abs = join(dir, ent.name);
    const rel = relative(rootDir, abs).split(sep).join('/');
    if (ent.isDirectory()) {
      out.push({ path: rel, name: ent.name, kind: 'dir' });
      await listTree(rootDir, abs, gitMap, depth + 1, out);
    } else if (ent.isFile()) {
      const st = await fs.stat(abs).catch(() => undefined);
      const gs = gitMap.get(rel);
      out.push({
        path: rel,
        name: ent.name,
        kind: 'file',
        size: st?.size,
        ...(gs ? { gitStatus: gs } : {}),
      });
    }
  }
  return out;
}

export function registerWorkspaceEditorRoutes(app: FastifyInstance): void {
  app.get<{ Params: { id: string } }>('/api/workspaces/:id/code/files', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const gitMap = await gitStatusMap(rootDir);
      const entries = await listTree(rootDir, rootDir, gitMap);
      return { success: true, data: { root: rootDir, entries } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/workspaces/:id/code/file-content',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        const rootDir = await resolveWorkspaceRoot(req.params.id, req);
        const target = await resolveSafeFile(rootDir, String(req.query.path ?? ''));
        const real = await fs.realpath(target).catch(() => {
          throw new AgentStoreError('File not found', 'not_found');
        });
        if (!isUnderTree(real, rootDir)) throw new AgentStoreError('Symlink escapes workspace', 'forbidden');
        const st = await fs.stat(real);
        if (!st.isFile()) throw new AgentStoreError('Not a regular file', 'invalid');
        if (st.size > MAX_EDITOR_BYTES) {
          throw new AgentStoreError('File too large for editor (max 2 MB)', 'invalid');
        }
        const buf = await fs.readFile(real);
        if (buf.subarray(0, 4096).includes(0)) {
          throw new AgentStoreError('Binary file cannot be opened in text editor', 'invalid');
        }
        return {
          success: true,
          data: {
            path: relative(rootDir, real).split(sep).join('/'),
            content: buf.toString('utf-8'),
            size: st.size,
            mtimeMs: st.mtimeMs,
          },
        };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  app.put<{ Params: { id: string } }>('/api/workspaces/:id/code/file-content', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) {
        throw new AgentStoreError('Only the user edits files via the web code editor', 'forbidden');
      }
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({
          path: z.string().min(1).max(500),
          content: z.string().max(MAX_EDITOR_BYTES),
        })
        .strict()
        .parse(req.body ?? {});
      const target = await resolveSafeFile(rootDir, b.path);
      const real = await fs.realpath(target).catch(() => target);
      if (!isUnderTree(real, rootDir)) throw new AgentStoreError('Symlink escapes workspace', 'forbidden');
      await fs.writeFile(real, b.content, 'utf-8');
      const st = await fs.stat(real);
      return {
        success: true,
        data: {
          path: relative(rootDir, real).split(sep).join('/'),
          size: st.size,
          mtimeMs: st.mtimeMs,
        },
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // ---- File CRUD (create, rename, delete) ----

  app.post<{ Params: { id: string } }>('/api/workspaces/:id/code/file', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) {
        throw new AgentStoreError('Only the user creates files via the web code editor', 'forbidden');
      }
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({
          path: z.string().trim().min(1).max(500),
          content: z.string().max(MAX_EDITOR_BYTES).default(''),
        })
        .strict()
        .parse(req.body ?? {});
      const target = await resolveSafeFile(rootDir, b.path);
      const exists = await fs
        .stat(target)
        .then(() => true)
        .catch(() => false);
      if (exists) throw new AgentStoreError('File already exists', 'conflict');
      await fs.mkdir(dirname(target), { recursive: true });
      await fs.writeFile(target, b.content, 'utf-8');
      return { success: true, data: { path: relative(rootDir, target).split(sep).join('/') } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.patch<{ Params: { id: string } }>('/api/workspaces/:id/code/file', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) {
        throw new AgentStoreError('Only the user renames files via the web code editor', 'forbidden');
      }
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({
          from: z.string().trim().min(1).max(500),
          to: z.string().trim().min(1).max(500),
        })
        .strict()
        .parse(req.body ?? {});
      const src = await resolveSafeFile(rootDir, b.from);
      const dst = await resolveSafeFile(rootDir, b.to);
      await fs.mkdir(dirname(dst), { recursive: true });
      await fs.rename(src, dst);
      return {
        success: true,
        data: {
          from: relative(rootDir, src).split(sep).join('/'),
          to: relative(rootDir, dst).split(sep).join('/'),
        },
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.delete<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/workspaces/:id/code/file',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        if (req.headers['x-conclavehub-parent-session']) {
          throw new AgentStoreError('Only the user deletes files via the web code editor', 'forbidden');
        }
        const rootDir = await resolveWorkspaceRoot(req.params.id, req);
        const target = await resolveSafeFile(rootDir, String(req.query.path ?? ''));
        const st = await fs.stat(target).catch(() => {
          throw new AgentStoreError('File not found', 'not_found');
        });
        if (!st.isFile()) throw new AgentStoreError('Only regular files can be deleted here', 'invalid');
        await fs.unlink(target);
        return { success: true, data: { deleted: relative(rootDir, target).split(sep).join('/') } };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  // ---- Workspace Ripgrep / Text Search (Cmd+Shift+F) ----

  app.get<{ Params: { id: string }; Querystring: { q?: string } }>(
    '/api/workspaces/:id/code/search',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        const rootDir = await resolveWorkspaceRoot(req.params.id, req);
        const q = String(req.query.q ?? '').trim();
        if (q.length < 2) return { success: true, data: { matches: [] } };
        const matches: Array<{ path: string; line: number; preview: string }> = [];
        try {
          const { stdout } = await execFileAsync(
            'rg',
            ['--json', '--fixed-strings', '--ignore-case', '--max-count', '5', '--max-filesize', '512K', '--', q, '.'],
            { cwd: rootDir, timeout: 4000, maxBuffer: 512 * 1024 }
          );
          for (const line of stdout.split('\n')) {
            if (!line || matches.length >= 60) break;
            try {
              const ev = JSON.parse(line) as {
                type?: string;
                data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } };
              };
              if (ev.type === 'match' && ev.data?.path?.text) {
                matches.push({
                  path: ev.data.path.text.replace(/^\.\//, ''),
                  line: ev.data.line_number ?? 1,
                  preview: String(ev.data.lines?.text ?? '')
                    .trim()
                    .slice(0, 180),
                });
              }
            } catch {
              /* ignore malformed line */
            }
          }
        } catch (err) {
          // Exit code 1 from rg means zero matches; ENOENT means rg not installed -> pure Node fallback.
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            const entries = await listTree(rootDir, rootDir, new Map());
            const needle = q.toLowerCase();
            for (const ent of entries) {
              if (ent.kind !== 'file' || matches.length >= 60) continue;
              if ((ent.size ?? 0) > 512 * 1024) continue;
              const txt = await fs.readFile(join(rootDir, ent.path), 'utf8').catch(() => '');
              const lines = txt.split('\n');
              for (let i = 0; i < lines.length && matches.length < 60; i++) {
                if (lines[i].toLowerCase().includes(needle)) {
                  matches.push({ path: ent.path, line: i + 1, preview: lines[i].trim().slice(0, 180) });
                }
              }
            }
          }
        }
        return { success: true, data: { matches } };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  // ---- Side-by-Side Git Diff for Monaco Diff Editor ----

  app.get<{ Params: { id: string }; Querystring: { path?: string } }>(
    '/api/workspaces/:id/code/git-diff',
    async (req, reply) => {
      if (!agentGate(req, reply)) return;
      try {
        const rootDir = await resolveWorkspaceRoot(req.params.id, req);
        const target = await resolveSafeFile(rootDir, String(req.query.path ?? ''));
        const rel = relative(rootDir, target).split(sep).join('/');
        const modified = await fs.readFile(target, 'utf-8').catch(() => '');
        let original = '';
        let hasHead = false;
        try {
          const { stdout } = await execGit(['show', `HEAD:${rel}`], {
            cwd: rootDir,
            timeout: 3000,
            maxBuffer: MAX_EDITOR_BYTES,
          });
          original = stdout;
          hasHead = true;
        } catch {
          original = '';
        }
        return { success: true, data: { path: rel, original, modified, hasHead } };
      } catch (err) {
        return agentErrorReply(reply, err);
      }
    }
  );

  // ---- Git Source Control (status, stage, unstage, commit) ----

  app.get<{ Params: { id: string } }>('/api/workspaces/:id/code/git/status', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      let branch = '';
      try {
        const b = await execGit(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: rootDir, timeout: 3000 });
        branch = b.stdout.trim();
      } catch {
        return { success: true, data: { isGitRepo: false, branch: '', staged: [], unstaged: [], untracked: [] } };
      }
      const { stdout } = await execGit(['status', '--porcelain=v1'], {
        cwd: rootDir,
        timeout: 3000,
        maxBuffer: 256 * 1024,
      });
      const staged: Array<{ path: string; code: string }> = [];
      const unstaged: Array<{ path: string; code: string }> = [];
      const untracked: string[] = [];
      for (const line of stdout.split('\n')) {
        if (line.length < 4) continue;
        const x = line[0];
        const y = line[1];
        const file = line.slice(3).trim().replace(/^"|"$/g, '');
        if (!file) continue;
        if (x === '?' && y === '?') untracked.push(file);
        else {
          if (x !== ' ' && x !== '?') staged.push({ path: file, code: x });
          if (y !== ' ' && y !== '?') unstaged.push({ path: file, code: y });
        }
      }
      return { success: true, data: { isGitRepo: true, branch, staged, unstaged, untracked } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/workspaces/:id/code/git/stage', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) throw new AgentStoreError('Human only', 'forbidden');
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({ paths: z.array(z.string().min(1).max(500)).max(200).optional(), all: z.boolean().optional() })
        .strict()
        .parse(req.body ?? {});
      if (b.all) {
        await execGit(['add', '-A'], { cwd: rootDir, timeout: 5000 });
      } else if (b.paths?.length) {
        for (const p of b.paths) await resolveSafeFile(rootDir, p);
        await execGit(['add', '--', ...b.paths], { cwd: rootDir, timeout: 5000 });
      }
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/workspaces/:id/code/git/unstage', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) throw new AgentStoreError('Human only', 'forbidden');
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({ paths: z.array(z.string().min(1).max(500)).min(1).max(200) })
        .strict()
        .parse(req.body ?? {});
      for (const p of b.paths) await resolveSafeFile(rootDir, p);
      await execGit(['reset', 'HEAD', '--', ...b.paths], { cwd: rootDir, timeout: 5000 });
      return { success: true };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/workspaces/:id/code/git/commit', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) throw new AgentStoreError('Human only', 'forbidden');
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({ message: z.string().trim().min(1).max(2000) })
        .strict()
        .parse(req.body ?? {});
      const { stdout } = await execGit(['commit', '-m', b.message], { cwd: rootDir, timeout: 8000 });
      return { success: true, data: { output: stdout.trim().slice(0, 1000) } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  // ---- GitHub PR Workflow via local `gh` CLI ----

  app.get<{ Params: { id: string } }>('/api/workspaces/:id/code/prs', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      try {
        const { stdout } = await execFileAsync(
          'gh',
          ['pr', 'list', '--limit', '20', '--json', 'number,title,state,headRefName,url,author,updatedAt'],
          { cwd: rootDir, timeout: 6000, maxBuffer: 512 * 1024 }
        );
        const prs = JSON.parse(stdout || '[]') as unknown[];
        return { success: true, data: { available: true, prs } };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'gh CLI unavailable';
        return {
          success: true,
          data: {
            available: false,
            prs: [],
            reason: msg.includes('ENOENT') ? 'Install GitHub CLI (`gh`) and run `gh auth login`.' : msg.slice(0, 200),
          },
        };
      }
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/workspaces/:id/code/prs', async (req, reply) => {
    if (!agentGate(req, reply)) return;
    try {
      if (req.headers['x-conclavehub-parent-session']) throw new AgentStoreError('Human only', 'forbidden');
      const rootDir = await resolveWorkspaceRoot(req.params.id, req);
      const b = z
        .object({
          title: z.string().trim().min(2).max(200),
          body: z.string().max(10_000).default(''),
          base: z.string().trim().max(100).optional(),
        })
        .strict()
        .parse(req.body ?? {});
      const args = ['pr', 'create', '--title', b.title, '--body', b.body];
      if (b.base) args.push('--base', b.base);
      const { stdout } = await execFileAsync('gh', args, { cwd: rootDir, timeout: 15_000 });
      return { success: true, data: { url: stdout.trim() } };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
