/** conclavehub.db: clean unified SQLite schema, transactions, docs CRUD, and FTS5 sync. */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  closeConclaveHubDb,
  db,
  deleteDoc,
  getDoc,
  listDocs,
  putDoc,
  resetConclaveHubDbForTests,
  tx,
} from '../src/agents/conclavehub-db.js';

beforeEach(() => {
  resetConclaveHubDbForTests();
});

describe('conclavehub-db', () => {
  it('initializes all normalized tables and FTS5 triggers on version 4', () => {
    expect(Number(db().prepare('PRAGMA user_version').get()?.user_version)).toBe(4);
    for (const tbl of [
      'docs',
      'workspaces',
      'agents',
      'agent_sessions',
      'meetings',
      'tasks',
      'messages',
      'messages_fts',
      'threads',
      'channel_reads',
      'chat_files',
      'custom_emoji',
      'learned',
    ]) {
      expect(db().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl)?.name).toBe(tbl);
    }
  });

  it('v4 moves the old #tasks channel to #agent-chat', () => {
    const d = db();
    d.prepare('INSERT INTO messages (id, ws, channel, thread, ts, text, doc) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'm-1',
      'w',
      'tasks',
      null,
      1,
      'hi',
      JSON.stringify({ id: 'm-1', channel: 'tasks', text: 'hi' })
    );
    d.prepare('INSERT INTO channel_reads (username, ws, channel, last_read_ts) VALUES (?, ?, ?, ?)').run(
      'u',
      'w',
      'tasks',
      1
    );
    d.prepare(
      'INSERT INTO workspaces (id, name, case_name, host, created_at, updated_at, doc) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'w',
      'W',
      'w',
      'local',
      1,
      1,
      JSON.stringify({
        channels: [
          { id: 'general', topic: '' },
          { id: 'tasks', topic: 'Work handed between agents' },
        ],
      })
    );
    d.exec('PRAGMA user_version = 3');
    closeConclaveHubDb();

    const after = db();
    expect(Number(after.prepare('PRAGMA user_version').get()?.user_version)).toBe(4);
    const msg = after.prepare('SELECT channel, doc FROM messages WHERE id = ?').get('m-1');
    expect(msg?.channel).toBe('agent-chat');
    expect(JSON.parse(String(msg?.doc)).channel).toBe('agent-chat');
    expect(after.prepare('SELECT channel FROM channel_reads').get()?.channel).toBe('agent-chat');
    const ws = JSON.parse(String(after.prepare('SELECT doc FROM workspaces WHERE id = ?').get('w')?.doc));
    expect(ws.channels.map((c: { id: string }) => c.id)).toEqual(['general', 'agent-chat']);
  });

  it('supports docs CRUD and transactional rollback', () => {
    putDoc('org', 'global', { nodes: { mira: { reportsTo: 'human' } } }, 10);
    expect(getDoc('org', 'global')).toEqual({ nodes: { mira: { reportsTo: 'human' } } });
    expect(listDocs('org')).toHaveLength(1);

    expect(() =>
      tx(() => {
        putDoc('quota', 'q1', { floor: 20 }, 1);
        throw new Error('boom');
      })
    ).toThrow('boom');
    expect(getDoc('quota', 'q1')).toBeUndefined();

    expect(deleteDoc('org', 'global')).toBe(true);
    expect(getDoc('org', 'global')).toBeUndefined();
  });
});
