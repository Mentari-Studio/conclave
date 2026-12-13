/**
 * @fileoverview Conclave memory provider seam (BRAINSTORM.md P2 #7).
 *
 * Default built-in provider is `hybrid-fts5-cosine`: runs SQLite FTS5 BM25 recall with
 * over-fetch, then reranks candidates using a hybrid score combining BM25 rank order,
 * dense character-trigram + token cosine similarity, and exponential recency decay.
 * External vector/embedding backends can still replace it via `setMemoryProvider()`.
 */
import { searchAgentSessions, type SearchHit } from './session-index.js';

export interface MemoryProvider {
  readonly name: string;
  search(agentId: string, query: string, limit: number, caseName?: string): Promise<SearchHit[]>;
}

function featureVector(text: string): Map<string, number> {
  const vec = new Map<string, number>();
  const norm = text.toLowerCase().replace(/[^a-z0-9_\s-]+/g, ' ');
  const tokens = norm.split(/\s+/).filter((t) => t.length >= 2);
  for (const tok of tokens) {
    vec.set(`w:${tok}`, (vec.get(`w:${tok}`) ?? 0) + 2);
    if (tok.length >= 4) {
      for (let i = 0; i <= tok.length - 3; i++) {
        const g = `g:${tok.slice(i, i + 3)}`;
        vec.set(g, (vec.get(g) ?? 0) + 0.5);
      }
    }
  }
  return vec;
}

export function cosineSimilarity(a: string, b: string): number {
  const va = featureVector(a);
  const vb = featureVector(b);
  if (va.size === 0 || vb.size === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [k, v] of va) {
    na += v * v;
    const bv = vb.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  for (const v of vb.values()) nb += v * v;
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

export function createHybridMemoryProvider(): MemoryProvider {
  return {
    name: 'hybrid-fts5-cosine',
    async search(agentId: string, query: string, limit: number, caseName?: string): Promise<SearchHit[]> {
      const clamped = Math.min(Math.max(limit, 1), 25);
      const candidates = await searchAgentSessions(agentId, query, Math.min(clamped * 3, 25), caseName);
      if (candidates.length <= 1) return candidates;
      const now = Date.now();
      const scored = candidates.map((hit, idx) => {
        const bm25RankScore = 1 / (1 + idx * 0.35);
        const semanticScore = cosineSimilarity(query, hit.snippet);
        const ageDays = Math.max(0, (now - hit.createdAt) / 86_400_000);
        const recencyScore = Math.exp(-ageDays / 30);
        const kindBoost = hit.kind === 'memory' ? 0.15 : hit.kind === 'summary' ? 0.08 : 0;
        const score = bm25RankScore * 0.45 + semanticScore * 0.4 + recencyScore * 0.15 + kindBoost;
        return { hit, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, clamped).map((s) => s.hit);
    },
  };
}

const builtin: MemoryProvider = createHybridMemoryProvider();
let current: MemoryProvider = builtin;

export const getMemoryProvider = (): MemoryProvider => current;
/** `undefined` restores the built-in hybrid provider. */
export function setMemoryProvider(p: MemoryProvider | undefined): void {
  current = p ?? builtin;
}
