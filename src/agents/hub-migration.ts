/**
 * @fileoverview Hub-to-Member migration: exports local hub state (agents, memory, skills,
 * workspaces, messages, threads, meetings, tasks, channel reads, and hub docs) so a
 * self-hosted Hub can sync into a new Cloud/Remote Hub, switch itself into Member mode,
 * and remove the old local hub data only after verified import.
 */
import fs from 'node:fs/promises';
import { z } from 'zod';
import { exportAgents, restoreAgents, type AgentBackup } from './agent-backup.js';
import { AgentStoreError, agentsRoot, serialized } from './agent-store.js';
import { db, tx } from './conclave-db.js';

export const HUB_MIGRATION_VERSION = 1;

const MIGRATED_DOC_KINDS = ['org', 'quota', 'ticket', 'announcement', 'scheduled-post', 'chat-session'] as const;
const PURGED_DOC_KINDS = [...MIGRATED_DOC_KINDS, 'member'] as const;

export const HubMigrationBundleSchema = z.object({
  version: z.literal(HUB_MIGRATION_VERSION),
  createdAt: z.number(),
  agents: z.object({
    version: z.number(),
    createdAt: z.number(),
    files: z.record(z.string(), z.string()),
  }),
  tables: z.object({
    workspaces: z.array(z.record(z.string(), z.unknown())).default([]),
    meetings: z.array(z.record(z.string(), z.unknown())).default([]),
    tasks: z.array(z.record(z.string(), z.unknown())).default([]),
    messages: z.array(z.record(z.string(), z.unknown())).default([]),
    threads: z.array(z.record(z.string(), z.unknown())).default([]),
    channelReads: z.array(z.record(z.string(), z.unknown())).default([]),
  }),
  docs: z
    .array(
      z.object({
        kind: z.string(),
        id: z.string(),
        doc: z.string(),
        sort: z.number().default(0),
      })
    )
    .default([]),
});

export type HubMigrationBundle = z.infer<typeof HubMigrationBundleSchema>;

export interface HubMigrationImportSummary {
  agentsWritten: number;
  agentsSkipped: number;
  workspaces: number;
  meetings: number;
  tasks: number;
  messages: number;
  threads: number;
  channelReads: number;
  docs: number;
}

export interface HubMigrationPurgeSummary {
  workspaces: number;
  agents: number;
  messages: number;
  meetings: number;
  tasks: number;
  docs: number;
}

/** Collects a full snapshot of this hub's data plus the local case names to allowlist on the new member. */
export async function exportHubMigrationBundle(): Promise<{
  bundle: HubMigrationBundle;
  localCaseNames: string[];
}> {
  const agents: AgentBackup = await exportAgents();
  const d = db();
  const workspaces = d.prepare('SELECT * FROM workspaces').all();
  const meetings = d.prepare('SELECT * FROM meetings').all();
  const tasks = d.prepare('SELECT * FROM tasks').all();
  const messages = d.prepare('SELECT id, ws, channel, thread, ts, text, doc FROM messages ORDER BY seq ASC').all();
  const threads = d.prepare('SELECT * FROM threads').all();
  const channelReads = d.prepare('SELECT * FROM channel_reads').all();
  const placeholders = MIGRATED_DOC_KINDS.map(() => '?').join(', ');
  const docs = d
    .prepare(`SELECT kind, id, doc, sort FROM docs WHERE kind IN (${placeholders})`)
    .all(...MIGRATED_DOC_KINDS)
    .map((r) => ({
      kind: String(r.kind),
      id: String(r.id),
      doc: String(r.doc),
      sort: Number(r.sort ?? 0),
    }));

  const localCaseNames = Array.from(
    new Set(
      workspaces
        .filter((w) => !w.host || w.host === 'local')
        .map((w) => String(w.case_name || '').trim())
        .filter(Boolean)
    )
  );

  return {
    bundle: {
      version: HUB_MIGRATION_VERSION,
      createdAt: Date.now(),
      agents,
      tables: { workspaces, meetings, tasks, messages, threads, channelReads },
      docs,
    },
    localCaseNames,
  };
}

function rewriteLocalHostDoc(docText: string, memberId: string): string {
  try {
    const parsed = JSON.parse(docText) as Record<string, unknown>;
    if (!parsed.host || parsed.host === 'local') {
      parsed.host = memberId;
      return JSON.stringify(parsed);
    }
    return docText;
  } catch {
    return docText;
  }
}

/**
 * Additively imports a hub migration bundle into this hub.
 * Rewrites `host = 'local'` workspaces to `memberId` so this hub routes them back to the newly converted member.
 */
export async function importHubMigrationBundle(
  rawBundle: unknown,
  memberId: string
): Promise<HubMigrationImportSummary> {
  const parsed = HubMigrationBundleSchema.safeParse(rawBundle);
  if (!parsed.success) {
    throw new AgentStoreError(`Invalid migration bundle: ${parsed.error.issues[0]?.message ?? 'bad shape'}`, 'invalid');
  }
  const bundle = parsed.data;
  const agentResult = await restoreAgents(bundle.agents);

  const counts = tx((d) => {
    let workspaces = 0;
    const insWs = d.prepare(
      `INSERT OR IGNORE INTO workspaces (id, name, case_name, host, lead_agent, sensitive, created_at, updated_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const w of bundle.tables.workspaces) {
      const origHost = String(w.host ?? 'local');
      const nextHost = !origHost || origHost === 'local' ? memberId : origHost;
      const nextDoc = rewriteLocalHostDoc(String(w.doc ?? '{}'), memberId);
      const r = insWs.run(
        String(w.id),
        String(w.name ?? ''),
        String(w.case_name ?? ''),
        nextHost,
        w.lead_agent != null ? String(w.lead_agent) : null,
        Number(w.sensitive ?? 0),
        Number(w.created_at ?? Date.now()),
        Number(w.updated_at ?? Date.now()),
        nextDoc
      );
      if (Number(r.changes) > 0) workspaces++;
    }

    let meetings = 0;
    const insMeeting = d.prepare(
      `INSERT OR IGNORE INTO meetings (id, ws, channel, state, created_at, updated_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const m of bundle.tables.meetings) {
      const r = insMeeting.run(
        String(m.id),
        String(m.ws ?? ''),
        String(m.channel ?? ''),
        String(m.state ?? 'ended'),
        Number(m.created_at ?? Date.now()),
        Number(m.updated_at ?? Date.now()),
        String(m.doc ?? '{}')
      );
      if (Number(r.changes) > 0) meetings++;
    }

    let tasks = 0;
    const insTask = d.prepare(
      `INSERT OR IGNORE INTO tasks
         (id, case_name, state, from_agent, to_agent, dedupe_key, worker_session_id, created_at, updated_at, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const t of bundle.tables.tasks) {
      const r = insTask.run(
        String(t.id),
        String(t.case_name ?? ''),
        String(t.state ?? 'open'),
        String(t.from_agent ?? ''),
        String(t.to_agent ?? ''),
        String(t.dedupe_key ?? ''),
        t.worker_session_id != null ? String(t.worker_session_id) : null,
        Number(t.created_at ?? Date.now()),
        Number(t.updated_at ?? Date.now()),
        String(t.doc ?? '{}')
      );
      if (Number(r.changes) > 0) tasks++;
    }

    let messages = 0;
    const insMsg = d.prepare(
      `INSERT OR IGNORE INTO messages (id, ws, channel, thread, ts, text, doc)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const msg of bundle.tables.messages) {
      const r = insMsg.run(
        String(msg.id),
        String(msg.ws ?? ''),
        String(msg.channel ?? ''),
        msg.thread != null ? String(msg.thread) : null,
        Number(msg.ts ?? Date.now()),
        String(msg.text ?? ''),
        String(msg.doc ?? '{}')
      );
      if (Number(r.changes) > 0) messages++;
    }

    let threads = 0;
    const insThread = d.prepare(
      `INSERT OR IGNORE INTO threads (root_id, ws, channel, reply_count, last_reply_at, participants)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const th of bundle.tables.threads) {
      const r = insThread.run(
        String(th.root_id),
        String(th.ws ?? ''),
        String(th.channel ?? ''),
        Number(th.reply_count ?? 0),
        Number(th.last_reply_at ?? Date.now()),
        String(th.participants ?? '[]')
      );
      if (Number(r.changes) > 0) threads++;
    }

    let channelReads = 0;
    const insRead = d.prepare(
      `INSERT OR IGNORE INTO channel_reads (username, ws, channel, last_read_ts)
       VALUES (?, ?, ?, ?)`
    );
    for (const cr of bundle.tables.channelReads) {
      const r = insRead.run(
        String(cr.username ?? ''),
        String(cr.ws ?? ''),
        String(cr.channel ?? ''),
        Number(cr.last_read_ts ?? 0)
      );
      if (Number(r.changes) > 0) channelReads++;
    }

    let docs = 0;
    const allowedKinds = new Set<string>(MIGRATED_DOC_KINDS);
    const insDoc = d.prepare('INSERT OR IGNORE INTO docs (kind, id, doc, sort) VALUES (?, ?, ?, ?)');
    for (const doc of bundle.docs) {
      if (!allowedKinds.has(doc.kind)) continue;
      const r = insDoc.run(doc.kind, doc.id, doc.doc, doc.sort);
      if (Number(r.changes) > 0) docs++;
    }

    return { workspaces, meetings, tasks, messages, threads, channelReads, docs };
  });

  return {
    agentsWritten: agentResult.written.length,
    agentsSkipped: agentResult.skipped.length,
    ...counts,
  };
}

/**
 * Removes old local hub data after a verified migration to a new hub.
 * Preserves `member-config`, `member-session`, `profile`, `user-prefs`, and `device-token`.
 */
export async function purgeOldHubData(): Promise<HubMigrationPurgeSummary> {
  const counts = tx((d) => {
    const workspaces = Number(d.prepare('DELETE FROM workspaces').run().changes);
    const agents = Number(d.prepare('DELETE FROM agents').run().changes);
    d.prepare('DELETE FROM agent_sessions').run();
    const meetings = Number(d.prepare('DELETE FROM meetings').run().changes);
    const tasks = Number(d.prepare('DELETE FROM tasks').run().changes);
    const messages = Number(d.prepare('DELETE FROM messages').run().changes);
    d.prepare('DELETE FROM threads').run();
    d.prepare('DELETE FROM channel_reads').run();
    d.prepare('DELETE FROM chat_files').run();
    d.prepare('DELETE FROM learned').run();
    const placeholders = PURGED_DOC_KINDS.map(() => '?').join(', ');
    const docs = Number(d.prepare(`DELETE FROM docs WHERE kind IN (${placeholders})`).run(...PURGED_DOC_KINDS).changes);
    return { workspaces, agents, messages, meetings, tasks, docs };
  });

  await serialized(async () => {
    await fs.rm(agentsRoot(), { recursive: true, force: true }).catch(() => {});
  });

  return counts;
}
