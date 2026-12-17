/**
 * @fileoverview ConclaveHub memory provider seam (BRAINSTORM.md P2 #7).
 *
 * Built-in provider is `hybrid-fts5-cosine`:
 *   1. When a dense neural embedding provider is enabled (Ollama `/api/embed` or OpenAI-compatible
 *      `/v1/embeddings`), embeds the query and caches float32 vectors in `agents.db` (`doc_embeddings`),
 *      fusing FTS5 BM25 + dense cosine similarity via Reciprocal Rank Fusion (RRF).
 *   2. When no neural embedder is configured (or reachable), falls back cleanly to FTS5 BM25 +
 *      local character-trigram/token cosine reranking + exponential recency decay.
 */
import { z } from 'zod';
import { getDataDir } from '../config/instance.js';
import { openSecret, sealSecret } from '../secret-box.js';
import { getDoc, putDoc } from './conclavehub-db.js';
import {
  getDocEmbeddings,
  listAgentIndexedDocs,
  putDocEmbedding,
  searchAgentSessions,
  type SearchHit,
} from './session-index.js';

export interface MemoryProvider {
  readonly name: string;
  search(agentId: string, query: string, limit: number, caseName?: string): Promise<SearchHit[]>;
}

export const EmbeddingConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    provider: z.enum(['ollama', 'openai']).default('ollama'),
    baseUrl: z.string().url().max(500).default('http://127.0.0.1:11434'),
    model: z.string().min(1).max(120).default('nomic-embed-text'),
    apiKeyEnc: z.string().optional(),
  })
  .strict();

export type StoredEmbeddingConfig = z.infer<typeof EmbeddingConfigSchema>;

export interface PublicEmbeddingConfig {
  enabled: boolean;
  provider: 'ollama' | 'openai';
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
}

export function readEmbeddingConfig(): StoredEmbeddingConfig {
  const envUrl = process.env.CONCLAVEHUB_EMBEDDING_URL?.trim();
  const stored = getDoc<StoredEmbeddingConfig>('embedding-config', 'global');
  if (stored) {
    const parsed = EmbeddingConfigSchema.safeParse(stored);
    if (parsed.success) return parsed.data;
  }
  if (envUrl) {
    return {
      enabled: true,
      provider: process.env.CONCLAVEHUB_EMBEDDING_PROVIDER === 'openai' ? 'openai' : 'ollama',
      baseUrl: envUrl.replace(/\/+$/, ''),
      model: process.env.CONCLAVEHUB_EMBEDDING_MODEL?.trim() || 'nomic-embed-text',
    };
  }
  return EmbeddingConfigSchema.parse({});
}

export function readPublicEmbeddingConfig(): PublicEmbeddingConfig {
  const cfg = readEmbeddingConfig();
  return {
    enabled: cfg.enabled,
    provider: cfg.provider,
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    hasApiKey: !!cfg.apiKeyEnc || !!process.env.CONCLAVEHUB_EMBEDDING_API_KEY,
  };
}

export function writeEmbeddingConfig(input: {
  enabled?: boolean;
  provider?: 'ollama' | 'openai';
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}): PublicEmbeddingConfig {
  const cur = readEmbeddingConfig();
  const apiKeyEnc =
    input.apiKey === ''
      ? undefined
      : input.apiKey && input.apiKey !== '__KEEP__'
        ? sealSecret(getDataDir(), input.apiKey.trim())
        : cur.apiKeyEnc;
  const next = EmbeddingConfigSchema.parse({
    enabled: input.enabled ?? cur.enabled,
    provider: input.provider ?? cur.provider,
    baseUrl: (input.baseUrl ?? cur.baseUrl).trim().replace(/\/+$/, ''),
    model: (input.model ?? cur.model).trim(),
    ...(apiKeyEnc ? { apiKeyEnc } : {}),
  });
  putDoc('embedding-config', 'global', next);
  return readPublicEmbeddingConfig();
}

export function denseCosine(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    const av = a[i];
    const bv = b[i];
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/** Fetches a dense neural embedding vector from Ollama or an OpenAI-compatible `/v1/embeddings` server. */
export async function fetchDenseEmbedding(
  text: string,
  cfg: StoredEmbeddingConfig,
  fetchImpl: typeof fetch = fetch
): Promise<Float32Array | undefined> {
  const clean = text.trim().slice(0, 6000);
  if (!clean) return undefined;
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const apiKey =
    (cfg.apiKeyEnc ? openSecret(getDataDir(), cfg.apiKeyEnc) : undefined) || process.env.CONCLAVEHUB_EMBEDDING_API_KEY;
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  };
  try {
    if (cfg.provider === 'ollama') {
      const res = await fetchImpl(`${base}/api/embed`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: cfg.model, input: clean }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return undefined;
      const json = (await res.json()) as { embeddings?: number[][]; embedding?: number[] };
      const arr = Array.isArray(json.embeddings?.[0])
        ? json.embeddings[0]
        : Array.isArray(json.embedding)
          ? json.embedding
          : undefined;
      return arr && arr.length > 0 ? Float32Array.from(arr) : undefined;
    }
    const url = base.endsWith('/v1') ? `${base}/embeddings` : `${base}/v1/embeddings`;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: cfg.model, input: clean }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const arr = json.data?.[0]?.embedding;
    return Array.isArray(arr) && arr.length > 0 ? Float32Array.from(arr) : undefined;
  } catch {
    return undefined;
  }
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

export function createHybridMemoryProvider(fetchImpl: typeof fetch = fetch): MemoryProvider {
  return {
    name: 'hybrid-fts5-cosine',
    async search(agentId: string, query: string, limit: number, caseName?: string): Promise<SearchHit[]> {
      const clamped = Math.min(Math.max(limit, 1), 25);
      const bm25Hits = await searchAgentSessions(agentId, query, Math.min(clamped * 3, 25), caseName);
      const embCfg = readEmbeddingConfig();

      // Dense neural vector search fused with BM25 via Reciprocal Rank Fusion (RRF).
      if (embCfg.enabled) {
        const qVec = await fetchDenseEmbedding(query, embCfg, fetchImpl);
        if (qVec) {
          const docs = await listAgentIndexedDocs(agentId, 120, caseName);
          const cached = getDocEmbeddings(
            docs.map((d) => d.rowid),
            embCfg.model
          );
          // Lazily embed up to 12 uncached docs per query to keep interactive latency bounded.
          let embeddedNow = 0;
          for (const d of docs) {
            if (cached.has(d.rowid)) continue;
            if (embeddedNow >= 12) break;
            const v = await fetchDenseEmbedding(d.text, embCfg, fetchImpl);
            if (v) {
              putDocEmbedding(d.rowid, embCfg.model, v);
              cached.set(d.rowid, v);
              embeddedNow++;
            }
          }
          const denseRanked = docs
            .map((d) => {
              const v = cached.get(d.rowid);
              return v ? { doc: d, sim: denseCosine(qVec, v) } : undefined;
            })
            .filter((x): x is { doc: (typeof docs)[number]; sim: number } => !!x && x.sim > 0.15)
            .sort((a, b) => b.sim - a.sim)
            .slice(0, clamped * 3);

          const fused = new Map<string, { hit: SearchHit; score: number }>();
          const k = 40;
          bm25Hits.forEach((hit, rank) => {
            const key = `${hit.sessionId}:${hit.kind}:${hit.snippet.slice(0, 48)}`;
            const cur = fused.get(key) ?? { hit, score: 0 };
            cur.score += 1 / (k + rank + 1);
            fused.set(key, cur);
          });
          denseRanked.forEach(({ doc, sim }, rank) => {
            const hit: SearchHit = {
              sessionId: doc.sessionId,
              kind: doc.kind,
              ...(doc.caseName ? { caseName: doc.caseName } : {}),
              createdAt: doc.createdAt,
              snippet: doc.text.slice(0, 240),
            };
            const key = `${hit.sessionId}:${hit.kind}:${hit.snippet.slice(0, 48)}`;
            const cur = fused.get(key) ?? { hit, score: 0 };
            cur.score += 1 / (k + rank + 1) + sim * 0.02;
            fused.set(key, cur);
          });
          if (fused.size > 0) {
            return [...fused.values()]
              .sort((a, b) => b.score - a.score)
              .slice(0, clamped)
              .map((x) => x.hit);
          }
        }
      }

      if (bm25Hits.length <= 1) return bm25Hits;
      const now = Date.now();
      const scored = bm25Hits.map((hit, idx) => {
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
