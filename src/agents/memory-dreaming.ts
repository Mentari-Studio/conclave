/**
 * @fileoverview 3-Phase Background Memory Consolidation ("Dreaming", OpenClaw 2.0) +
 * Dialectic User Modeling (Hermes / Honcho-style).
 *
 * Runs off the critical reply path (on demand or via curator scheduler):
 *   1. Light Sleep — gather recent episodic summaries, finished task outcomes, and existing memory;
 *      deduplicate near-identical candidates via Jaccard token similarity.
 *   2. REM Sleep   — cluster recurring themes & classify durable domain facts vs user preference /
 *      working-style patterns (dialectic user modeling).
 *   3. Deep Sleep  — score candidates by evidence (frequency + recency + specificity), run strict
 *      safety/injection checks (`cleanEntry`), promote top items into `MEMORY.md` / `USER.md`, and
 *      append a human-readable entry to `<agent>/DREAMS.md` + `dreams.json`.
 */
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { agentDir, getAgent, readJsonFile, writeFileAtomic } from './agent-store.js';
import { readDaemonConfig, recordDaemonRun } from './daemon-settings.js';
import { cleanEntry, mutateMemory, readMemory, readRecentDailyNotes } from './memory-store.js';
import { extractAndRecordEntities } from './memory-graph.js';
import { recentSummaries } from './session-index.js';
import { listTasks } from './task-store.js';

export interface DreamEntry {
  at: number;
  mode?: 'llm' | 'heuristic';
  modelUsed?: string;
  lightCandidates: number;
  dedupedOut: number;
  remThemes: string[];
  promotedMemory: string[];
  promotedUserModel: string[];
  prunedMemory?: string[];
  narrative: string;
}

const STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'from',
  'into',
  'when',
  'then',
  'have',
  'will',
  'were',
  'been',
  'task',
  'done',
  'agent',
  'user',
  'result',
  'summary',
  'should',
  'could',
  'would',
  'about',
  'there',
  'their',
]);

const USER_PREFERENCE_RE =
  /\b(prefer(?:s|red)?|always|never|style|terse|concise|brief|avoid|convention|workflow|format|likes?\s+to|wants?\s+to|do\s+not)\b/i;

export function tokenizeForSimilarity(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
  return new Set(words);
}

/** Pure Jaccard similarity in [0, 1] over normalized content tokens. */
export function jaccardSimilarity(a: string, b: string): number {
  const sa = tokenizeForSimilarity(a);
  const sb = tokenizeForSimilarity(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  const union = sa.size + sb.size - inter;
  return union === 0 ? 0 : inter / union;
}

export interface DreamCandidate {
  text: string;
  source: 'task' | 'memory' | 'summary' | 'daily';
  createdAt: number;
  count: number;
  isUserPreference: boolean;
  score: number;
}

/**
 * Pure 3-phase consolidation pipeline over candidate texts and existing memory.
 * Keeps promotion strict so noise never pollutes `MEMORY.md` or `USER.md`.
 */
export function runDreamPipeline(input: {
  rawCandidates: Array<{ text: string; source: 'task' | 'memory' | 'summary' | 'daily'; createdAt: number }>;
  existingMemory: string[];
  existingUser: string[];
  now?: number;
  maxPromoteMemory?: number;
  maxPromoteUser?: number;
}): {
  dedupedOut: number;
  themes: string[];
  promoteMemory: string[];
  promoteUser: string[];
} {
  const now = input.now ?? Date.now();
  const existingAll = [...input.existingMemory, ...input.existingUser];

  // Phase 1: Light Sleep — normalize, skip already-remembered items, merge near-duplicates (>= 0.72 Jaccard).
  const staged: Array<{
    text: string;
    source: 'task' | 'memory' | 'summary' | 'daily';
    createdAt: number;
    count: number;
  }> = [];
  let dedupedOut = 0;
  for (const raw of input.rawCandidates) {
    const text = raw.text.replace(/\s+/g, ' ').trim().slice(0, 260);
    if (text.length < 18) continue;
    if (existingAll.some((e) => jaccardSimilarity(e, text) >= 0.72)) {
      dedupedOut++;
      continue;
    }
    const dup = staged.find((s) => jaccardSimilarity(s.text, text) >= 0.72);
    if (dup) {
      dup.count++;
      dup.createdAt = Math.max(dup.createdAt, raw.createdAt);
      dedupedOut++;
    } else {
      staged.push({ text, source: raw.source, createdAt: raw.createdAt, count: 1 });
    }
  }

  // Phase 2: REM Sleep — extract recurring concept themes and classify user-modeling preferences.
  const freq = new Map<string, number>();
  for (const s of staged) {
    for (const tok of tokenizeForSimilarity(s.text)) freq.set(tok, (freq.get(tok) ?? 0) + s.count);
  }
  const themes = [...freq.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([t]) => t);

  // Phase 3: Deep Sleep — score candidates by evidence (frequency + recency + specificity + theme alignment).
  const scored: DreamCandidate[] = staged.map((s) => {
    const ageDays = Math.max(0, (now - s.createdAt) / 86_400_000);
    const recency = Math.max(0.2, 1 - ageDays / 14);
    const toks = tokenizeForSimilarity(s.text);
    const themeHits = themes.filter((t) => toks.has(t)).length;
    const specificity = Math.min(1, toks.size / 12);
    const score = s.count * 1.4 + recency * 0.8 + specificity * 0.6 + themeHits * 0.5;
    return { ...s, isUserPreference: USER_PREFERENCE_RE.test(s.text), score };
  });

  scored.sort((a, b) => b.score - a.score);
  const threshold = 2.0;
  const maxMem = input.maxPromoteMemory ?? 3;
  const maxUser = input.maxPromoteUser ?? 2;
  const promoteMemory: string[] = [];
  const promoteUser: string[] = [];

  for (const c of scored) {
    if (c.score < threshold) continue;
    let safe: string;
    try {
      safe = cleanEntry(c.text);
    } catch {
      continue;
    }
    if (c.isUserPreference) {
      if (promoteUser.length < maxUser) promoteUser.push(safe);
    } else if (promoteMemory.length < maxMem) {
      promoteMemory.push(safe);
    }
  }

  return { dedupedOut, themes, promoteMemory, promoteUser };
}

function dreamsJsonPath(agentId: string): string {
  return join(agentDir(agentId), 'dreams.json');
}

function dreamsMdPath(agentId: string): string {
  return join(agentDir(agentId), 'DREAMS.md');
}

export async function readDreamDiary(agentId: string): Promise<DreamEntry[]> {
  const data = await readJsonFile(dreamsJsonPath(agentId)).catch(() => undefined);
  return Array.isArray(data) ? (data as DreamEntry[]) : [];
}

function buildDreamLlmPrompt(
  candidates: Array<{ text: string; source: string }>,
  existingMemory: string[],
  existingUser: string[]
): string {
  return [
    'You are performing 3-phase background memory consolidation ("Dreaming") for an AI agent.',
    'Review the recent task outcomes, episodic summaries, and daily logs against existing MEMORY.md and USER.md.',
    'Return ONLY a single JSON object with keys:',
    '- "themes": string[] (up to 6 recurring engineering/domain themes)',
    '- "promoteMemory": string[] (up to 3 concise durable technical facts not already in MEMORY.md, <=220 chars each)',
    '- "promoteUser": string[] (up to 2 durable user communication/workflow preferences not in USER.md, <=220 chars each)',
    '- "pruneMemory": string[] (exact substrings of obsolete/duplicate entries in MEMORY.md to remove, usually [])',
    '- "narrative": string (1-2 sentence human-readable Dream Diary reflection)',
    'Never invent facts, never include secrets, and keep arrays empty if nothing is truly durable.',
    '',
    'Existing MEMORY.md:',
    existingMemory.length ? existingMemory.map((e) => `- ${e}`).join('\n') : '(empty)',
    '',
    'Existing USER.md:',
    existingUser.length ? existingUser.map((e) => `- ${e}`).join('\n') : '(empty)',
    '',
    'Recent candidates:',
    candidates
      .slice(0, 35)
      .map((c) => `- [${c.source}] ${c.text}`)
      .join('\n'),
  ].join('\n');
}

/** Run a full 3-phase Dreaming consolidation sweep for one agent and update its Dream Diary. */
export async function dreamAgent(
  agentId: string,
  now = Date.now(),
  opts: { useLlm?: boolean; cli?: string; model?: string } = {}
): Promise<DreamEntry> {
  const startedAt = Date.now();
  const dreamCfg = readDaemonConfig().dreaming;
  const effUseLlm = opts.useLlm ?? dreamCfg.mode !== 'heuristic';
  const effOverride = {
    cli: opts.cli ?? dreamCfg.cli,
    model: opts.model ?? dreamCfg.model,
  };
  const [mem, userMem, tasks, dailyNotes, agent] = await Promise.all([
    readMemory('memory', agentId).catch(() => ({ entries: [] as Array<{ text: string }> })),
    readMemory('user', agentId).catch(() => ({ entries: [] as Array<{ text: string }> })),
    listTasks().catch(() => []),
    readRecentDailyNotes(agentId, 7).catch(() => []),
    getAgent(agentId).catch(() => undefined),
  ]);
  const summaries = recentSummaries(agentId, 25);

  const recentTasks = tasks
    .filter((t) => (t.to === agentId || t.from === agentId) && t.state === 'done' && t.result?.summary)
    .slice(0, 30);

  const rawCandidates: Array<{ text: string; source: 'task' | 'memory' | 'summary' | 'daily'; createdAt: number }> = [
    ...recentTasks.map((t) => ({
      text: `${t.title}: ${t.result!.summary}`.slice(0, 260),
      source: 'task' as const,
      createdAt: t.endedAt ?? t.updatedAt,
    })),
    ...summaries.map((s) => ({
      text: s.text.slice(0, 260),
      source: 'summary' as const,
      createdAt: s.createdAt,
    })),
    ...dailyNotes.map((d) => ({
      text: d.text.slice(0, 260),
      source: 'daily' as const,
      createdAt: d.createdAt,
    })),
  ];

  const existingMemory = mem.entries.map((e) => e.text);
  const existingUser = userMem.entries.map((e) => e.text);

  const heuristic = runDreamPipeline({
    rawCandidates,
    existingMemory,
    existingUser,
    now,
  });

  let mode: 'llm' | 'heuristic' = 'heuristic';
  let modelUsed = effUseLlm ? 'heuristic (not enough candidates)' : 'heuristic (no LLM)';
  let llmFallbackError: string | undefined;
  let themes = heuristic.themes;
  let toPromoteMemory = heuristic.promoteMemory;
  let toPromoteUser = heuristic.promoteUser;
  let toPruneMemory: string[] = [];
  let llmNarrative = '';

  if (effUseLlm && agent && rawCandidates.length >= 2 && process.env.VITEST !== 'true') {
    const { oneShot, resolveReviewChoice } = await import('./learning.js');
    const resolved = resolveReviewChoice(agent, effOverride);
    try {
      const out = await oneShot(
        agent,
        buildDreamLlmPrompt(rawCandidates, existingMemory, existingUser),
        undefined,
        effOverride
      );
      const strArr = (v: unknown, max: number) =>
        Array.isArray(v)
          ? v
              .filter((x): x is string => typeof x === 'string' && x.trim().length >= 8)
              .map((x) => x.trim().slice(0, 240))
              .slice(0, max)
          : [];
      mode = 'llm';
      modelUsed = resolved.label;
      themes = strArr(out.themes, 6);
      toPromoteMemory = strArr(out.promoteMemory, 3);
      toPromoteUser = strArr(out.promoteUser, 2);
      toPruneMemory = strArr(out.pruneMemory, 3);
      if (typeof out.narrative === 'string' && out.narrative.trim()) {
        llmNarrative = out.narrative.trim().slice(0, 500);
      }
    } catch (err) {
      llmFallbackError = err instanceof Error ? err.message : String(err);
      modelUsed = `heuristic (LLM fallback from ${resolved.label})`;
    }
  }

  const prunedMemory: string[] = [];
  for (const match of toPruneMemory) {
    try {
      await mutateMemory('memory', { op: 'remove', match }, { writer: 'curator' }, { agentId });
      prunedMemory.push(match);
    } catch {
      /* entry not found or already pruned */
    }
  }

  const promotedMemory: string[] = [];
  for (const text of toPromoteMemory) {
    try {
      const safe = cleanEntry(text);
      await mutateMemory('memory', { op: 'add', text: safe }, { writer: 'curator' }, { agentId });
      promotedMemory.push(safe);
    } catch {
      /* cap reached or threat filtered */
    }
  }

  const promotedUserModel: string[] = [];
  for (const text of toPromoteUser) {
    try {
      const safe = cleanEntry(text);
      await mutateMemory('user', { op: 'add', text: safe }, { writer: 'curator' }, { agentId });
      promotedUserModel.push(safe);
    } catch {
      /* cap reached or threat filtered */
    }
  }

  // Populate cross-session Entity & User-Modeling Graph from promoted facts & recent candidates.
  for (const text of [...promotedMemory, ...promotedUserModel, ...rawCandidates.slice(0, 12).map((c) => c.text)]) {
    try {
      extractAndRecordEntities(agentId, text, 'dream');
    } catch {
      /* non-fatal graph extraction */
    }
  }

  const narrative =
    llmNarrative ||
    [
      `Light Sleep reviewed ${rawCandidates.length} items (${heuristic.dedupedOut} deduplicated).`,
      themes.length ? `REM themes: ${themes.join(', ')}.` : 'REM found no dominant recurring themes yet.',
      promotedMemory.length || promotedUserModel.length
        ? `Deep Sleep promoted ${promotedMemory.length} durable memory entries and ${promotedUserModel.length} user-style insights.`
        : 'Deep Sleep kept memory clean (no candidates crossed the promotion threshold).',
    ].join(' ');

  const entry: DreamEntry = {
    at: now,
    mode,
    modelUsed,
    lightCandidates: rawCandidates.length,
    dedupedOut: heuristic.dedupedOut,
    remThemes: themes,
    promotedMemory,
    promotedUserModel,
    ...(prunedMemory.length ? { prunedMemory } : {}),
    narrative,
  };

  const prev = await readDreamDiary(agentId);
  const next = [entry, ...prev].slice(0, 30);
  await fs.mkdir(agentDir(agentId), { recursive: true });
  await writeFileAtomic(dreamsJsonPath(agentId), JSON.stringify(next, null, 2));
  const md = [
    '# Dream Diary',
    '',
    ...next.map((d) =>
      [
        `## ${new Date(d.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
        d.narrative,
        ...(d.promotedMemory.length
          ? ['', '**Promoted to MEMORY.md:**', ...d.promotedMemory.map((m) => `- ${m}`)]
          : []),
        ...(d.promotedUserModel.length
          ? ['', '**Updated USER.md model:**', ...d.promotedUserModel.map((u) => `- ${u}`)]
          : []),
        '',
      ].join('\n')
    ),
  ].join('\n');
  await writeFileAtomic(dreamsMdPath(agentId), md);
  const outputPaths = [
    dreamsMdPath(agentId),
    dreamsJsonPath(agentId),
    ...(promotedMemory.length || prunedMemory.length ? [join(agentDir(agentId), 'MEMORY.md')] : []),
  ];
  recordDaemonRun({
    daemon: 'dreaming',
    at: now,
    agentId,
    status: 'success',
    modelUsed,
    summary: narrative,
    outputPaths,
    ...(llmFallbackError ? { error: `LLM fallback: ${llmFallbackError}` } : {}),
    durationMs: Date.now() - startedAt,
  });
  return entry;
}
