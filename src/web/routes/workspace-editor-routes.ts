/**
 * @fileoverview Workspace-scoped file tree, read, and write routes powering the built-in Monaco code editor.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentStoreError } from '../../agents/agent-store.js';
import { getWorkspace } from '../../agents/workspace-store.js';
import { isBlockedAttachmentPath, isUnderTree, loadAttachmentGuardConfig } from '../../config/attachment-guard.js';
import { getAuthUser } from '../route-helpers.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { resolveCasePath } from './case-routes.js';

const execFileAsync = promisify(execFile);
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

async function resolveWorkspaceRoot(wsId: string, req: Parameters<typeof getAuthUser>[0]): Promise<string> {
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
    const { stdout } = await execFileAsync('git', ['status', '--porcelain=v1'], {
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
      if (req.headers['x-conclave-parent-session']) {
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
}
