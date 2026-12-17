/** Live Room phase 3 (frontend): which session each agent is watched in. */
import { describe, it, expect } from 'vitest';

import { cellView, liveRoomId, roomSessions } from '../src/web/public/conclavehub/thread-live.js';

describe('live room (frontend)', () => {
  it('names the room like the server', () => {
    expect(liveRoomId({ workspace: 'w', channel: 'general', thread: 'm-1' })).toBe('live~w~general~m-1');
  });

  it('watches a running worker session first, else the chat session', () => {
    const tasks = [
      { to: 'lena', state: 'done', workerSessionId: 's-old', createdAt: 1 },
      { to: 'lena', state: 'running', workerSessionId: 's-run', createdAt: 2 },
      { to: 'theo', state: 'queued', createdAt: 3 },
    ];
    const chat = { mira: { sessionId: 's-mira' }, lena: { sessionId: 's-lena-chat' }, theo: null };
    expect(roomSessions(tasks, chat)).toEqual({
      mira: { sessionId: 's-mira' },
      lena: { sessionId: 's-run', working: true },
    });
  });
});

describe('work cell', () => {
  const edit = { call: 'e', at: 1, screen: { kind: 'editor', file: 'a.html', patch: '' } };
  const test = { call: 't', at: 2, screen: { kind: 'terminal' }, output: 'Tests:       12 passed, 12 total' };
  it('shows the harness while watched, else the screen the agent is on, else its newest', () => {
    expect(cellView('lena', null, 's-1', true)).toEqual({ kind: 'live', agent: 'lena', session: 's-1' });
    expect(cellView('lena', { sessionId: 's-1', calls: [edit, test] }, 's-1', false)).toMatchObject({ kind: 'tests' });
    expect(cellView('lena', { sessionId: 's-1', active: edit, calls: [edit, test] }, 's-1', false)).toMatchObject({
      kind: 'editor',
    });
    expect(cellView('lena', { sessionId: 's-old', calls: [edit] }, 's-1', false)).toBeNull(); // a stale session
    expect(cellView('lena', undefined, undefined, false)).toBeNull();
  });
});
