/**
 * @fileoverview Live Room, phase 1: the live card under a thread's root post. A thread's work is every task
 * whose `origin` is that thread (set by the server when an agent delegates while answering it). The card
 * says who is working on what, who needs the user, how far the work is, and offers Stop all. Data: the
 * task list plus pending approvals, kept current by `agent:task` and `approval:*` events.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api } from './api.js';
import { subscribe } from './events.js';
import { agentAvatar } from './wizard.js';

const OPEN = new Set(['queued', 'running']);
const STATE_RANK = { needs: 0, failed: 1, working: 2, queued: 3, cancelled: 4, done: 5 };
const STATE_LABEL = {
  needs: 'Needs you',
  failed: 'Failed',
  working: 'Working',
  queued: 'Queued',
  cancelled: 'Cancelled',
  done: 'Done',
};

/** The key of a thread: workspace, channel and root message id. */
export const threadKey = (o) => `${o.workspace}:${o.channel}:${o.thread}`;

/**
 * Pure: the live summary of every thread with tasks. `waiting` holds the session ids with a prompt
 * waiting on a human. Each agent shows its most urgent state; a task's sender with no task of its own
 * shows as waiting on the team while work is open.
 */
export function threadSummaries(tasks, waiting = new Set()) {
  const byThread = new Map();
  for (const t of tasks) {
    if (!t.origin?.workspace || !t.origin.channel || !t.origin.thread) continue;
    const key = threadKey(t.origin);
    if (!byThread.has(key)) byThread.set(key, []);
    byThread.get(key).push(t);
  }
  const out = new Map();
  for (const [key, list] of byThread) {
    const agents = new Map();
    const put = (id, state, doing) => {
      const cur = agents.get(id);
      if (!cur || STATE_RANK[state] < STATE_RANK[cur.state]) agents.set(id, { id, state, doing });
    };
    for (const t of list) {
      const state =
        t.state === 'running'
          ? t.workerSessionId && waiting.has(t.workerSessionId)
            ? 'needs'
            : 'working'
          : t.state === 'queued'
            ? 'queued'
            : t.state === 'failed'
              ? 'failed'
              : t.state === 'cancelled'
                ? 'cancelled'
                : 'done';
      put(t.to, state, t.title);
    }
    const open = list.filter((t) => OPEN.has(t.state)).length;
    for (const t of list) {
      if (t.from === 'human' || agents.has(t.from)) continue;
      agents.set(t.from, { id: t.from, state: open ? 'working' : 'done', doing: open ? 'Waiting on the team' : '' });
    }
    const ended = list.map((t) => t.endedAt ?? t.updatedAt ?? 0);
    out.set(key, {
      key,
      tasks: list,
      total: list.length,
      done: list.filter((t) => t.state === 'done').length,
      failed: list.filter((t) => t.state === 'failed').length,
      open,
      live: open > 0,
      needs: [...agents.values()].some((a) => a.state === 'needs'),
      startedAt: Math.min(...list.map((t) => t.createdAt)),
      endedAt: open ? undefined : Math.max(...ended),
      agents: [...agents.values()].sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state]),
    });
  }
  return out;
}

/** Minutes as "12 min" / "1 h 5 min". */
export function elapsed(ms) {
  const min = Math.max(0, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

/** Tasks and waiting sessions, kept current by events; returns the summaries by thread key. */
export function useThreadLive() {
  const [tasks, setTasks] = useState([]);
  const [waiting, setWaiting] = useState(() => new Set());
  const [, tick] = useState(0);
  useEffect(() => {
    let live = true;
    const load = () => api('api/tasks').then((r) => live && r.ok && setTasks(r.json.data));
    const loadWaiting = () =>
      api('api/approvals').then(
        (r) =>
          live &&
          r.ok &&
          setWaiting(new Set((r.json.data.approvals ?? []).filter((a) => a.kind !== 'idle').map((a) => a.sessionId)))
      );
    load();
    loadWaiting();
    const offs = [
      subscribe('agent:task', ({ task }) => {
        if (!task?.id) return load();
        setTasks((list) => [task, ...list.filter((t) => t.id !== task.id)]);
      }),
      subscribe('approval:pending', loadWaiting),
      subscribe('approval:resolved', loadWaiting),
    ];
    const clock = setInterval(() => tick((n) => n + 1), 30_000);
    return () => {
      live = false;
      clearInterval(clock);
      offs.forEach((off) => off());
    };
  }, []);
  return threadSummaries(tasks, waiting);
}

/** Cancels every open task of the thread, after the user confirms. Returns how many could not be cancelled. */
export async function stopAll(summary) {
  const open = summary.tasks.filter((t) => OPEN.has(t.state));
  const results = await Promise.all(
    open.map((t) => api(`api/tasks/${encodeURIComponent(t.id)}/cancel`, { method: 'POST' }))
  );
  return results.filter((r) => !r.ok).length;
}

export function LiveCard({ summary, agents, onAgent }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { live, needs, total, done, failed, open, startedAt, endedAt } = summary;
  const status = needs ? 'needs' : live ? 'live' : failed ? 'failed' : 'done';
  const head = { needs: 'Needs you', live: 'Live', failed: 'Finished with failures', done: 'Finished' }[status];
  const stop = async () => {
    setBusy(true);
    setError('');
    const failedStops = await stopAll(summary);
    setBusy(false);
    setAsking(false);
    if (failedStops) setError(`${failedStops} task${failedStops === 1 ? '' : 's'} could not be stopped.`);
  };
  return html`<section class=${'live-card st-' + status} aria-label="Work in this thread">
    <header class="live-head">
      <span class="live-badge" aria-hidden="true">${live ? '●' : failed ? '!' : '✓'}</span>
      <strong>${head}</strong>
      <span class="meta">
        · ${elapsed((endedAt ?? Date.now()) - startedAt)} · ${done}/${total} tasks
        done${failed ? ` · ${failed} failed` : ''}
      </span>
      <span class="live-space"></span>
      ${open > 0 &&
      !asking &&
      html`<button type="button" class="btn small live-stop" onClick=${() => setAsking(true)}>Stop all</button>`}
    </header>
    ${asking &&
    html`<div class="live-confirm" role="alertdialog" aria-label="Stop all work in this thread?">
      <span>Stop ${open} open task${open === 1 ? '' : 's'} in this thread? Agents stop where they are.</span>
      <button type="button" class="btn small" onClick=${() => setAsking(false)} disabled=${busy}>Keep working</button>
      <button type="button" class="btn small danger" onClick=${stop} disabled=${busy}>
        ${busy ? 'Stopping…' : 'Stop all'}
      </button>
    </div>`}
    ${error && html`<p class="live-error" role="alert">${error}</p>`}
    <ul class="live-agents">
      ${summary.agents.map((a) => {
        const agent = agents.get(a.id) ?? { id: a.id, name: a.id };
        return html`<li key=${a.id} class=${'live-agent st-' + a.state}>
          <img class="av" src=${agentAvatar(agent)} alt="" width="20" height="20" />
          <button type="button" class="msg-who link live-name" onClick=${() => onAgent?.(a.id)}>${agent.name}</button>
          <span class=${'live-state st-' + a.state}>${STATE_LABEL[a.state]}</span>
          ${a.doing && html`<span class="live-doing">${a.doing}</span>`}
        </li>`;
      })}
    </ul>
  </section>`;
}

/**
 * Pure: the notice a task change deserves, or null. `tasks` is the list after the change. A failed task
 * says so; the last open task of a thread ending says the thread's work finished.
 */
export function taskNotice(task, tasks, name = (id) => id) {
  if (!task?.origin) return null;
  if (task.state === 'failed') return { kind: 'failed', title: `${name(task.to)} failed`, body: task.title };
  if (!['done', 'failed', 'cancelled'].includes(task.state)) return null;
  const key = threadKey(task.origin);
  const mine = tasks.filter((t) => t.origin && threadKey(t.origin) === key);
  if (mine.some((t) => OPEN.has(t.state))) return null;
  const failed = mine.filter((t) => t.state === 'failed').length;
  if (mine.every((t) => t.state === 'cancelled'))
    return {
      kind: 'done',
      title: 'Work stopped',
      body: `${mine.length} task${mine.length === 1 ? '' : 's'} cancelled`,
    };
  return {
    kind: 'done',
    title: failed ? 'Work finished with failures' : 'Work finished',
    body: `${mine.filter((t) => t.state === 'done').length}/${mine.length} tasks done${failed ? ` · ${failed} failed` : ''}`,
  };
}

/** Pure: the notice for a prompt waiting on the user in a thread's worker session, or null. */
export function approvalNotice(item, tasks, name = (id) => id) {
  if (!item || item.kind === 'idle') return null;
  const task = tasks.find((t) => t.origin && t.workerSessionId === item.sessionId && OPEN.has(t.state));
  return task ? { kind: 'needs', title: `${name(task.to)} needs you`, body: task.title, task } : null;
}
