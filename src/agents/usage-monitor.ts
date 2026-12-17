/**
 * @fileoverview ConclaveHub usage monitor (BRAINSTORM.md P3 §7b, human decision 2026-11-29): reads every
 * quota source every 10 minutes, so the auto-router knows what is left BEFORE a limit is hit, and benches
 * a source when a worker hits one anyway.
 *
 * A source is a CLI id (subscription CLIs) or a custom-endpoint id (OpenRouter free models, a local model).
 * Readers:
 * - claude / codex / copilot: ConclaveHub's own plan-usage feed (statusline, rateLimits poll, Copilot quota);
 * - antigravity / cursor (no API): a short probe session typing `/usage`, its screen parsed for "N% used|left";
 * - an OpenRouter endpoint: GET https://openrouter.ai/api/v1/key (`free_model_daily_requests`), with the
 *   endpoint's own key, sent only to openrouter.ai;
 * - any other endpoint: reachable or not (a local model has no quota, only uptime).
 * Config and bench live in conclavehub.db (kind `quota`): `{ minRemainingPct, sources: { id: { minRemainingPct } },
 * bench: { id: { until, reason } } }`.
 */
import { z } from 'zod';
import { withV1Suffix } from '../custom-model-injection.js';
import { serialized } from './agent-store.js';
import { getDoc, putDoc } from './conclavehub-db.js';
import { findFreeProviderByUrl } from './free-providers.js';
import { BACKOFF_MAX_LEVEL, backoffMs } from './limit-rules.js';

export type UsageTier = 'subscription' | 'free' | 'local';

export interface UsageWindow {
  id: string;
  label: string;
  group?: string;
  remainingPct: number;
  resetsAt?: number;
}

export interface UsageReading {
  source: string;
  label: string;
  tier: UsageTier;
  /** 0-100; undefined = not known (the router then lets it run). */
  remainingPct?: number;
  resetsAt?: number;
  /** Individual quota windows (e.g. 5-hour + Weekly for Claude/Codex/Antigravity). */
  windows?: UsageWindow[];
  note?: string;
  at: number;
  benchedUntil?: number;
}

export const CliChoiceSchema = z
  .object({
    cli: z.string().min(1).max(20),
    model: z
      .string()
      .max(200)
      .regex(/^[a-zA-Z0-9._:\-/]+$/)
      .optional(),
    endpoint: z
      .string()
      .regex(/^[a-zA-Z0-9_-]+$/)
      .max(100)
      .optional(),
  })
  .strict();

const QuotaSchema = z
  .object({
    minRemainingPct: z.number().min(0).max(100).default(10),
    sources: z.record(z.string(), z.object({ minRemainingPct: z.number().min(0).max(100) }).strict()).default({}),
    // Global Lead / Architect fallback priority chain (high-end models first).
    defaultCliChain: z.array(CliChoiceSchema).max(16).default([]),
    // Global Worker / Subagent fallback priority chain (fast, cheap, and free models first).
    defaultWorkerCliChain: z.array(CliChoiceSchema).max(16).default([]),
    // Automatically append discovered $0 free models to the tail of fallback chains so agents
    // never stall permanently when paid subscriptions hit 0% quota.
    autoAppendFreeFallback: z.boolean().default(true),
    // Key: source, or `source#model` (limit-rules.ts). `level` = consecutive backoff hits.
    bench: z
      .record(
        z.string(),
        z.object({ until: z.number(), reason: z.string().max(300), level: z.number().int().min(0).optional() }).strict()
      )
      .default({}),
  })
  .strict();
export type QuotaConfig = z.infer<typeof QuotaSchema>;

export async function readQuota(): Promise<QuotaConfig> {
  return QuotaSchema.parse(getDoc('quota', 'global') ?? {});
}

/**
 * Benches a source until `until` (its reset, when known); `until` undefined = exponential backoff from the
 * source's previous level (limit-rules.ts).
 */
export function benchSource(
  source: string,
  until: number | undefined,
  reason: string,
  now: number = Date.now()
): Promise<QuotaConfig> {
  return serialized(async () => {
    const q = QuotaSchema.parse(getDoc('quota', 'global') ?? {});
    const prev = q.bench[source];
    if (until === undefined) {
      const level = Math.min((prev?.level ?? 0) + 1, BACKOFF_MAX_LEVEL);
      q.bench[source] = { until: now + backoffMs(level), reason: reason.slice(0, 300), level };
    } else q.bench[source] = { until, reason: reason.slice(0, 300), level: prev?.level };
    putDoc('quota', 'global', q);
    return q;
  });
}

/**
 * The user's floors: the global minimum and per-source ones (an absent source uses the global). Benches
 * are kept; `unbench` drops the named ones (the user lets a benched source run again).
 */
export function writeQuota(input: {
  minRemainingPct?: number;
  sources?: Record<string, { minRemainingPct: number }>;
  defaultCliChain?: Array<{ cli: string; model?: string; endpoint?: string }>;
  defaultWorkerCliChain?: Array<{ cli: string; model?: string; endpoint?: string }>;
  autoAppendFreeFallback?: boolean;
  unbench?: string[];
}): Promise<QuotaConfig> {
  return serialized(async () => {
    const q = QuotaSchema.parse(getDoc('quota', 'global') ?? {});
    if (input.minRemainingPct !== undefined) q.minRemainingPct = input.minRemainingPct;
    if (input.sources) q.sources = input.sources;
    if (input.defaultCliChain !== undefined)
      q.defaultCliChain = z.array(CliChoiceSchema).max(16).parse(input.defaultCliChain);
    if (input.defaultWorkerCliChain !== undefined)
      q.defaultWorkerCliChain = z.array(CliChoiceSchema).max(16).parse(input.defaultWorkerCliChain);
    if (input.autoAppendFreeFallback !== undefined) q.autoAppendFreeFallback = input.autoAppendFreeFallback;
    for (const k of input.unbench ?? []) delete q.bench[k];
    putDoc('quota', 'global', q);
    return q;
  });
}

/** A task on these keys succeeded: drop their bench and backoff level (9router's resetAccountState). */
export function clearBench(keys: string[]): Promise<void> {
  return serialized(async () => {
    const q = QuotaSchema.parse(getDoc('quota', 'global') ?? {});
    if (!keys.some((k) => k in q.bench)) return;
    for (const k of keys) delete q.bench[k];
    putDoc('quota', 'global', q);
  });
}

interface Window {
  usedPercentage?: number;
  resetAt?: number;
}
type PlanPart =
  | {
      fiveHour?: Window;
      sevenDay?: Window;
      sevenDaySonnet?: Window;
      sevenDayOpus?: Window;
      monthly?: Window;
    }
  | null
  | undefined;

/** The tightest window plus every individual window (5-hour, weekly, monthly, model buckets). */
function fromWindows(part: PlanPart): Pick<UsageReading, 'remainingPct' | 'resetsAt' | 'windows'> | undefined {
  const entries: Array<[string, string, Window | undefined]> = [
    ['fiveHour', '5-hour', part?.fiveHour],
    ['sevenDay', 'Weekly', part?.sevenDay],
    ['sevenDaySonnet', 'Weekly (Sonnet)', part?.sevenDaySonnet],
    ['sevenDayOpus', 'Weekly (Opus)', part?.sevenDayOpus],
    ['monthly', 'Monthly', part?.monthly],
  ];
  const windows: UsageWindow[] = [];
  let tight: { used: number; resetAt?: number } | undefined;
  for (const [id, label, w] of entries) {
    if (typeof w?.usedPercentage !== 'number') continue;
    const remainingPct = Math.max(0, Math.min(100, 100 - w.usedPercentage));
    windows.push({ id, label, remainingPct, ...(w.resetAt ? { resetsAt: w.resetAt } : {}) });
    if (!tight || w.usedPercentage > tight.used) tight = { used: w.usedPercentage, resetAt: w.resetAt };
  }
  if (!tight) return undefined;
  return {
    remainingPct: Math.max(0, Math.min(100, 100 - tight.used)),
    resetsAt: tight.resetAt,
    windows,
  };
}

/**
 * Pure: parses Anthropic's Claude Code OAuth usage response
 * (`GET https://api.anthropic.com/api/oauth/usage`) into normalized 5-hour / weekly windows.
 */
export function parseClaudeOAuthUsage(
  json: unknown
): Pick<UsageReading, 'remainingPct' | 'resetsAt' | 'windows'> | undefined {
  if (!json || typeof json !== 'object') return undefined;
  const raw = json as Record<string, unknown>;
  const toWin = (entry: unknown): Window | undefined => {
    if (!entry || typeof entry !== 'object') return undefined;
    const rec = entry as Record<string, unknown>;
    const used =
      typeof rec.utilization_precise === 'number'
        ? rec.utilization_precise
        : typeof rec.utilization === 'number'
          ? rec.utilization
          : undefined;
    if (used === undefined || !Number.isFinite(used)) return undefined;
    let resetAt: number | undefined;
    if (typeof rec.resets_at === 'string') {
      const parsed = Date.parse(rec.resets_at);
      if (Number.isFinite(parsed)) resetAt = parsed;
    } else if (typeof rec.resets_at === 'number' && Number.isFinite(rec.resets_at)) {
      resetAt = rec.resets_at;
    }
    return { usedPercentage: used, ...(resetAt ? { resetAt } : {}) };
  };
  return fromWindows({
    fiveHour: toWin(raw.five_hour),
    sevenDay: toWin(raw.seven_day),
    sevenDaySonnet: toWin(raw.seven_day_sonnet),
    sevenDayOpus: toWin(raw.seven_day_opus),
  });
}

/** Pure: readings from ConclaveHub's plan-usage snapshot (claude top level, `codex`, `copilot`). */
export function readingsFromPlanUsage(latest: Record<string, unknown> | null, now: number): UsageReading[] {
  if (!latest) return [];
  const out: UsageReading[] = [];
  const add = (source: string, label: string, part: PlanPart) => {
    const r = fromWindows(part);
    if (r) out.push({ source, label, tier: 'subscription', ...r, at: now });
  };
  add('claude', 'Claude Code', latest as PlanPart);
  add('codex', 'Codex', latest.codex as PlanPart);
  add('copilot', 'GitHub Copilot', latest.copilot as PlanPart);
  return out;
}

/**
 * Pure: parses every labeled quota window on a `/usage` screen (e.g. Antigravity's
 * `GEMINI MODELS` / `CLAUDE AND GPT MODELS` + `Five Hour Limit Remaining` / `Weekly Limit Remaining`,
 * or inline `5-hour 92% left` / `Weekly 40% used`).
 */
export function parseUsageScreenWindows(text: string): { remainingPct?: number; windows: UsageWindow[] } {
  const windows: UsageWindow[] = [];
  const seen = new Set<string>();
  const lines = text.split(/\r?\n/);
  let currentGroup: string | undefined;

  const normalizeWindowLabel = (raw: string): string => {
    const s = raw.toLowerCase();
    if (/five[\s-]*hour|5[\s-]*h(?:our)?|session/.test(s)) return '5-hour';
    if (/weekly|7[\s-]*d(?:ay)?/.test(s)) return 'Weekly';
    if (/month/.test(s)) return 'Monthly';
    if (/daily|24[\s-]*h/.test(s)) return 'Daily';
    return raw.trim().slice(0, 32) || 'Quota';
  };

  const titleGroup = (raw: string): string =>
    raw
      .trim()
      .replace(/\s+MODELS$/i, '')
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());

  const pushWindow = (label: string, remainingPct: number, group?: string) => {
    if (remainingPct < 0 || remainingPct > 100) return;
    const id = `${group ? group.toLowerCase().replace(/[^a-z0-9]+/g, '-') + ':' : ''}${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    if (seen.has(id)) return;
    seen.add(id);
    windows.push({ id, label, ...(group ? { group } : {}), remainingPct });
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // Detect section headers like "GEMINI MODELS", "CLAUDE AND GPT MODELS"
    if (/^[A-Z0-9][A-Z0-9 &/+.-]{2,40}MODELS?$/i.test(line) && !/%/.test(line) && !/limit|remaining/i.test(line)) {
      currentGroup = titleGroup(line);
      continue;
    }
    // Two-line Antigravity pattern: "Weekly Limit Remaining" / "Five Hour Limit Remaining" followed by "[████░] 98.57%"
    const headingMatch = /(five[\s-]*hour|5[\s-]*h(?:our)?|weekly|7[\s-]*day|monthly|daily)\s+limit\s+remaining/i.exec(
      line
    );
    if (headingMatch && i + 1 < lines.length) {
      const barMatch = /\[[^\]\n]*\]\s*(\d{1,3}(?:\.\d+)?)\s*%/i.exec(lines[i + 1]);
      if (barMatch) {
        const pct = Number(barMatch[1]);
        if (pct <= 100) pushWindow(normalizeWindowLabel(headingMatch[1]), pct, currentGroup);
        continue;
      }
    }
    // Single-line labeled pattern: "Weekly  40% used" or "5-hour 92% left"
    const inlineMatch =
      /(five[\s-]*hour|5[\s-]*h(?:our)?|weekly|7[\s-]*day|monthly|daily|session)[^%\n]{0,24}?(\d{1,3}(?:\.\d+)?)\s*%\s*(used|left|remaining)/i.exec(
        line
      );
    if (inlineMatch) {
      const n = Number(inlineMatch[2]);
      if (n <= 100) {
        const left = inlineMatch[3].toLowerCase() === 'used' ? 100 - n : n;
        pushWindow(normalizeWindowLabel(inlineMatch[1]), left, currentGroup);
      }
    }
  }

  let best: number | undefined = windows.length ? Math.min(...windows.map((w) => w.remainingPct)) : undefined;
  for (const m of text.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%\s*(used|left|remaining)/gi)) {
    const n = Number(m[1]);
    if (n > 100) continue;
    const left = m[2].toLowerCase() === 'used' ? 100 - n : n;
    best = best === undefined ? left : Math.min(best, left);
  }
  for (const m of text.matchAll(/Remaining\s*\n\s*\[[^\]\n]*\]\s*(\d{1,3}(?:\.\d+)?)\s*%/gi)) {
    const n = Number(m[1]);
    if (n <= 100) best = best === undefined ? n : Math.min(best, n);
  }
  return { remainingPct: best, windows };
}

/**
 * Pure: the tightest "N% used" / "N% left|remaining" figure on a `/usage` screen.
 */
export function parseUsageScreen(text: string): number | undefined {
  return parseUsageScreenWindows(text).remainingPct;
}

/** Pure: OpenRouter `GET /api/v1/key` → remaining free-model requests today. */
export function parseOpenRouterKey(json: unknown): Pick<UsageReading, 'remainingPct' | 'note'> {
  const d = (json as { data?: { free_model_daily_requests?: { used?: number; limit?: number; remaining?: number } } })
    ?.data?.free_model_daily_requests;
  if (!d || typeof d.limit !== 'number' || d.limit <= 0) return { note: 'no free-request counter in the key answer' };
  const remaining = typeof d.remaining === 'number' ? d.remaining : d.limit - (d.used ?? 0);
  return {
    remainingPct: Math.max(0, Math.min(100, (remaining / d.limit) * 100)),
    note: `${remaining}/${d.limit} free requests today`,
  };
}

/** Pure: is a source usable now? Returns the reason when not. */
export function sourceBlocked(
  source: string,
  readings: Map<string, UsageReading>,
  quota: QuotaConfig,
  now: number
): string | undefined {
  const b = quota.bench[source];
  if (b && b.until > now) return `${source} benched until ${new Date(b.until).toISOString()}: ${b.reason}`;
  const r = readings.get(source);
  const min = quota.sources[source]?.minRemainingPct ?? quota.minRemainingPct;
  if (r?.remainingPct !== undefined && r.remainingPct < min)
    return `${source} has ${Math.round(r.remainingPct)}% left (floor ${min}%)`;
  return undefined;
}

export interface EndpointInfo {
  id: string;
  label: string;
  baseUrl: string;
  apiKey?: string;
}

export interface UsageMonitorDeps {
  planUsage(): Record<string, unknown> | null;
  /** Direct read-only poll of Claude Code OAuth usage (`api.anthropic.com/api/oauth/usage`). */
  claudeOAuthUsage?: () => Promise<UsageReading | null>;
  endpoints(): Promise<EndpointInfo[]>;
  /** CLIs some agent may run (preferredCli + cliChain): only these are probed. */
  clisInUse(): Promise<string[]>;
  /** Starts the CLI, types `/usage`, returns the screen (null = could not). */
  probeUsageScreen(cli: string): Promise<string | null>;
  fetch: typeof fetch;
  onChange(readings: UsageReading[]): void;
  now?: () => number;
}

/** CLIs read through a `/usage` probe session (no API). */
export const PROBED_CLIS: Record<string, string> = { antigravity: 'Antigravity', cursor: 'Cursor Agent' };

export function createUsageMonitor(deps: UsageMonitorDeps) {
  let readings = new Map<string, UsageReading>();
  let running: Promise<UsageReading[]> | undefined;
  const now = () => (deps.now ?? Date.now)();

  async function endpointReading(e: EndpointInfo, t: number): Promise<UsageReading> {
    const signal = AbortSignal.timeout(10_000);
    const provider = findFreeProviderByUrl(e.baseUrl);
    if (provider?.id === 'openrouter') {
      try {
        const res = await deps.fetch('https://openrouter.ai/api/v1/key', {
          headers: e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : {},
          redirect: 'error',
          signal,
        });
        if (!res.ok) return { source: e.id, label: e.label, tier: 'free', note: `key check HTTP ${res.status}`, at: t };
        return { source: e.id, label: e.label, tier: 'free', ...parseOpenRouterKey(await res.json()), at: t };
      } catch {
        return { source: e.id, label: e.label, tier: 'free', note: 'key check failed', at: t };
      }
    }
    const tier: UsageTier = provider ? 'free' : 'local';
    const headers = provider && e.apiKey ? { authorization: `Bearer ${e.apiKey}` } : undefined;
    try {
      const res = await deps.fetch(`${withV1Suffix(e.baseUrl)}/models`, {
        ...(headers ? { headers } : {}),
        redirect: 'error',
        signal,
      });
      return {
        source: e.id,
        label: e.label,
        tier,
        remainingPct: res.ok ? 100 : 0,
        note: res.ok ? (provider?.rateLimitNote ?? 'up') : `HTTP ${res.status}`,
        at: t,
      };
    } catch {
      return { source: e.id, label: e.label, tier, remainingPct: 0, note: 'not reachable', at: t };
    }
  }

  async function refreshOnce(): Promise<UsageReading[]> {
    const t = now();
    const next = new Map<string, UsageReading>();
    for (const r of readingsFromPlanUsage(deps.planUsage(), t)) next.set(r.source, r);
    if (deps.claudeOAuthUsage) {
      const claudeLive = await deps.claudeOAuthUsage().catch(() => null);
      if (claudeLive) next.set(claudeLive.source, claudeLive);
    }
    for (const e of await deps.endpoints().catch(() => [])) next.set(e.id, await endpointReading(e, t));
    const inUse = new Set(await deps.clisInUse().catch(() => []));
    for (const [cli, label] of Object.entries(PROBED_CLIS)) {
      if (!inUse.has(cli)) continue;
      const screen = await deps.probeUsageScreen(cli).catch(() => null);
      const parsed = screen ? parseUsageScreenWindows(screen) : { remainingPct: undefined, windows: [] };
      const pct = parsed.remainingPct;
      next.set(cli, {
        source: cli,
        label,
        tier: 'subscription',
        remainingPct: pct,
        ...(parsed.windows.length ? { windows: parsed.windows } : {}),
        note: screen === null ? 'probe failed' : pct === undefined ? 'could not read /usage' : undefined,
        at: t,
      });
    }
    // A source read before but not this time (a CLI not probed now) keeps its last reading.
    for (const [k, v] of readings) if (!next.has(k)) next.set(k, v);
    const quota = await readQuota().catch(() => undefined);
    for (const [k, v] of next) {
      const b = quota?.bench[k];
      next.set(k, { ...v, benchedUntil: b && b.until > t ? b.until : undefined });
    }
    readings = next;
    const list = [...next.values()];
    deps.onChange(list);
    return list;
  }

  return {
    readings: () => readings,
    list: () => [...readings.values()],
    refresh(): Promise<UsageReading[]> {
      running ??= refreshOnce().finally(() => (running = undefined));
      return running;
    },
  };
}
export type UsageMonitor = ReturnType<typeof createUsageMonitor>;
