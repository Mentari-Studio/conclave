/**
 * @fileoverview Cross-session Entity & User-Modeling Graph (Hermes / Honcho-style memory).
 *
 * Persists structured entities (`person`, `repo`, `service`, `concept`, `preference`) and
 * subject-predicate-object relations in SQLite (`memory_entities`, `memory_relations`).
 * Populated automatically from `MEMORY.md` / `USER.md` writes and 3-phase Memory Dreaming,
 * and queryable via HTTP (`GET /api/agents/:id/memory-graph`) and MCP (`memory_graph_query`).
 */
import { randomUUID } from 'node:crypto';
import { db } from './conclavehub-db.js';
import { redactSecrets } from './text-safety.js';

export type EntityKind = 'person' | 'repo' | 'service' | 'concept' | 'preference';

export interface MemoryEntity {
  id: string;
  agentId: string;
  name: string;
  kind: EntityKind;
  summary: string;
  mentions: number;
  updatedAt: number;
}

export interface MemoryRelation {
  id: string;
  agentId: string;
  subject: string;
  predicate: string;
  object: string;
  confidence: number;
  source: string;
  updatedAt: number;
}

function normName(raw: string): string {
  return redactSecrets(raw).replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function upsertEntity(
  agentId: string,
  input: { name: string; kind?: EntityKind; summary?: string }
): MemoryEntity | null {
  const name = normName(input.name);
  if (name.length < 2) return null;
  const kind: EntityKind = input.kind ?? 'concept';
  const summary = redactSecrets(input.summary ?? '')
    .trim()
    .slice(0, 320);
  const now = Date.now();
  const d = db();
  const existing = d
    .prepare('SELECT id, mentions, summary FROM memory_entities WHERE agent_id = ? AND name = ? AND kind = ?')
    .get(agentId, name, kind) as { id: string; mentions: number; summary: string } | undefined;

  if (existing) {
    const nextMentions = Number(existing.mentions) + 1;
    const nextSummary = summary || existing.summary;
    d.prepare('UPDATE memory_entities SET mentions = ?, summary = ?, updated_at = ? WHERE id = ?').run(
      nextMentions,
      nextSummary,
      now,
      existing.id
    );
    return { id: existing.id, agentId, name, kind, summary: nextSummary, mentions: nextMentions, updatedAt: now };
  }

  const id = `ent_${randomUUID().slice(0, 10)}`;
  d.prepare(
    'INSERT INTO memory_entities (id, agent_id, name, kind, summary, mentions, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)'
  ).run(id, agentId, name, kind, summary, now);
  return { id, agentId, name, kind, summary, mentions: 1, updatedAt: now };
}

export function upsertRelation(
  agentId: string,
  input: { subject: string; predicate: string; object: string; confidence?: number; source?: string }
): MemoryRelation | null {
  const subject = normName(input.subject);
  const predicate = normName(input.predicate).toLowerCase();
  const object = normName(input.object);
  if (subject.length < 2 || predicate.length < 2 || object.length < 2) return null;
  const confidence = Math.max(0.1, Math.min(1, Number(input.confidence ?? 0.75)));
  const source = (input.source ?? 'memory').slice(0, 40);
  const now = Date.now();
  const d = db();
  const existing = d
    .prepare(
      'SELECT id, confidence FROM memory_relations WHERE agent_id = ? AND subject = ? AND predicate = ? AND object = ?'
    )
    .get(agentId, subject, predicate, object) as { id: string; confidence: number } | undefined;

  if (existing) {
    const bumped = Math.min(1, Number(existing.confidence) + 0.08);
    d.prepare('UPDATE memory_relations SET confidence = ?, source = ?, updated_at = ? WHERE id = ?').run(
      bumped,
      source,
      now,
      existing.id
    );
    return { id: existing.id, agentId, subject, predicate, object, confidence: bumped, source, updatedAt: now };
  }

  const id = `rel_${randomUUID().slice(0, 10)}`;
  d.prepare(
    'INSERT INTO memory_relations (id, agent_id, subject, predicate, object, confidence, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, agentId, subject, predicate, object, confidence, source, now);
  return { id, agentId, subject, predicate, object, confidence, source, updatedAt: now };
}

/**
 * Deterministic extractor for entities and subject-predicate-object facts from memory or dream text.
 * Never makes external network calls so it can run safely inside memory writes and dreaming loops.
 */
export function extractAndRecordEntities(
  agentId: string,
  rawText: string,
  source = 'memory'
): { entities: number; relations: number } {
  const text = redactSecrets(String(rawText ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length < 6) return { entities: 0, relations: 0 };

  let entities = 0;
  let relations = 0;

  // 1. User preference / working-style facts (dialectic user modeling)
  const prefMatch =
    /\b(?:user|owner|human|i)\s+(prefers?|likes?|avoids?|wants?|uses?|always\s+uses?|never\s+uses?)\s+([^.;!\n]{3,90})/i.exec(
      text
    );
  if (prefMatch) {
    const verb = prefMatch[1].toLowerCase().replace(/\s+/g, '_');
    const target = prefMatch[2].trim();
    if (upsertEntity(agentId, { name: 'user', kind: 'person', summary: 'Primary workspace owner' })) entities++;
    if (upsertEntity(agentId, { name: target, kind: 'preference', summary: text.slice(0, 200) })) entities++;
    if (upsertRelation(agentId, { subject: 'user', predicate: verb, object: target, confidence: 0.82, source })) {
      relations++;
    }
  }

  // 2. Backticked code / service / repo identifiers
  const seenCode = new Set<string>();
  for (const m of text.matchAll(/`([a-zA-Z0-9_./:@-]{2,64})`/g)) {
    const tok = m[1].trim();
    if (!tok || seenCode.has(tok) || seenCode.size >= 6) continue;
    seenCode.add(tok);
    const kind: EntityKind = tok.includes('/') || tok.endsWith('.ts') || tok.endsWith('.js') ? 'repo' : 'service';
    if (upsertEntity(agentId, { name: tok, kind, summary: text.slice(0, 180) })) entities++;
  }

  // 3. @mentions (people or agents)
  for (const m of text.matchAll(/@([a-zA-Z0-9_-]{2,40})/g)) {
    if (upsertEntity(agentId, { name: m[1], kind: 'person', summary: text.slice(0, 160) })) entities++;
  }

  // 4. Explicit structural relations: "<Subject> uses|depends on|runs on|owns|connects to <Object>"
  const relMatch =
    /\b([A-Za-z0-9_./-]{2,48})\s+(uses|depends on|runs on|owns|connects to|deploys to|stores in)\s+([A-Za-z0-9_./ -]{2,64})/i.exec(
      text
    );
  if (relMatch) {
    const subj = relMatch[1].trim();
    const pred = relMatch[2].toLowerCase().trim();
    const obj = relMatch[3].split(/[.,;!\n]/)[0].trim();
    if (subj.toLowerCase() !== 'this' && subj.toLowerCase() !== 'it' && obj.length >= 2) {
      if (upsertEntity(agentId, { name: subj, kind: 'service', summary: text.slice(0, 160) })) entities++;
      if (upsertEntity(agentId, { name: obj, kind: 'concept', summary: text.slice(0, 160) })) entities++;
      if (upsertRelation(agentId, { subject: subj, predicate: pred, object: obj, confidence: 0.75, source })) {
        relations++;
      }
    }
  }

  return { entities, relations };
}

export function queryMemoryGraph(
  agentId: string,
  query = '',
  limit = 25
): { entities: MemoryEntity[]; relations: MemoryRelation[] } {
  const cap = Math.max(1, Math.min(100, Math.floor(limit || 25)));
  const q = query.trim().toLowerCase();
  const d = db();

  const entityRows = q
    ? (d
        .prepare(
          `SELECT id, agent_id, name, kind, summary, mentions, updated_at
           FROM memory_entities
           WHERE agent_id = ? AND (lower(name) LIKE ? OR lower(summary) LIKE ? OR lower(kind) LIKE ?)
           ORDER BY mentions DESC, updated_at DESC LIMIT ?`
        )
        .all(agentId, `%${q}%`, `%${q}%`, `%${q}%`, cap) as Array<Record<string, unknown>>)
    : (d
        .prepare(
          `SELECT id, agent_id, name, kind, summary, mentions, updated_at
           FROM memory_entities
           WHERE agent_id = ?
           ORDER BY mentions DESC, updated_at DESC LIMIT ?`
        )
        .all(agentId, cap) as Array<Record<string, unknown>>);

  const relationRows = q
    ? (d
        .prepare(
          `SELECT id, agent_id, subject, predicate, object, confidence, source, updated_at
           FROM memory_relations
           WHERE agent_id = ? AND (lower(subject) LIKE ? OR lower(predicate) LIKE ? OR lower(object) LIKE ?)
           ORDER BY confidence DESC, updated_at DESC LIMIT ?`
        )
        .all(agentId, `%${q}%`, `%${q}%`, `%${q}%`, cap) as Array<Record<string, unknown>>)
    : (d
        .prepare(
          `SELECT id, agent_id, subject, predicate, object, confidence, source, updated_at
           FROM memory_relations
           WHERE agent_id = ?
           ORDER BY confidence DESC, updated_at DESC LIMIT ?`
        )
        .all(agentId, cap) as Array<Record<string, unknown>>);

  return {
    entities: entityRows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      name: String(r.name),
      kind: String(r.kind) as EntityKind,
      summary: String(r.summary ?? ''),
      mentions: Number(r.mentions ?? 1),
      updatedAt: Number(r.updated_at ?? 0),
    })),
    relations: relationRows.map((r) => ({
      id: String(r.id),
      agentId: String(r.agent_id),
      subject: String(r.subject),
      predicate: String(r.predicate),
      object: String(r.object),
      confidence: Number(r.confidence ?? 0.7),
      source: String(r.source ?? 'memory'),
      updatedAt: Number(r.updated_at ?? 0),
    })),
  };
}
