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
import { agentDir, readJsonFile, writeFileAtomic } from './agent-store.js';
import { cleanEntry, mutateMemory, readMemory } from './memory-store.js';
import { listTasks } from './task-store.js';

export interface DreamEntry {
  at: number;
  lightCandidates: number;
  dedupedOut: number;
  remThemes: string[];
  promotedMemory: string[];
  promotedUserModel: string[];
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
  source: 'task' | 'memory';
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
  rawCandidates: Array<{ text: string; source: 'task' | 'memory'; createdAt: number }>;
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
  const staged: Array<{ text: string; source: 'task' | 'memory'; createdAt: number; count: number }> = [];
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

/** Run a full 3-phase Dreaming consolidation sweep for one agent and update its Dream Diary. */
export async function dreamAgent(agentId: string, now = Date.now()): Promise<DreamEntry> {
  const [mem, userMem, tasks] = await Promise.all([
    readMemory('memory', agentId).catch(() => ({ entries: [] as Array<{ text: string }> })),
    readMemory('user', agentId).catch(() => ({ entries: [] as Array<{ text: string }> })),
    listTasks().catch(() => []),
  ]);

  const recentTasks = tasks
    .filter((t) => (t.to === agentId || t.from === agentId) && t.state === 'done' && t.result?.summary)
    .slice(0, 40);

  const rawCandidates = recentTasks.map((t) => ({
    text: `${t.title}: ${t.result!.summary}`.slice(0, 260),
    source: 'task' as const,
    createdAt: t.endedAt ?? t.updatedAt,
  }));

  const result = runDreamPipeline({
    rawCandidates,
    existingMemory: mem.entries.map((e) => e.text),
    existingUser: userMem.entries.map((e) => e.text),
    now,
  });

  const promotedMemory: string[] = [];
  for (const text of result.promoteMemory) {
    try {
      await mutateMemory('memory', { op: 'add', text }, { writer: 'curator' }, { agentId });
      promotedMemory.push(text);
    } catch {
      /* cap reached or threat filtered */
    }
  }

  const promotedUserModel: string[] = [];
  for (const text of result.promoteUser) {
    try {
      await mutateMemory('user', { op: 'add', text }, { writer: 'curator' }, { agentId });
      promotedUserModel.push(text);
    } catch {
      /* cap reached or threat filtered */
    }
  }

  const narrative = [
    `Light Sleep reviewed ${rawCandidates.length} items (${result.dedupedOut} deduplicated).`,
    result.themes.length ? `REM themes: ${result.themes.join(', ')}.` : 'REM found no dominant recurring themes yet.',
    promotedMemory.length || promotedUserModel.length
      ? `Deep Sleep promoted ${promotedMemory.length} durable memory entries and ${promotedUserModel.length} user-style insights.`
      : 'Deep Sleep kept memory clean (no candidates crossed the promotion threshold).',
  ].join(' ');

  const entry: DreamEntry = {
    at: now,
    lightCandidates: rawCandidates.length,
    dedupedOut: result.dedupedOut,
    remThemes: result.themes,
    promotedMemory,
    promotedUserModel,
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
  return entry;
}
