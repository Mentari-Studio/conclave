/**
 * @fileoverview Extensible Lifecycle Hook Registry (OpenClaw-style event hooks).
 *
 * Allows users/admins to register webhook or local shell hooks triggered asynchronously
 * on key ConclaveHub runtime events (`task:done`, `task:failed`, `task:review`,
 * `decision:created`, `session:ended`). Persisted in `conclavehub.db`.
 */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { getDoc, putDoc } from './conclavehub-db.js';
import { webviewFetch } from '../web/webview-egress.js';

export const LIFECYCLE_HOOK_EVENTS = [
  'task:done',
  'task:failed',
  'task:review',
  'decision:created',
  'session:ended',
] as const;

export type LifecycleHookEvent = (typeof LIFECYCLE_HOOK_EVENTS)[number];

export interface LifecycleHook {
  id: string;
  name: string;
  event: LifecycleHookEvent;
  kind: 'webhook' | 'command';
  target: string;
  enabled: boolean;
  createdAt: number;
}

export const LifecycleHookCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    event: z.enum(LIFECYCLE_HOOK_EVENTS),
    kind: z.enum(['webhook', 'command']),
    target: z.string().trim().min(1).max(500),
    enabled: z.boolean().optional(),
  })
  .strict();

const MAX_HOOKS = 30;
const HOOK_TIMEOUT_MS = 12_000;

export function listLifecycleHooks(): LifecycleHook[] {
  const rows = getDoc<LifecycleHook[]>('lifecycle-hooks', 'global');
  return Array.isArray(rows) ? rows : [];
}

function saveHooks(hooks: LifecycleHook[]): void {
  putDoc('lifecycle-hooks', 'global', hooks.slice(0, MAX_HOOKS));
}

export function addLifecycleHook(raw: unknown): LifecycleHook {
  const input = LifecycleHookCreateSchema.parse(raw);
  if (input.kind === 'webhook' && !/^https?:\/\//i.test(input.target)) {
    throw new Error('Webhook hook target must start with http:// or https://');
  }
  const existing = listLifecycleHooks();
  if (existing.length >= MAX_HOOKS) {
    throw new Error(`Maximum of ${MAX_HOOKS} lifecycle hooks reached`);
  }
  const hook: LifecycleHook = {
    id: randomUUID().slice(0, 12),
    name: input.name,
    event: input.event,
    kind: input.kind,
    target: input.target,
    enabled: input.enabled !== false,
    createdAt: Date.now(),
  };
  saveHooks([hook, ...existing]);
  return hook;
}

export function removeLifecycleHook(id: string): boolean {
  const existing = listLifecycleHooks();
  const next = existing.filter((h) => h.id !== id);
  if (next.length === existing.length) return false;
  saveHooks(next);
  return true;
}

async function runOneHook(hook: LifecycleHook, payload: Record<string, unknown>): Promise<void> {
  const body = JSON.stringify({ event: hook.event, hookId: hook.id, at: Date.now(), payload });
  if (hook.kind === 'webhook') {
    await webviewFetch(new URL(hook.target), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-ConclaveHub-Hook-Event': hook.event },
      body,
      signal: AbortSignal.timeout(HOOK_TIMEOUT_MS),
    }).catch(() => undefined);
    return;
  }
  await new Promise<void>((resolve) => {
    const child = spawn('sh', ['-lc', hook.target], {
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env, CONCLAVEHUB_HOOK_EVENT: hook.event, CONCLAVEHUB_HOOK_NAME: hook.name },
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
    }, HOOK_TIMEOUT_MS);
    child.on('error', () => {
      clearTimeout(timer);
      resolve();
    });
    child.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
    child.stdin?.end(body);
  });
}

/** Fire all enabled hooks registered for `event` (non-blocking, best-effort). */
export function emitLifecycleHook(event: LifecycleHookEvent, payload: Record<string, unknown>): void {
  const matches = listLifecycleHooks().filter((h) => h.enabled && h.event === event);
  if (matches.length === 0) return;
  for (const hook of matches) {
    void runOneHook(hook, payload).catch(() => undefined);
  }
}
