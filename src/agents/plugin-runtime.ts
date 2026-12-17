/**
 * @fileoverview Local in-process JS/TS Plugin SDK and `onBeforeTool` hook interception.
 *
 * Security model (opt-in + hash-pinned):
 *   1. Plugins live in `<dataDir>/plugins/*.mjs` and NEVER execute unless `enabled: true`
 *      AND the file's SHA-256 matches `allowedHashes[filename]` explicitly approved by the user.
 *   2. Pro org-enforced DLP/policy hooks (`runOrgBeforeToolPolicy`) always run BEFORE local
 *      user plugins so non-admin users can never bypass org security rules.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { dataPath } from '../config/instance.js';
import { getDoc, putDoc } from './conclavehub-db.js';
import { runOrgBeforeToolPolicy } from './policy-hooks.js';

export interface BeforeToolContext {
  tool: string;
  args: Record<string, unknown>;
  agentId?: string;
  sessionId?: string;
  username?: string;
}

export type BeforeToolDecision = { allow: true; args?: Record<string, unknown> } | { allow: false; reason: string };

export interface ConclaveHubPlugin {
  name: string;
  version?: string;
  onBeforeTool?: (ctx: BeforeToolContext) => Promise<BeforeToolDecision | void> | BeforeToolDecision | void;
  onAfterTool?: (ctx: BeforeToolContext & { ok: boolean; durationMs: number }) => Promise<void> | void;
  onTaskEvent?: (ctx: { event: string; taskId: string; summary?: string }) => Promise<void> | void;
}

export const PluginConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    allowedHashes: z.record(z.string().max(120), z.string().regex(/^[a-f0-9]{64}$/)).default({}),
  })
  .strict();

export type PluginConfig = z.infer<typeof PluginConfigSchema>;

export interface DiscoveredPlugin {
  file: string;
  sha256: string;
  approved: boolean;
  loaded: boolean;
  name?: string;
  error?: string;
}

const loadedPlugins = new Map<string, { sha256: string; plugin: ConclaveHubPlugin }>();
const PLUGIN_FILE_RE = /^[A-Za-z0-9._-]{1,100}\.mjs$/;

export function pluginsDir(): string {
  return dataPath('plugins');
}

export function readPluginConfig(): PluginConfig {
  try {
    const raw = getDoc<PluginConfig>('plugin-config', 'global');
    const parsed = PluginConfigSchema.safeParse(raw ?? {});
    return parsed.success ? parsed.data : PluginConfigSchema.parse({});
  } catch {
    return PluginConfigSchema.parse({});
  }
}

export function writePluginConfig(patch: Partial<PluginConfig>): PluginConfig {
  const cur = readPluginConfig();
  const next = PluginConfigSchema.parse({
    enabled: patch.enabled ?? cur.enabled,
    allowedHashes: patch.allowedHashes ?? cur.allowedHashes,
  });
  putDoc('plugin-config', 'global', next);
  return next;
}

export async function listDiscoveredPlugins(): Promise<DiscoveredPlugin[]> {
  const cfg = readPluginConfig();
  const dir = pluginsDir();
  const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => PLUGIN_FILE_RE.test(f));
  const out: DiscoveredPlugin[] = [];
  for (const file of files) {
    const buf = await fs.readFile(join(dir, file)).catch(() => undefined);
    if (!buf) continue;
    const hash = createHash('sha256').update(buf).digest('hex');
    const approved = cfg.allowedHashes[file] === hash;
    const loaded = loadedPlugins.get(file);
    out.push({
      file,
      sha256: hash,
      approved,
      loaded: !!loaded && loaded.sha256 === hash,
      name: loaded?.plugin.name,
    });
  }
  return out;
}

export async function approvePluginFile(file: string): Promise<DiscoveredPlugin> {
  if (!PLUGIN_FILE_RE.test(file)) throw new Error('Invalid plugin filename (must be *.mjs)');
  const buf = await fs.readFile(join(pluginsDir(), file));
  const hash = createHash('sha256').update(buf).digest('hex');
  const cur = readPluginConfig();
  writePluginConfig({ allowedHashes: { ...cur.allowedHashes, [file]: hash } });
  return { file, sha256: hash, approved: true, loaded: false };
}

async function ensurePluginsLoaded(): Promise<ConclaveHubPlugin[]> {
  const cfg = readPluginConfig();
  if (!cfg.enabled) return [];
  const dir = pluginsDir();
  const files = (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => PLUGIN_FILE_RE.test(f));
  const active: ConclaveHubPlugin[] = [];
  for (const file of files) {
    const abs = join(dir, file);
    const buf = await fs.readFile(abs).catch(() => undefined);
    if (!buf) continue;
    const hash = createHash('sha256').update(buf).digest('hex');
    if (cfg.allowedHashes[file] !== hash) continue;
    const cached = loadedPlugins.get(file);
    if (cached && cached.sha256 === hash) {
      active.push(cached.plugin);
      continue;
    }
    try {
      const mod = (await import(`${pathToFileURL(abs).href}?h=${hash.slice(0, 12)}`)) as {
        default?: ConclaveHubPlugin;
        plugin?: ConclaveHubPlugin;
      };
      const p = mod.default ?? mod.plugin;
      if (p && typeof p === 'object' && typeof p.name === 'string') {
        loadedPlugins.set(file, { sha256: hash, plugin: p });
        active.push(p);
      }
    } catch {
      // broken plugin never crashes core runtime
    }
  }
  return active;
}

/** Runs org policy hooks first (Pro), then approved local JS plugins (`onBeforeTool`). */
export async function runBeforeToolPipeline(
  ctx: BeforeToolContext,
  extraPlugins: ConclaveHubPlugin[] = []
): Promise<{ allow: boolean; reason?: string; args: Record<string, unknown>; blockedBy?: string }> {
  const orgDecision = await runOrgBeforeToolPolicy(ctx);
  if (!orgDecision.allow) {
    return {
      allow: false,
      reason: orgDecision.reason,
      args: ctx.args,
      blockedBy: orgDecision.policyName ?? 'org-policy',
    };
  }
  let currentArgs = { ...ctx.args };
  const plugins = [...(await ensurePluginsLoaded()), ...extraPlugins];
  for (const p of plugins) {
    if (typeof p.onBeforeTool !== 'function') continue;
    try {
      const res = await p.onBeforeTool({ ...ctx, args: currentArgs });
      if (!res) continue;
      if (res.allow === false) {
        return {
          allow: false,
          reason: res.reason || `Blocked by plugin ${p.name}`,
          args: currentArgs,
          blockedBy: p.name,
        };
      }
      if (res.args && typeof res.args === 'object') {
        currentArgs = res.args;
      }
    } catch (err) {
      return {
        allow: false,
        reason: `Plugin ${p.name} threw: ${err instanceof Error ? err.message : 'error'}`,
        args: currentArgs,
        blockedBy: p.name,
      };
    }
  }
  return { allow: true, args: currentArgs };
}

export async function runAfterToolPlugins(ctx: BeforeToolContext & { ok: boolean; durationMs: number }): Promise<void> {
  const plugins = await ensurePluginsLoaded();
  for (const p of plugins) {
    if (typeof p.onAfterTool === 'function') {
      await Promise.resolve(p.onAfterTool(ctx)).catch(() => {});
    }
  }
}

export async function runTaskEventPlugins(ctx: { event: string; taskId: string; summary?: string }): Promise<void> {
  const plugins = await ensurePluginsLoaded();
  for (const p of plugins) {
    if (typeof p.onTaskEvent === 'function') {
      await Promise.resolve(p.onTaskEvent(ctx)).catch(() => {});
    }
  }
}
