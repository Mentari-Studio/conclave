/** The data dir and ConclaveHub's own secrets are on the sensitive-path list. */
import { describe, it, expect } from 'vitest';
import { isSensitivePath } from '../src/web/sensitive-path.js';

describe('sensitive paths', () => {
  it('covers the data dir and ConclaveHub secrets', () => {
    for (const f of [
      'hook-secret',
      'users.json',
      'agent-key',
      'agent-tokens/abc',
      'member.json',
      'host-members.json',
      'conclavehub.db',
      'conclavehub.db-wal',
      'agents.db',
      'imported-20261201-1200/chat/ws/general.jsonl',
    ])
      expect(isSensitivePath(`/home/u/.conclavehub/${f}`), f).toBe(true);
    expect(isSensitivePath('/home/u/.conclavehub-beta/member.json')).toBe(true);
    expect(isSensitivePath('/home/u/.conclavehub/notes.md')).toBe(false);
  });
});
