/**
 * @fileoverview A workspace's Preview: how to start its app, found from its files, and Start/Stop.
 *
 * Endpoints (the user only: an agent caller is refused, so an agent can never store or start a command):
 *   GET  /api/workspaces/:id/preview         { plan, saved, current, approved, install, status }
 *   POST /api/workspaces/:id/preview/start   { cwd, command } — saves it as the user's approved command, runs it
 *   POST /api/workspaces/:id/preview/stop
 *
 * Owner decision (2026-12-17): the app runs on the machine that holds the workspace's files (this
 * ConclaveHub), only when the user presses Start. What was approved is the folder, the command AND, for
 * `npm run <x>`, the script body in package.json: an agent that edits that script makes `approved` false,
 * so the page asks again, showing the new body. Approvals live in `<data>/workspace-preview.json`, outside
 * the workspace record, so the workspace PATCH (which agents may reach) cannot change them.
 */
import fs from 'node:fs/promises';
import { join, posix, resolve } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AgentStoreError, readJsonFile, writeFileAtomic } from '../../agents/agent-store.js';
import { WORKSPACE_ID_PATTERN } from '../../agents/workspace-store.js';
import { isUnderTree } from '../../config/attachment-guard.js';
import { dataPath } from '../../config/instance.js';
import { runStatus, startRun, stopRun } from '../run-manager.js';
import { AGENT_TOKEN_HEADER } from '../conclavehub-auth.js';
import { ApiErrorCode, createErrorResponse } from '../../types.js';
import { agentErrorReply, agentGate } from './agent-routes.js';
import { resolveWorkspaceRoot } from './workspace-editor-routes.js';

export interface PreviewPlan {
  kind: 'server' | 'html' | 'none';
  /** Folder inside the workspace ('' = its root). */
  cwd: string;
  command?: string;
  /** For `html`: the page, relative to the workspace root. */
  path?: string;
}

const SCRIPTS = ['dev', 'start', 'serve', 'preview'];
const PAGES = ['index.html', 'src/index.html', 'public/index.html'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage']);
const exists = (p: string) =>
  fs.stat(p).then(
    () => true,
    () => false
  );
const scriptsOf = async (dir: string): Promise<Record<string, unknown>> => {
  const pkg = (await readJsonFile(join(dir, 'package.json')).catch(() => undefined)) as
    | { scripts?: Record<string, unknown> }
    | undefined;
  return pkg?.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
};

/** How to preview the app in `root`: a package.json dev script, else a static index.html, at the root or one folder down. */
export async function detectPreview(root: string): Promise<PreviewPlan> {
  const subdirs = (await fs.readdir(root, { withFileTypes: true }).catch(() => []))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP.has(d.name))
    .map((d) => d.name)
    .sort();
  const dirs = ['', ...subdirs];
  for (const cwd of dirs) {
    const scripts = await scriptsOf(join(root, cwd));
    const name = SCRIPTS.find((s) => typeof scripts[s] === 'string');
    if (name) return { kind: 'server', cwd, command: name === 'start' ? 'npm start' : `npm run ${name}` };
  }
  for (const cwd of dirs)
    for (const page of PAGES)
      if (await exists(join(root, cwd, page))) return { kind: 'html', cwd, path: posix.join(cwd, page) };
  return { kind: 'none', cwd: '' };
}

/** The package.json script an `npm run x` / `npm start` command really runs, or '' for any other command. */
export async function scriptBody(dir: string, command: string): Promise<string> {
  const m = /^npm (?:run(?:-script)? ([\w:.-]+)|(start))\s*$/.exec(command.trim());
  if (!m) return '';
  const body = (await scriptsOf(dir))[m[1] ?? m[2]];
  return typeof body === 'string' ? body : '';
}

const StartSchema = z
  .object({
    cwd: z
      .string()
      .max(300)
      .refine((p) => !p.startsWith('/') && !p.split('/').includes('..'), 'Folder must stay inside the workspace'),
    command: z.string().trim().min(1).max(500),
  })
  .strict();
interface Saved {
  cwd: string;
  command: string;
  script: string;
}

const file = () => dataPath('workspace-preview.json');
async function readAll(): Promise<Record<string, Saved>> {
  const raw = await readJsonFile(file()).catch(() => undefined);
  return raw && typeof raw === 'object' ? (raw as Record<string, Saved>) : {};
}

function wsId(req: FastifyRequest): string {
  const id = (req.params as { id: string }).id;
  if (!WORKSPACE_ID_PATTERN.test(id)) throw new AgentStoreError('Workspace not found', 'not_found');
  return id;
}

async function folder(root: string, cwd: string): Promise<string> {
  const dir = await fs.realpath(resolve(root, cwd || '.')).catch(() => {
    throw new AgentStoreError(`Folder "${cwd}" does not exist`, 'not_found');
  });
  if (!isUnderTree(dir, root)) throw new AgentStoreError('Folder must stay inside the workspace', 'forbidden');
  return dir;
}

/** The user, never an agent (owner decision: commands are stored and started by the user only). */
function userOnly(req: FastifyRequest, reply: FastifyReply): boolean {
  if (!agentGate(req, reply)) return false;
  if (req.headers[AGENT_TOKEN_HEADER] !== undefined || req.headers['x-conclavehub-parent-session'] !== undefined) {
    reply.code(403).send(createErrorResponse(ApiErrorCode.FORBIDDEN, 'Only the user starts the preview'));
    return false;
  }
  return true;
}

export function registerWorkspacePreviewRoutes(app: FastifyInstance): void {
  app.get('/api/workspaces/:id/preview', async (req, reply) => {
    if (!userOnly(req, reply)) return;
    try {
      const id = wsId(req);
      const root = await resolveWorkspaceRoot(id, req);
      const plan = await detectPreview(root);
      const saved = (await readAll())[id] ?? null;
      const current = saved ?? (plan.command ? { cwd: plan.cwd, command: plan.command } : null);
      let script = '';
      let install = false;
      if (current) {
        const dir = await folder(root, current.cwd).catch(() => '');
        script = dir ? await scriptBody(dir, current.command) : '';
        install = !!script && !(await exists(join(dir, 'node_modules')));
      }
      const approved = !!saved && !!current && saved.script === script;
      return {
        success: true,
        data: { plan, saved, current: current && { ...current, script }, approved, install, status: runStatus(id) },
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/workspaces/:id/preview/start', async (req, reply) => {
    if (!userOnly(req, reply)) return;
    try {
      const id = wsId(req);
      const root = await resolveWorkspaceRoot(id, req);
      const body = StartSchema.parse(req.body);
      const cwd = body.cwd.replace(/^\.\/?|\/+$/g, '');
      const dir = await folder(root, cwd);
      const script = await scriptBody(dir, body.command);
      const all = await readAll();
      all[id] = { cwd, command: body.command, script };
      await writeFileAtomic(file(), JSON.stringify(all, null, 2));
      // Packages are installed first when an npm project has none yet (the page says so before Start).
      const run =
        script && !(await exists(join(dir, 'node_modules'))) ? `npm install && ${body.command}` : body.command;
      return { success: true, data: await startRun(id, run, dir) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/workspaces/:id/preview/stop', async (req, reply) => {
    if (!userOnly(req, reply)) return;
    try {
      const id = wsId(req);
      await stopRun(id);
      return { success: true, data: runStatus(id) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
