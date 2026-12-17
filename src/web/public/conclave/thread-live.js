/**
 * @fileoverview Live Room, phase 1: the live card under a thread's root post. A thread's work is every task
 * whose `origin` is that thread (set by the server when an agent delegates while answering it). The card
 * says who is working on what, who needs the user, how far the work is, and offers Stop all. Data: the
 * task list plus pending approvals, kept current by `agent:task` and `approval:*` events.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { ActionDot } from './action-dot.js';
import { api, errorText } from './api.js';
import { subscribe } from './events.js';
import { agentAvatar } from './avatar.js';
import { parseTestOutput } from './meeting-screen-logic.js';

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
export function threadSummaries(tasks, waiting = new Set(), byChannel = false) {
  const byThread = new Map();
  for (const t of tasks) {
    if (!t.origin?.workspace || !t.origin.channel || !t.origin.thread) continue;
    if (byChannel && !OPEN.has(t.state)) continue;
    const key = byChannel
      ? liveRoomId({ workspace: t.origin.workspace, channel: t.origin.channel })
      : threadKey(t.origin);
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

/**
 * Pure: what the finished card shows (Live Room phase 2): one row per task in order, the files touched
 * (once each) and the test results the workers reported as evidence, summed.
 */
export function threadRecap(summary) {
  const rows = [...summary.tasks]
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((t) => ({
      id: t.id,
      agent: t.to,
      state: t.state === 'done' ? 'done' : t.state === 'failed' ? 'failed' : 'cancelled',
      title: t.title,
      text:
        t.state === 'done'
          ? (t.result?.summary ?? '')
          : t.state === 'failed'
            ? (t.reason ?? t.result?.summary ?? '')
            : 'Stopped.',
    }));
  const files = [...new Set(summary.tasks.flatMap((t) => t.result?.files ?? []))];
  let tests = null;
  for (const t of summary.tasks)
    for (const e of t.result?.evidence ?? []) {
      const r = parseTestOutput(e);
      if (!r) continue;
      tests ??= { passed: 0, failed: 0, skipped: 0 };
      tests.passed += r.passed;
      tests.failed += r.failed;
      tests.skipped += r.skipped;
    }
  // The page to preview: an index.html first, else the first HTML file touched.
  const page = files.find((f) => /(^|\/)index\.html?$/i.test(f)) ?? files.find((f) => /\.html?$/i.test(f));
  const models = [...new Set(summary.tasks.map((t) => t.model).filter(Boolean))];
  const agents = [...new Set(summary.tasks.flatMap((t) => [t.from, t.to]).filter((id) => id && id !== 'human'))];
  return { rows, files, tests, page, models, agents };
}

/** How long after the last task ends a skill the curator writes still counts for the thread. */
const LEARN_GRACE_MS = 15 * 60_000;

/**
 * Pure: the skills the thread's agents learned while its work ran (`learned` is the /api/agents/learned
 * feed). A skill counts once per agent; the user's own edits are not learning.
 */
export function learnedInThread(learned, summary) {
  const agents = new Set(summary.tasks.flatMap((t) => [t.from, t.to]));
  const end = (summary.endedAt ?? Date.now()) + LEARN_GRACE_MS;
  const seen = new Set();
  for (const e of learned ?? [])
    if (agents.has(e.agentId) && e.writer !== 'human' && e.at >= summary.startedAt && e.at <= end)
      seen.add(`${e.agentId}:${e.name}`);
  return seen.size;
}

/** "anthropic/claude-sonnet-4" reads as "claude-sonnet-4". */
const modelName = (m) => m.split('/').pop();

/**
 * Opens the thread's HTML page inside Conclave's embedded sandboxed Live Canvas modal (so
 * `window.parent.postMessage({ type: 'conclave-canvas-action', ... })` reaches the host), falling back
 * to a detached tab if the host modal isn't mounted.
 */
async function openPreview(workspace, path) {
  const r = await api(`api/workspaces/${encodeURIComponent(workspace)}/html-view`, { method: 'POST', body: { path } });
  if (!r.ok) {
    return r.json?.error || 'Could not open the preview.';
  }
  // The app's base path (router.js BASE), read here so this module loads without a document.
  const url = new URL(document.baseURI).pathname + r.json.data.url.replace(/^\//, '');
  const ev = new CustomEvent('conclave:open-canvas', {
    cancelable: true,
    detail: { url, title: path, workspaceId: workspace },
  });
  const handled = !window.dispatchEvent(ev);
  if (!handled) {
    const tab = window.open(url, '_blank');
    if (tab) tab.opener = null;
  }
  return '';
}

/** The room id the server knows (src/web/live-room.ts `liveRoomId`). */
export const liveRoomId = (o) => `live~${o.workspace}~${o.channel}~${o.thread ?? '*'}`;

/**
 * Pure: the session each agent is watched in. A worker's running task has a session of its own, which
 * wins over its chat session (`chat`, from the agent's session route).
 */
export function roomSessions(tasks, chat) {
  const live = {};
  for (const [agent, s] of Object.entries(chat)) if (s?.sessionId) live[agent] = s;
  for (const t of [...tasks].sort((a, b) => a.createdAt - b.createdAt))
    if (t.state === 'running' && t.workerSessionId) live[t.to] = { sessionId: t.workerSessionId, working: true };
  return live;
}

/**
 * Pure: what an agent's Work cell shows. Its harness while Watched, else its newest screen (the one it is on
 * first), else nothing.
 */
export function cellView(agent, data, session, watching) {
  if (watching && session) return { kind: 'live', agent, session };
  if (!data || (session && data.sessionId !== session)) return null;
  const call = data.active?.screen ? data.active : data.calls?.findLast((c) => c.screen && c.screen.kind !== 'tasks');
  if (!call) return null;
  const test = call.screen.kind === 'terminal' && parseTestOutput(call.output);
  return { kind: test ? 'tests' : call.screen.kind, agent, session: data.sessionId, call };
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
  return { live: threadSummaries(tasks, waiting), channels: threadSummaries(tasks, waiting, true) };
}

function compactTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return 'Tokens';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(n);
}

function TokenGaugeIcon() {
  return html`<svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 2v4" />
    <path d="M4.93 4.93l2.83 2.83" />
    <path d="M2 12h4" />
    <path d="M19.07 4.93l-2.83 2.83" />
    <path d="M22 12h-4" />
    <path d="M12 12l3.5-3.5" />
    <circle cx="12" cy="12" r="2" />
    <path d="M5 19a9 9 0 0 1 14 0" />
  </svg>`;
}

function TokenBudgetModal({ usage, canEdit, draft, setDraft, saving, error, onSave, onClear, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.showModal?.();
  }, []);
  const pct = usage?.limit ? Math.min(100, Math.round((usage.tokens / usage.limit) * 100)) : 0;
  return html`<dialog
    class="modal-sheet"
    ref=${ref}
    aria-labelledby="token-modal-title"
    onClose=${onClose}
    onCancel=${onClose}
    onClick=${(e) => {
      if (e.target === ref.current) onClose();
    }}
  >
    <header class="modal-sheet-head">
      <h2 id="token-modal-title">Thread token budget</h2>
      <button type="button" class="icon-btn" onClick=${onClose} aria-label="Close token budget dialog" title="Close">
        ×
      </button>
    </header>
    <div class="modal-sheet-body">
      ${!usage
        ? html`<p class="meta">Loading token usage…</p>`
        : html`<div class="panel stack">
              <div class="pg-row-between">
                <strong>${usage.tokens.toLocaleString()} tokens used</strong>
                <span class=${'badge' + (usage.reached ? ' warn' : '')}>
                  ${usage.limit === null
                    ? 'Unlimited'
                    : usage.reached
                      ? `Limit reached (${usage.limit.toLocaleString()})`
                      : `Limit ${usage.limit.toLocaleString()} (${pct}%)`}
                </span>
              </div>
              ${usage.limit !== null &&
              html`<div
                class="token-meter"
                role="progressbar"
                aria-valuenow=${pct}
                aria-valuemin="0"
                aria-valuemax="100"
              >
                <div class=${'token-meter-fill' + (usage.reached ? ' is-warn' : '')} style=${`width:${pct}%`}></div>
              </div>`}
            </div>
            ${canEdit &&
            html`<form class="thread-token-form" onSubmit=${onSave}>
              <label for="thread-token-limit">Token limit</label>
              <div class="field">
                <input
                  id="thread-token-limit"
                  type="number"
                  min="1"
                  max=${Number.MAX_SAFE_INTEGER}
                  step="1"
                  placeholder="Unlimited"
                  value=${draft ?? usage.limit ?? ''}
                  onInput=${(event) => setDraft(event.currentTarget.value)}
                />
              </div>
              <button class="btn small primary" disabled=${saving || draft === null}>Save</button>
              ${usage.limit !== null &&
              html`<button type="button" class="btn small" disabled=${saving} onClick=${onClear}>Unlimited</button>`}
            </form>`}
            <p class="meta">Usage follows engine reports. Work can exceed the limit before the next report.</p>
            ${error && html`<p class="live-error" role="alert">${error}</p>`}`}
    </div>
  </dialog>`;
}

export function ThreadTokenBudget({ workspace, channel, thread, canEdit, mode = 'inline' }) {
  const path = `api/workspaces/${encodeURIComponent(workspace)}/channels/${encodeURIComponent(channel)}/threads/${encodeURIComponent(thread)}/token-budget`;
  const [usage, setUsage] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const revision = useRef(0);
  useEffect(() => {
    let closed = false;
    const read = async () => {
      const started = revision.current;
      const result = await api(path);
      if (!closed && result.ok && started === revision.current) setUsage(result.json.data);
    };
    read();
    const timer = setInterval(read, 8000);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [path]);
  const saveLimit = async (nextLimit) => {
    if (saving) return;
    ++revision.current;
    setSaving(true);
    setError('');
    const result = await api(path, { method: 'PUT', body: { limit: nextLimit } });
    ++revision.current;
    setSaving(false);
    if (!result.ok) return setError(errorText(result, 'Could not save the token limit.'));
    setUsage(result.json.data);
    setDraft(null);
  };
  const save = async (event) => {
    event.preventDefault();
    if (draft === null) return;
    await saveLimit(draft === '' ? null : Number(draft));
  };
  if (mode === 'corner') {
    const usedText = usage ? compactTokens(usage.tokens) : '0';
    const limitText = usage ? (usage.limit === null ? '∞' : compactTokens(usage.limit)) : '∞';
    const title = usage
      ? `Thread tokens: ${usage.tokens.toLocaleString()} / ${usage.limit === null ? 'Unlimited' : usage.limit.toLocaleString()} (click to manage budget)`
      : 'Thread token budget';
    return html`<button
        type="button"
        class=${'thread-token-corner' + (usage?.reached ? ' is-warn' : '')}
        aria-haspopup="dialog"
        aria-expanded=${open}
        aria-label=${title}
        title=${title}
        onClick=${() => setOpen(true)}
      >
        <${TokenGaugeIcon} />
        <span>${usedText === 'Tokens' ? '0' : usedText} / ${limitText === 'Tokens' ? '∞' : limitText}</span>
        ${usage?.reached && html`<span class="token-corner-dot" aria-hidden="true"></span>`}
      </button>
      ${open &&
      html`<${TokenBudgetModal}
        usage=${usage}
        canEdit=${canEdit}
        draft=${draft}
        setDraft=${setDraft}
        saving=${saving}
        error=${error}
        onSave=${save}
        onClear=${() => saveLimit(null)}
        onClose=${() => setOpen(false)}
      />`}`;
  }
  if (mode === 'header') {
    const label = usage && usage.tokens > 0 ? compactTokens(usage.tokens) : 'Tokens';
    const title = usage
      ? `Tokens: ${usage.tokens.toLocaleString()} / ${usage.limit === null ? 'Unlimited' : usage.limit.toLocaleString()}`
      : 'Thread token budget';
    return html`<button
        type="button"
        class=${'head-tool-btn' + (usage?.reached ? ' is-warn' : open ? ' is-active' : '')}
        aria-haspopup="dialog"
        aria-expanded=${open}
        title=${title}
        onClick=${() => setOpen(true)}
      >
        <span class="head-tool-icon"><${TokenGaugeIcon} /></span>
        <span class="head-tool-label">${label}</span>
        ${usage?.reached && html`<span class="head-tool-dot" aria-hidden="true"></span>`}
      </button>
      ${open &&
      html`<${TokenBudgetModal}
        usage=${usage}
        canEdit=${canEdit}
        draft=${draft}
        setDraft=${setDraft}
        saving=${saving}
        error=${error}
        onSave=${save}
        onClear=${() => saveLimit(null)}
        onClose=${() => setOpen(false)}
      />`}`;
  }
  if (!usage) return null;
  return html`<details class="thread-token-budget">
    <summary>
      Tokens · ${usage.tokens.toLocaleString()} / ${usage.limit === null ? 'Unlimited' : usage.limit.toLocaleString()}
      ${usage.reached && html`<strong> · Limit reached ${canEdit && html`<${ActionDot} />`}</strong>`}
    </summary>
    ${canEdit &&
    html`<form class="thread-token-form" onSubmit=${save}>
      <label for="thread-token-limit">Token limit</label>
      <div class="field">
        <input
          id="thread-token-limit"
          type="number"
          min="1"
          max=${Number.MAX_SAFE_INTEGER}
          step="1"
          placeholder="Unlimited"
          value=${draft ?? usage.limit ?? ''}
          onInput=${(event) => setDraft(event.currentTarget.value)}
        />
      </div>
      <button class="btn small" disabled=${saving || draft === null}>Save</button>
    </form>`}
    <p class="meta">Usage follows engine reports. Work can exceed the limit before the next report.</p>
    ${error && html`<p class="live-error" role="alert">${error}</p>`}
  </details>`;
}

/** Cancels every open task of the thread, after the user confirms. Returns how many could not be cancelled. */
export async function stopAll(summary) {
  const open = summary.tasks.filter((t) => OPEN.has(t.state));
  const results = await Promise.all(
    open.map((t) => api(`api/tasks/${encodeURIComponent(t.id)}/cancel`, { method: 'POST' }))
  );
  return results.filter((r) => !r.ok).length;
}

export function LiveCard({ summary, agents, onAgent, onWatch }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { live, needs, total, done, failed, open, startedAt } = summary;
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
      ${needs
        ? html`<${ActionDot} />`
        : html`<span class="live-badge" aria-hidden="true">${live ? '●' : failed ? '!' : '✓'}</span>`}
      <strong>${head}</strong>
      <span class="meta">
        ${live ? `· ${elapsed(Date.now() - startedAt)} ` : ''}· ${done}/${total} tasks
        done${failed ? ` · ${failed} failed` : ''}
      </span>
      <span class="live-space"></span>
      ${onWatch &&
      (live || needs) &&
      html`<button
        type="button"
        class="btn small primary live-watch"
        aria-label=${needs ? 'Watch live, needs your approval' : undefined}
        onClick=${onWatch}
      >
        Watch live
      </button>`}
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
    ${live
      ? html`<ul class="live-agents">
          ${summary.agents.map((a) => {
            const agent = agents.get(a.id) ?? { id: a.id, name: a.id };
            return html`<li key=${a.id} class=${'live-agent st-' + a.state}>
              <img class="av" src=${agentAvatar(agent)} alt="" width="20" height="20" />
              <button type="button" class="msg-who link live-name" onClick=${() => onAgent?.(a.id)}>
                ${agent.name}
              </button>
              <span class=${'live-state st-' + a.state}>${STATE_LABEL[a.state]}</span>
              ${a.doing && html`<span class="live-doing">${a.doing}</span>`}
            </li>`;
          })}
        </ul>`
      : html`<${Recap} summary=${summary} agents=${agents} onAgent=${onAgent} />`}
  </section>`;
}

/**
 * The finished card: stats only (tokens, time, model, skills learned, tests) and Preview. Each worker's full
 * report stays in the thread replies, so the card does not repeat it.
 */
function Recap({ summary, agents, onAgent }) {
  const recap = threadRecap(summary);
  const { tests, page, models } = recap;
  const origin = summary.tasks[0]?.origin;
  const workspace = origin?.workspace;
  const [tokens, setTokens] = useState(null);
  const [learned, setLearned] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!origin) return;
    let live = true;
    const at = [origin.workspace, origin.channel, origin.thread].map(encodeURIComponent);
    api(`api/workspaces/${at[0]}/channels/${at[1]}/threads/${at[2]}/token-budget`).then(
      (r) => live && r.ok && setTokens(r.json.data.tokens)
    );
    api('api/agents/learned?limit=200').then((r) => live && r.ok && setLearned(learnedInThread(r.json.data, summary)));
    return () => {
      live = false;
    };
  }, [summary.key, summary.endedAt]);
  const stat = (value, label, title) =>
    html`<span class="live-stat" title=${title}><strong>${value}</strong> ${label}</span>`;
  return html`<div class="live-stats">
      ${stat(
        tokens === null ? '…' : compactTokens(tokens) === 'Tokens' ? '0' : compactTokens(tokens),
        'tokens',
        tokens?.toLocaleString()
      )}
      ${stat(elapsed((summary.endedAt ?? Date.now()) - summary.startedAt), 'total')}
      ${models.length > 0 &&
      stat(
        models.length === 1 ? modelName(models[0]) : `${models.length} models`,
        models.length === 1 ? 'model' : '',
        models.join('\n')
      )}
      ${stat(learned ?? '…', learned === 1 ? 'skill learned' : 'skills learned')}
      ${tests &&
      html`<span class=${'live-stat live-tests' + (tests.failed ? ' bad' : '')}>
        <strong>${tests.passed}</strong> passed${tests.failed ? ` · ${tests.failed} failed` : ''}
      </span>`}
    </div>
    <div class="live-actions">
      <span class="live-team" aria-label="Agents in this work">
        ${recap.agents.slice(0, 6).map((id) => {
          const agent = agents.get(id) ?? { id, name: id };
          return html`<button
            type="button"
            key=${id}
            class="live-team-av"
            title=${agent.name}
            onClick=${() => onAgent?.(id)}
          >
            <img class="av" src=${agentAvatar(agent)} alt=${agent.name} width="22" height="22" />
          </button>`;
        })}
        ${recap.agents.length > 6 && html`<span class="meta">+${recap.agents.length - 6}</span>`}
      </span>
      ${page &&
      workspace &&
      html`<button
        type="button"
        class="btn small primary"
        title=${page}
        onClick=${async () => setError(await openPreview(workspace, page))}
      >
        Preview
      </button>`}
    </div>
    ${error && html`<p class="live-error" role="alert">${error}</p>`}`;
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
