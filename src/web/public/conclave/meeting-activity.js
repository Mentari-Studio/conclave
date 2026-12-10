import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api } from './api.js';
import { eventClientId, onEventConnection, subscribe } from './events.js';

const leaseRequests = new Map();

function leaseRequest(path, open, skip = () => false) {
  const prior = leaseRequests.get(path) ?? Promise.resolve();
  const request = prior
    .catch(() => {})
    .then(() => (skip() ? null : api(path, { method: 'POST', body: { clientId: eventClientId, open } })));
  leaseRequests.set(path, request);
  void request
    .catch(() => {})
    .finally(() => {
      if (leaseRequests.get(path) === request) leaseRequests.delete(path);
    });
  return request;
}

export function useMeetingActivity(mid, open) {
  const [feed, setFeed] = useState({ agents: {}, tasks: [] });
  useEffect(() => {
    if (!open) return;
    const path = `api/meetings/${encodeURIComponent(mid)}/activity`;
    let stop = false;
    let connected = false;
    let request = false;
    let version = 0;
    const renew = async () => {
      if (stop || request || !connected) return;
      request = true;
      const start = version;
      try {
        const r = await leaseRequest(path, true, () => stop || !connected);
        if (!stop && r?.ok && r.json?.data && start === version) setFeed(r.json.data);
      } catch {
        // The next connection or renewal recovers the snapshot.
      } finally {
        request = false;
      }
    };
    const off = subscribe('agent:meetingActivity', (payload) => {
      if (payload.mid !== mid) return;
      version++;
      setFeed((previous) => ({ agents: { ...previous.agents, ...payload.agents }, tasks: payload.tasks }));
    });
    const disconnect = onEventConnection((online) => {
      connected = online;
      if (online) void renew();
      else {
        version++;
        setFeed((previous) => ({
          ...previous,
          agents: Object.fromEntries(
            Object.entries(previous.agents).map(([id, data]) => [
              id,
              data && { ...data, active: undefined, long: false },
            ])
          ),
        }));
      }
    });
    const timer = setInterval(renew, 15_000);
    return () => {
      stop = true;
      clearInterval(timer);
      disconnect();
      off();
      void leaseRequest(path, false).catch(() => {});
    };
  }, [mid, open]);
  return feed;
}

function duration(ms) {
  if (!Number.isFinite(ms)) return '';
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const s = Math.floor(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** 1234 -> 1.2K, 1234567 -> 1.2M. */
export function compactCount(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1000) return String(Math.round(n));
  const [value, unit] = n < 1e6 ? [n / 1e3, 'K'] : [n / 1e6, 'M'];
  return `${value < 10 ? Math.round(value * 10) / 10 : Math.round(value)}${unit}`;
}

/** claude-opus-5-5 -> Opus 5.5; anything else is shown as sent. */
export function modelLabel(model) {
  const id = String(model ?? '').replace(/^models\//, '');
  const claude = /^claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2}))?(?:-|$)/i.exec(id);
  if (!claude) return id;
  const [, family, major, minor] = claude;
  return `${family[0].toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`;
}

const capitalize = (text) => (text ? text[0].toUpperCase() + text.slice(1) : '');

const TOOL_KINDS = [
  [/(^|_)say$|^speak/, 'Speaking', 'talk'],
  [/^(bash|shell|exec_command|run_command|terminal)$/, 'Terminal', 'term'],
  [/^(read|view|cat|read_file|notebookread)$/, 'Reading', 'tool'],
  [/^(edit|write|multiedit|apply_patch|str_replace\w*|notebookedit|write_file)$/, 'Editing', 'tool'],
  [/^(grep|glob|search|find|ls|list\w*)$/, 'Searching', 'tool'],
  [/web_?(fetch|search)|browser|navigate/, 'Browsing', 'tool'],
  [/todo|plan/, 'Planning', 'tool'],
  [/^(task|agent)$|delegate|assign/, 'Delegating', 'tool'],
];

/** A tool call in words: mcp__conclave__meeting_say -> Speaking, Bash -> Terminal. */
export function toolLabel(call) {
  const short = String(call?.name ?? '')
    .split('__')
    .at(-1)
    .toLowerCase();
  const [, label, icon] = TOOL_KINDS.find(([pattern]) => pattern.test(short)) ?? [
    null,
    capitalize(short.replace(/[_-]+/g, ' ').trim()),
    'tool',
  ];
  return { label: (icon === 'term' && call?.step) || label, icon };
}

const ICONS = {
  talk: 'M21 12a8 8 0 0 1-11.6 7.2L4 20l1-4.6A8 8 0 1 1 21 12z',
  term: 'm4 17 6-6-6-6M12 19h8',
  tool: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
};

function useNow(since, visible) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === undefined || !visible) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [since, visible]);
  return now;
}

function warnings(activity, waiting, delegated, stalled, long = true) {
  return [
    long && activity?.long && 'Over 1 min',
    activity?.quiet && 'Quiet 3 min',
    activity?.failed && 'Failed',
    activity?.repeated && 'Repeated',
    activity?.loop && 'Loop',
    waiting && `Waiting on ${waiting}`,
    delegated && `Task with ${delegated}`,
    stalled && 'Stalled',
  ].filter(Boolean);
}

/**
 * The badges over a meeting tile, kept out of the face: Plan / harness + model / tokens at the
 * top left, where it runs and how long the current step has taken at the top right, and what
 * the agent is doing centred along the top edge.
 */
export function TileActivity({ activity, harness, host, live, visible, talking, waiting, delegated, stalled }) {
  const active = live ? activity?.active : undefined;
  const now = useNow(active?.at, visible);
  const doing = active ? toolLabel(active) : talking ? { label: 'Speaking', icon: 'talk' } : null;
  const detail = active && doing.icon !== 'talk' ? active.detail : '';
  const elapsed = active ? now - active.at : NaN;
  const plan = activity?.planRemaining != null ? Math.round(activity.planRemaining) : null;
  const flags = live ? warnings(activity, waiting, delegated, stalled, false) : [];
  const model = activity?.model && modelLabel(activity.model);
  return html`<span class="tile-hud">
    <span class="hud-tl">
      ${plan != null &&
      html`<span class="hud-chip hud-plan" title="Plan left"
        >Plan
        <span class=${plan < 20 ? 'hud-bar low' : 'hud-bar'}><i style=${{ width: plan + '%' }}></i></span>${plan}%</span
      >`}
      ${(harness || model) &&
      html`<span class="hud-row">
        ${harness && html`<span class="hud-chip hud-harness">${capitalize(harness)}</span>`}
        ${model && html`<span class="hud-chip hud-model" title=${activity.model}>${model}</span>`}
      </span>`}
      ${activity?.tokens != null &&
      html`<span class="hud-chip hud-tokens">${compactCount(activity.tokens)} tokens</span>`}
    </span>
    <span class="hud-tr">
      ${host && html`<span class="hud-chip">${host}</span>`}
      ${active &&
      html`<span
        class=${'hud-chip hud-time ' + (elapsed < 10_000 ? 'ok' : elapsed < 60_000 ? 'slow' : 'late')}
        title="Time on this step"
        ><i></i>${duration(elapsed)}</span
      >`}
      ${live &&
      activity?.test !== undefined &&
      html`<span class=${'hud-chip ' + (activity.test ? 'hud-pass' : 'hud-warn')}
        >${activity.test ? 'Tests passed' : 'Tests failed'}</span
      >`}
      ${flags.map((flag) => html`<span class="hud-chip hud-warn" key=${flag}>${flag}</span>`)}
    </span>
    ${doing &&
    html`<span class="hud-doing"
      ><span class="hud-chip hud-act" title=${detail || doing.label}
        ><svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <path d=${ICONS[doing.icon]} /></svg
        ><b>${doing.label}</b>${detail && html`<span class="hud-detail">${detail}</span>`}</span
      ></span
    >`}
  </span>`;
}

export function ActivityTicker({ activity, visible, waiting, delegated, stalled }) {
  const active = activity?.active;
  const now = useNow(active?.at, visible);
  if (!activity && !waiting && !delegated && !stalled) return null;
  const last = active ?? activity?.calls?.at(-1);
  const time = active
    ? duration(now - active.at)
    : last?.end === undefined || !last.running
      ? ''
      : duration(last.end - last.at);
  const label = last && [toolLabel(last).label, last.detail].filter(Boolean).join(' · ');
  const badges = warnings(activity, waiting, delegated, stalled);
  const usage = [
    activity?.model && modelLabel(activity.model),
    activity?.tokens != null && `${compactCount(activity.tokens)} tokens`,
    activity?.planRemaining != null && `Plan ${Math.round(activity.planRemaining)}% left`,
  ].filter(Boolean);
  if (!label && !badges.length && !usage.length && activity?.context == null && activity?.test === undefined)
    return null;
  return html`<span class="tile-activity">
    ${label &&
    html`<span class="activity-line"
      ><span>${label}</span>${time && html`<span class="activity-duration">${time}</span>`}</span
    >`}
    ${(usage.length > 0 || activity?.context != null || activity?.test !== undefined) &&
    html`<span class="activity-metrics">
      ${usage.length > 0 && html`<span class="activity-usage">${usage.join(' · ')}</span>`}
      ${activity?.context != null &&
      html`<span class="activity-context">
        Ctx ${Math.round(activity.context)}%
        <meter aria-label="Context used" min="0" max="100" value=${activity.context}></meter>
      </span>`}
      ${activity?.test !== undefined &&
      html`<span class=${activity.test ? 'activity-pass' : 'activity-fail'}>
        <i aria-hidden="true"></i>${activity.test ? 'Tests passed' : 'Tests failed'}
      </span>`}
    </span>`}
    ${badges.length > 0 && html`<span class="activity-badges">${badges.join(' · ')}</span>`}
  </span>`;
}

export function ActivityDetails({ activity, name, visible, waiting, delegated, stalled }) {
  const counts = Object.entries(activity?.counts ?? {});
  return html`<section class="meet-summary meeting-activity-details" aria-label=${'Activity for ' + name}>
    <h3>${name}</h3>
    <${ActivityTicker}
      activity=${activity}
      visible=${visible}
      waiting=${waiting}
      delegated=${delegated}
      stalled=${stalled}
    />
    ${activity?.prompt &&
    html`<h4>Last prompt</h4>
      <p class="pre">${activity.prompt}</p>`}
    ${activity?.thought &&
    html`<h4>Latest thought</h4>
      <p class="pre">${activity.thought}</p>`}
    ${counts.length > 0 &&
    html`<h4>Tool counts</h4>
      <p>${counts.map(([tool, count]) => `${toolLabel({ name: tool }).label} ×${count}`).join(' · ')}</p>`}
    ${activity?.calls?.length > 0 &&
    html`<h4>Recent calls</h4>
      <ol class="activity-calls">
        ${[...activity.calls].reverse().map(
          (c) =>
            html`<li key=${c.call}>
              <strong title=${c.name}>${toolLabel(c).label}</strong>
              ${c.end !== undefined &&
              html`<span class="meta">
                ${c.running ? duration(c.end - c.at) : ''}${c.ok === false ? ' · Failed' : ''}</span
              >`}
              ${c.detail && html`<div class="pre">${c.detail}</div>`}
            </li>`
        )}
      </ol>`}
    ${!activity && !waiting && !delegated && !stalled && html`<p class="meta">No recorded activity.</p>`}
  </section>`;
}

export function DelegationTree({ tasks, name }) {
  const children = new Map();
  const targets = new Set();
  for (const task of tasks) {
    if (!children.has(task.from)) children.set(task.from, new Map());
    const links = children.get(task.from);
    if (!links.has(task.to)) links.set(task.to, task.state);
    targets.add(task.to);
  }
  const expanded = new Set();
  const nodes = (links) =>
    html`<ul>
      ${[...links].map(([id, state]) => {
        const branch = !expanded.has(id) && children.get(id);
        expanded.add(id);
        return html`<li key=${id}>
          ${name(id)} ${state && html`<span class="meta">· ${state}</span>`} ${branch && nodes(branch)}
        </li>`;
      })}
    </ul>`;
  const roots = [...children.keys()].sort((a, b) => Number(targets.has(a)) - Number(targets.has(b)));
  return html`<section class="meet-summary activity-tree" aria-label="Delegation tree">
    <h3>Delegation tree</h3>
    ${roots.length
      ? roots.map((root) => !expanded.has(root) && nodes([[root, null]]))
      : html`<p class="meta">No delegations in this room.</p>`}
  </section>`;
}
