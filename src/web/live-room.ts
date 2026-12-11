/**
 * @fileoverview Live Room (docs/LIVE_ROOM_PLAN.md, phase 3): a thread's work watched live, with no
 * meeting created. The meeting activity feed is keyed by a meeting, so a thread's room is a synthetic,
 * always-running meeting whose participants are the agents of the tasks that started from that thread.
 * Its id, `live~<workspace>~<channel>~<thread>`, can never match MEETING_ID_PATTERN.
 *
 * A worker does its task in a session of its own, not in its chat session, so the room watches the
 * session of each agent's running (else latest) task; `liveWorker` gives it to the activity feed. The
 * worker sessions travel on the room's meeting object, so nothing is kept between reads.
 */
import type { Meeting } from '../agents/meeting-store.js';
import type { Task, TaskOrigin } from '../agents/task-store.js';
import { canSeeChannel, isWorkspaceMember } from '../agents/chat-access.js';

const ID = /^live~([A-Za-z0-9_-]{1,80})~([a-z0-9][a-z0-9-]{0,80})~([A-Za-z0-9_-]{1,80})$/;

export const liveRoomId = (o: TaskOrigin): string => `live~${o.workspace}~${o.channel}~${o.thread}`;

export function parseLiveRoomId(mid: string): TaskOrigin | null {
  const m = ID.exec(mid);
  return m ? { workspace: m[1], channel: m[2], thread: m[3] } : null;
}

/** Pure: the room's meeting and each agent's worker session, or undefined when no task came from the thread. */
export function liveRoomMeeting(
  mid: string,
  tasks: Task[]
): { meeting: Meeting; workers: Map<string, string> } | undefined {
  const o = parseLiveRoomId(mid);
  if (!o) return undefined;
  const mine = tasks
    .filter(
      (t) => t.origin?.workspace === o.workspace && t.origin.channel === o.channel && t.origin.thread === o.thread
    )
    .sort((a, b) => a.createdAt - b.createdAt);
  if (!mine.length) return undefined;
  const participants = [...new Set(mine.flatMap((t) => [t.from, t.to]))];
  const workers = new Map<string, string>();
  for (const t of mine) {
    if (!t.workerSessionId) continue;
    const held = workers.get(t.to);
    const heldRunning = held && mine.some((x) => x.workerSessionId === held && x.state === 'running');
    if (!heldRunning || t.state === 'running') workers.set(t.to, t.workerSessionId);
  }
  const start = mine[0].createdAt;
  const meeting = {
    id: mid,
    workspace: o.workspace,
    channel: o.channel,
    topic: 'Live Room',
    mode: 'free',
    participants,
    limits: { maxChars: 2000, turnTimeoutSec: 300, maxMinutes: 600, maxRounds: 1 },
    state: 'running',
    round: 1,
    queue: [],
    waiting: [],
    turns: [],
    summary: '',
    decisions: [],
    notes: {},
    createdAt: start,
    startedAt: start,
  } as unknown as Meeting;
  return { meeting, workers };
}

/** The room for `mid` from the current task list; its worker sessions ride on it for `liveWorker`. */
export function loadLiveRoom(mid: string, tasks: Task[]): Meeting | undefined {
  const room = liveRoomMeeting(mid, tasks);
  return room && Object.assign(room.meeting, { liveWorkers: Object.fromEntries(room.workers) });
}

/** The session the room watches for `agent`: its task's worker session, for a Live Room meeting only. */
export const liveWorker = (meeting: Meeting, agent: string): string | undefined =>
  (meeting as Meeting & { liveWorkers?: Record<string, string> }).liveWorkers?.[agent];

/**
 * May a signed-in user watch this room? Admins may; a member (Pro) may when they can open the workspace
 * and see the thread's channel (never an agent DM, which is the admin's own conversation).
 */
export function canWatchLiveRoom(
  user: { username: string; role: string; disabled?: boolean; mustChangePassword?: boolean } | undefined,
  origin: TaskOrigin
): boolean {
  if (!user || user.disabled || user.mustChangePassword) return false;
  if (user.role === 'admin') return true;
  return (
    !origin.channel.startsWith('dm-') &&
    isWorkspaceMember(user, origin.workspace) &&
    canSeeChannel(user, origin.workspace, origin.channel)
  );
}
