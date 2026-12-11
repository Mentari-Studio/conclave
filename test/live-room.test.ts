/** Live Room phase 3: a thread's synthetic meeting for the activity feed. */
import { describe, it, expect } from 'vitest';
import {
  canWatchLiveRoom,
  liveRoomId,
  liveRoomMeeting,
  parseLiveRoomId,
  loadLiveRoom,
  liveWorker,
} from '../src/web/live-room.js';
import { MEETING_ID_PATTERN } from '../src/agents/meeting-store.js';
import type { Task } from '../src/agents/task-store.js';

const origin = { workspace: 'ws-1', channel: 'general', thread: 'm-abc123' };
const task = (id: string, over: Partial<Task>): Task => ({
  id,
  title: id,
  brief: id,
  from: 'mira',
  to: 'lena',
  depth: 1,
  state: 'done',
  attempts: 1,
  dedupeKey: id,
  createdAt: 1000,
  updatedAt: 1000,
  origin,
  ...over,
});

describe('live room id', () => {
  it('round-trips, never looks like a meeting id, and refuses junk', () => {
    const mid = liveRoomId(origin);
    expect(parseLiveRoomId(mid)).toEqual(origin);
    expect(MEETING_ID_PATTERN.test(mid)).toBe(false);
    for (const bad of ['live~a~b', 'live~a~B C~x', 'mt-abcd-123456', 'live~a~b~c/../d'])
      expect(parseLiveRoomId(bad)).toBeNull();
  });
});

describe('live room meeting', () => {
  it('has the thread agents as participants and watches each running worker session', () => {
    const tasks = [
      task('a', { to: 'lena', workerSessionId: 's-old', state: 'done', createdAt: 1000 }),
      task('b', { to: 'lena', workerSessionId: 's-run', state: 'running', createdAt: 2000 }),
      task('c', { to: 'lena', workerSessionId: 's-late', state: 'failed', createdAt: 3000 }),
      task('d', { from: 'lena', to: 'theo', workerSessionId: 's-theo', state: 'queued', createdAt: 4000 }),
      task('z', { to: 'arun', origin: { ...origin, thread: 'm-other' } }),
    ];
    const room = liveRoomMeeting(liveRoomId(origin), tasks)!;
    expect(room.meeting.participants).toEqual(['mira', 'lena', 'theo']);
    expect(room.meeting.state).toBe('running');
    expect(room.meeting.startedAt).toBe(1000);
    expect(room.workers.get('lena')).toBe('s-run');
    expect(room.workers.get('theo')).toBe('s-theo');
    expect(liveRoomMeeting(liveRoomId({ ...origin, thread: 'm-none' }), tasks)).toBeUndefined();
    const mid = liveRoomId(origin);
    const meeting = loadLiveRoom(mid, tasks)!;
    expect(liveWorker(meeting, 'lena')).toBe('s-run');
    expect(liveWorker(meeting, 'mira')).toBeUndefined();
    expect(liveWorker(room.meeting, 'lena')).toBeUndefined(); // a plain meeting has no workers
  });
});

describe('who may watch', () => {
  it('admins; never a disabled or locked account; members only where Pro admits them', () => {
    expect(canWatchLiveRoom({ username: 'a', role: 'admin' }, origin)).toBe(true);
    expect(canWatchLiveRoom({ username: 'a', role: 'admin', disabled: true }, origin)).toBe(false);
    expect(canWatchLiveRoom({ username: 'a', role: 'admin', mustChangePassword: true }, origin)).toBe(false);
    expect(canWatchLiveRoom(undefined, origin)).toBe(false);
    // Community Edition has no members (chat-access.ts), so a non-admin never watches.
    expect(canWatchLiveRoom({ username: 'm', role: 'user' }, origin)).toBe(false);
  });
});
