/**
 * @fileoverview Centralized configuration and run-history ledger for ConclaveHub background daemons:
 *  - `dreaming`      3-phase memory consolidation (Light -> REM -> Deep Sleep) + Dream Diary
 *  - `curator`       Idle skill curation (merge duplicates, rewrite vague skills, archive unused)
 *  - `heartbeat`     Proactive workspace health check (pending decisions, failed/review tasks)
 *  - `usageMonitor`  Periodic subscription/quota usage refresh
 *  - `quotaFailover` Automatic cross-CLI/free-model quota failover watcher
 *
 * Persisted in `conclavehub.db` (`daemon` docs: `config` and `runs`). Every daemon run records the
 * exact model/mode used, success/failure status, human-readable output summary, and exact output
 * file paths so users can inspect everything from `Settings → Automations`.
 */

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getDoc, putDoc } from './conclavehub-db.js';

export type DaemonId = 'dreaming' | 'curator' | 'heartbeat' | 'usageMonitor' | 'quotaFailover';
export type DaemonRunStatus = 'success' | 'failed' | 'skipped';

const cliIdOpt = z
  .string()
  .max(24)
  .regex(/^[a-z][a-z0-9-]{0,23}$/)
  .optional()
  .or(z.literal(''));
const modelIdOpt = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9._:\-/]+$/)
  .optional()
  .or(z.literal(''));

const DreamingConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    intervalHours: z.number().int().min(1).max(168).default(24),
    mode: z.enum(['llm', 'heuristic']).default('llm'),
    cli: cliIdOpt.transform((v) => (v ? v : undefined)),
    model: modelIdOpt.transform((v) => (v ? v : undefined)),
  })
  .strict();

const CuratorConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    intervalHours: z.number().int().min(1).max(168).default(24),
    cli: cliIdOpt.transform((v) => (v ? v : undefined)),
    model: modelIdOpt.transform((v) => (v ? v : undefined)),
  })
  .strict();

const SimpleToggleSchema = z
  .object({
    enabled: z.boolean().default(true),
  })
  .strict();

export const DaemonConfigSchema = z
  .object({
    dreaming: DreamingConfigSchema.default(() => DreamingConfigSchema.parse({})),
    curator: CuratorConfigSchema.default(() => CuratorConfigSchema.parse({})),
    usageMonitor: SimpleToggleSchema.default({ enabled: true }),
    quotaFailover: SimpleToggleSchema.default({ enabled: true }),
  })
  .strict();

export type DaemonConfig = z.infer<typeof DaemonConfigSchema>;

export const DaemonConfigPatchSchema = z
  .object({
    dreaming: z
      .object({
        enabled: z.boolean().optional(),
        intervalHours: z.number().int().min(1).max(168).optional(),
        mode: z.enum(['llm', 'heuristic']).optional(),
        cli: cliIdOpt,
        model: modelIdOpt,
      })
      .strict()
      .optional(),
    curator: z
      .object({
        enabled: z.boolean().optional(),
        intervalHours: z.number().int().min(1).max(168).optional(),
        cli: cliIdOpt,
        model: modelIdOpt,
      })
      .strict()
      .optional(),
    usageMonitor: z.object({ enabled: z.boolean().optional() }).strict().optional(),
    quotaFailover: z.object({ enabled: z.boolean().optional() }).strict().optional(),
  })
  .strict();

export type DaemonConfigPatch = z.infer<typeof DaemonConfigPatchSchema>;

export interface DaemonRunRecord {
  id: string;
  daemon: DaemonId;
  at: number;
  agentId?: string;
  status: DaemonRunStatus;
  /** Exact CLI/model used (e.g. "opencode · opencode/deepseek-v4.1-flash-free" or "heuristic (no LLM)"). */
  modelUsed: string;
  summary: string;
  /** File paths or storage locations written/updated by this run. */
  outputPaths: string[];
  error?: string;
  durationMs: number;
}

const MAX_RUN_HISTORY = 60;

export function readDaemonConfig(): DaemonConfig {
  try {
    const raw = getDoc<unknown>('daemon', 'config');
    return DaemonConfigSchema.parse(raw ?? {});
  } catch {
    return DaemonConfigSchema.parse({});
  }
}

export function writeDaemonConfig(patch: DaemonConfigPatch): DaemonConfig {
  const parsed = DaemonConfigPatchSchema.parse(patch);
  const cur = readDaemonConfig();
  const cleanOpt = (incoming: string | undefined, prev: string | undefined): string | undefined => {
    if (incoming === undefined) return prev;
    return incoming.trim() ? incoming.trim() : undefined;
  };
  const next = DaemonConfigSchema.parse({
    dreaming: {
      enabled: parsed.dreaming?.enabled ?? cur.dreaming.enabled,
      intervalHours: parsed.dreaming?.intervalHours ?? cur.dreaming.intervalHours,
      mode: parsed.dreaming?.mode ?? cur.dreaming.mode,
      cli: cleanOpt(parsed.dreaming?.cli, cur.dreaming.cli),
      model: cleanOpt(parsed.dreaming?.model, cur.dreaming.model),
    },
    curator: {
      enabled: parsed.curator?.enabled ?? cur.curator.enabled,
      intervalHours: parsed.curator?.intervalHours ?? cur.curator.intervalHours,
      cli: cleanOpt(parsed.curator?.cli, cur.curator.cli),
      model: cleanOpt(parsed.curator?.model, cur.curator.model),
    },
    usageMonitor: {
      enabled: parsed.usageMonitor?.enabled ?? cur.usageMonitor.enabled,
    },
    quotaFailover: {
      enabled: parsed.quotaFailover?.enabled ?? cur.quotaFailover.enabled,
    },
  });
  putDoc('daemon', 'config', next);
  return next;
}

export function listDaemonRuns(filter?: { daemon?: DaemonId; limit?: number }): DaemonRunRecord[] {
  try {
    const raw = getDoc<unknown>('daemon', 'runs');
    const items = Array.isArray(raw) ? (raw as DaemonRunRecord[]) : [];
    const filtered = filter?.daemon ? items.filter((r) => r.daemon === filter.daemon) : items;
    return filtered.slice(0, filter?.limit ?? MAX_RUN_HISTORY);
  } catch {
    return [];
  }
}

export function recordDaemonRun(input: Omit<DaemonRunRecord, 'id'>): DaemonRunRecord {
  const entry: DaemonRunRecord = {
    id: `drun-${randomUUID().slice(0, 10)}`,
    daemon: input.daemon,
    at: input.at,
    ...(input.agentId ? { agentId: input.agentId } : {}),
    status: input.status,
    modelUsed: input.modelUsed.slice(0, 180),
    summary: input.summary.slice(0, 600),
    outputPaths: input.outputPaths.slice(0, 10),
    ...(input.error ? { error: input.error.slice(0, 400) } : {}),
    durationMs: Math.max(0, Math.round(input.durationMs)),
  };
  try {
    const prev = listDaemonRuns();
    putDoc('daemon', 'runs', [entry, ...prev].slice(0, MAX_RUN_HISTORY));
  } catch {
    /* DB unavailable in isolated unit tests */
  }
  return entry;
}

export function latestRunByDaemon(): Partial<Record<DaemonId, DaemonRunRecord>> {
  const out: Partial<Record<DaemonId, DaemonRunRecord>> = {};
  for (const run of listDaemonRuns()) {
    if (!out[run.daemon]) out[run.daemon] = run;
  }
  return out;
}
