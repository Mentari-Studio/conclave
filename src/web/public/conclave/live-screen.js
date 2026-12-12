/**
 * @fileoverview Live Room screens: the thread view's own copy of the meeting room's screen
 * (meeting-screen.js), so the Live Room can grow without touching the meeting page. Owner decision
 * 2026-12-11: the meeting view stays as it is; the thread's live view is a new version beside it.
 */
import { html, useEffect, useLayoutEffect, useMemo, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { agentAvatar } from './workspaces.js';
import { api } from './api.js';
import { parseTestOutput, parseUnifiedDiff, screenCandidate, screenDelay, screenKey } from './meeting-screen-logic.js';

export const SCREEN_LABELS = {
  live: 'Harness',
  terminal: 'Terminal',
  editor: 'Editor',
  tests: 'Test run',
  tasks: 'Tasks',
};

export function useSharedScreen(meeting, feed, live, visible) {
  const [pin, setPin] = useState(null);
  const [automatic, setAutomatic] = useState({ view: null, since: 0 });
  const participants = meeting?.participants;
  const open = !!meeting && meeting.state !== 'ended';
  const shared = meeting?.shared;
  const session = shared && live[shared]?.sessionId;
  const valid = (view) =>
    !view?.agent ||
    (participants?.includes(view.agent) &&
      (!live[view.agent]?.sessionId || live[view.agent].sessionId === view.session));
  const pinned =
    open &&
    pin &&
    (!pin.agent || participants.includes(pin.agent)) &&
    (pin.kind !== 'live' || live[pin.agent]?.sessionId === pin.session);
  const manual = pinned
    ? pin
    : session && participants.includes(shared)
      ? { kind: 'live', agent: shared, session }
      : null;
  const next = useMemo(
    () =>
      open && visible
        ? screenCandidate(
            participants,
            feed.agents,
            live,
            feed.tasks.some((t) => t.state === 'queued' || t.state === 'running'),
            Date.now()
          )
        : null,
    [open, visible, participants, feed.agents, feed.tasks, live]
  );
  const key = screenKey(next);
  const autoKey = screenKey(automatic.view);
  const manualKey = screenKey(manual);
  useEffect(() => {
    if (pin && !pinned) setPin(null);
  }, [pin, pinned]);
  useEffect(() => {
    if (!visible) return;
    // The next automatic cut also observes the dwell of the manually displayed view.
    if (manualKey) {
      if (manualKey !== autoKey) setAutomatic({ view: manual, since: performance.now() });
      return;
    }
    if (autoKey === key) return;
    const switchView = () => {
      if (!document.hidden) setAutomatic({ view: next, since: performance.now() });
    };
    const wait = screenDelay(
      automatic.view?.kind === 'live' ? null : automatic.view,
      next,
      automatic.since,
      performance.now()
    );
    if (!wait) switchView();
    else {
      const timer = setTimeout(switchView, wait);
      return () => clearTimeout(timer);
    }
  }, [visible, manualKey, autoKey, key, automatic.since]);
  const fallback = automatic.view?.kind === 'live' ? next : automatic.view;
  let view = manual ?? (open && valid(fallback) ? (key === autoKey ? next : fallback) : null);
  if (view?.call) {
    const data = feed.agents[view.agent];
    if (data && data.sessionId === view.session) {
      const call =
        view.kind === 'tasks'
          ? data.calls?.findLast((entry) => entry.screen?.kind === 'tasks')
          : data.calls?.find((entry) => entry.call === view.call.call);
      if (call) view = { ...view, call };
    }
  }
  if (view?.kind === 'tasks' && !view.agent) {
    let plan;
    for (const agent of participants) {
      const data = feed.agents[agent];
      if (!data || !valid({ agent, session: data.sessionId })) continue;
      const call = data.calls?.findLast((entry) => entry.screen?.kind === 'tasks');
      if (call && (!plan || call.at > plan.at)) plan = call;
    }
    view = { ...view, call: plan };
  }
  return { view, pinned: !!pinned, setPin };
}

function Editor({ preview }) {
  const { file, patch, text } = preview;
  const files = parseUnifiedDiff(patch, file);
  if (!files.length && (text || patch)) {
    files.push({
      path: file,
      rows: (text || patch)
        .split('\n')
        .slice(0, 160)
        .map((line, i) => ({ after: text ? i + 1 : undefined, text: line })),
    });
  }
  return files.length
    ? files.map(
        ({ path, rows }, i) =>
          html`<section key=${i}>
            ${path && html`<h3>${path}</h3>`}
            <pre>
${rows.map(
                (row, index) =>
                  html`<span class="screen-line" data-change=${row.kind} key=${index}
                    ><span class="meta">${row.before}</span><span class="meta">${row.after}</span
                    ><code>${row.text}</code></span
                  >`
              )}</pre
            >
          </section>`
      )
    : html`<p class="meta">${file || 'Edit'} · No preview available.</p>`;
}

function TestRun({ call }) {
  const result = parseTestOutput(call.output);
  if (!result) return html`<${TerminalPreview} call=${call} />`;
  const { passed, failed, skipped, unit, names } = result;
  const total = passed + failed + skipped;
  return html`<p><strong>${unit} · ${total}</strong></p>
    <div class="screen-test-bar" aria-hidden="true">
      ${passed > 0 && html`<span class="test-passed" style=${{ flexGrow: passed }}></span>`}
      ${failed > 0 && html`<span class="test-failed" style=${{ flexGrow: failed }}></span>`}
      ${skipped > 0 && html`<span class="test-skipped" style=${{ flexGrow: skipped }}></span>`}
    </div>
    <p>${passed} passed · ${failed} failed · ${skipped} skipped</p>
    ${names.length > 0 &&
    html`<h3>Failures</h3>
      <ul>
        ${names.map((name) => html`<li key=${name}>${name}</li>`)}
      </ul>`} `;
}

function TerminalPreview({ call, agent }) {
  const output = call.output?.trimEnd();
  const prompt = html`<span class="term-prompt"
    ><span class="term-user">${agent || 'agent'}</span>:<span class="term-dir">~</span>${'$ '}</span
  >`;
  return html`<pre class="screen-term"><code>${prompt}<span class="term-cmd">${call.detail}</span>${output &&
    '\n' + output}${call.end !== undefined && [
      '\n',
      prompt,
    ]}<span class="term-caret" aria-hidden="true"></span></code></pre>
    ${!output && html`<p class="meta">${call.end === undefined ? 'Waiting for output…' : 'No output recorded.'}</p>`} `;
}

const taskStatus = {
  pending: 'Pending',
  in_progress: 'In progress',
  completed: 'Done',
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

let xtermLoad;
// The main app's vendored xterm, loaded on first use: it only draws captures, it never gets a PTY.
function loadXterm() {
  xtermLoad ??= new Promise((resolve, reject) => {
    if (window.Terminal) return resolve(window.Terminal);
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'vendor/xterm.css';
    const script = document.createElement('script');
    script.src = 'vendor/xterm.min.js';
    script.onload = () => resolve(window.Terminal);
    script.onerror = () => {
      xtermLoad = null;
      reject(new Error('xterm failed to load'));
    };
    document.head.append(css, script);
  });
  return xtermLoad;
}

const HARNESS_POLL_MS = 1500;

/**
 * The agent's harness as a copy: the visible tmux frame is fetched and drawn in our own xterm.
 * Nothing is ever sent back (no input, no resize), so the agent's terminal is never touched.
 */
function HarnessView({ session, title }) {
  const box = useRef(null);
  const frame = useRef(null);
  const [state, setState] = useState('loading');
  useEffect(() => {
    let stop = false;
    let term;
    let timer;
    let last = '';
    const fit = () => {
      const el = term?.element;
      const viewport = box.current;
      if (!el?.offsetWidth || !el.offsetHeight || !viewport || !frame.current) return;
      const { offsetWidth: width, offsetHeight: height } = el;
      const padding = getComputedStyle(viewport);
      const availableWidth = viewport.clientWidth - parseFloat(padding.paddingLeft) - parseFloat(padding.paddingRight);
      const availableHeight =
        viewport.clientHeight - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom);
      const scale = Math.max(0.85, Math.min(availableWidth / width, availableHeight / height, 1.4));
      frame.current.style.width = `${Math.ceil(width * scale)}px`;
      frame.current.style.height = `${Math.ceil(height * scale)}px`;
      el.style.transform = `scale(${scale})`;
    };
    const tick = async () => {
      const r = await api(`api/sessions/${encodeURIComponent(session)}/terminal`);
      if (stop) return;
      const data = r.ok && r.json?.data;
      if (!data) setState('gone');
      else {
        try {
          const Terminal = await loadXterm();
          if (stop) return;
          const cols = data.captureCols || 120;
          const rows = data.captureRows || 40;
          if (!term) {
            term = new Terminal({
              cols,
              rows,
              disableStdin: true,
              cursorBlink: false,
              scrollback: 0,
              fontFamily: "'JetBrains Mono', ui-monospace, monospace",
              fontSize: 13,
              theme: { background: '#0b1014' },
            });
            term.open(frame.current);
            term.textarea?.setAttribute('tabindex', '-1');
          } else if (term.cols !== cols || term.rows !== rows) {
            term.resize(cols, rows);
          }
          if (data.terminalBuffer !== last) {
            last = data.terminalBuffer;
            // An in-stream reset, so the old frame stays up until the new one is parsed.
            term.write('\x1bc' + last, fit);
          }
          setState('live');
        } catch {
          setState('gone');
        }
      }
      timer = setTimeout(tick, HARNESS_POLL_MS);
    };
    tick();
    const observer = new ResizeObserver(fit);
    observer.observe(box.current);
    return () => {
      stop = true;
      clearTimeout(timer);
      observer.disconnect();
      term?.dispose();
    };
  }, [session]);
  return html`<div class="term-view">
    <div class="harness-box" ref=${box} role="region" tabindex="0" aria-label=${`Harness of ${title}, view only`}>
      <div class="harness-frame" ref=${frame}></div>
    </div>
    ${state === 'gone' && html`<p class="harness-note meta">The harness is not running.</p>`}
    <span class="term-readonly">View only</span>
  </div>`;
}

const planIcon = { completed: '✓', in_progress: '●', pending: '' };

function Tasks({ items, tasks, name }) {
  const done = items?.filter((item) => item.status === 'completed').length ?? 0;
  return html`<div class="screen-tasks">
    ${items?.length > 0 &&
    html`<section class="task-block">
      <header class="task-head">
        <h3>Plan</h3>
        <span class="meta">${done} of ${items.length} done</span>
        <progress max=${items.length} value=${done}></progress>
      </header>
      <ol class="task-list">
        ${items.map((item, i) => {
          const status = Object.hasOwn(taskStatus, item.status) ? item.status : 'pending';
          return html`<li key=${i} class=${'task-row st-' + status}>
            <span class="task-check" aria-hidden="true">${planIcon[status] ?? ''}</span>
            <span class="task-title">${item.title}</span>
            <span class=${'task-badge st-' + status}>${taskStatus[status]}</span>
          </li>`;
        })}
      </ol>
    </section>`}
    ${tasks.length > 0 &&
    html`<section class="task-block">
      <header class="task-head"><h3>Delegated tasks</h3></header>
      <ul class="task-list">
        ${tasks.map(
          (task) =>
            html`<li key=${task.id} class=${'task-row st-' + task.state}>
              <span class="task-title">${task.title ?? 'Task'}</span>
              <span class="task-route">
                ${name(task.from)}
                <span aria-hidden="true">→</span>
                ${name(task.to)}
              </span>
              <span class=${'task-badge st-' + task.state}>${taskStatus[task.state]}</span>
            </li>`
        )}
      </ul>
    </section>`}
    ${!items?.length && !tasks.length && html`<p class="meta">No tasks in this meeting yet.</p>`}
  </div>`;
}

// One tab per kind the presenter can show: its harness (view only) and its last command, test run and edit.
export function screenTabs(agent, data, session) {
  if (!agent) return [];
  const tabs = session ? [{ kind: 'live', agent, session }] : [];
  if (!data || (session && data.sessionId !== session)) return tabs;
  const view = (kind, call) => call && tabs.push({ kind, agent, session: data.sessionId, call });
  const calls = data.calls ?? [];
  view(
    'terminal',
    calls.findLast((c) => c.screen?.kind === 'terminal' && !parseTestOutput(c.output))
  );
  view(
    'editor',
    calls.findLast((c) => c.screen?.kind === 'editor')
  );
  view(
    'tests',
    calls.findLast((c) => c.screen?.kind === 'terminal' && parseTestOutput(c.output))
  );
  return tabs;
}

/** One screen's content (the harness copy, a terminal, an edit, a test run or the tasks), for any stage. */
export function ScreenBody({ view, name, tasks, motion }) {
  const scroll = useRef(null);
  const { kind, call, agent, session } = view;
  const title = agent ? name(agent) : '';
  const key = screenKey(view);
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [key]);
  return html`<div class="screen-body">
    ${kind === 'live'
      ? html`<${HarnessView} key=${key} session=${session} title=${title} />`
      : html`<div class="screen-scroll" tabindex="0" role="region" aria-label=${SCREEN_LABELS[kind]} ref=${scroll}>
          <div class=${motion ? 'screen-slide' : ''} key=${key}>
            ${kind === 'terminal'
              ? html`<${TerminalPreview} call=${call} agent=${title.toLowerCase()} />`
              : kind === 'editor'
                ? html`<${Editor} preview=${call.screen} />`
                : kind === 'tests'
                  ? html`<${TestRun} call=${call} />`
                  : html`<${Tasks} items=${call?.screen.items} tasks=${tasks} name=${name} />`}
          </div>
        </div>`}
  </div>`;
}

export function SharedScreen({ view, presenter, name, tasks, pinned, setPin, motion, stopShare, ended, data, live }) {
  const pinButton = useRef(null);
  const { kind, agent } = view;
  const title = agent ? name(agent) : '';
  const tabs = ended ? [] : screenTabs(agent, data, live?.[agent]?.sessionId);
  return html`<section class="stage" aria-label="Shared screen">
    <div class="stage-head">
      ${presenter && html`<img class="stage-camera" src=${agentAvatar(presenter)} width="40" height="28" alt="" />`}
      <div class="screen-caption" role="status">
        <strong>${title || SCREEN_LABELS[kind]}</strong>
        ${title && html`<span class="meta">${SCREEN_LABELS[kind]}</span>`}
      </div>
      ${tabs.length > 1 &&
      html`<div class="screen-tabs" role="tablist" aria-label="Screen">
        ${tabs.map(
          (tab) =>
            html`<button
              key=${tab.kind}
              role="tab"
              class=${'screen-tab' + (tab.kind === kind ? ' on' : '')}
              aria-selected=${tab.kind === kind}
              onClick=${() => setPin(tab)}
            >
              ${SCREEN_LABELS[tab.kind]}
            </button>`
        )}
      </div>`}
      ${!ended &&
      html`<div class="screen-stage-controls">
        ${kind !== 'tasks' &&
        html`<button
          class="btn small"
          onClick=${() => {
            pinButton.current?.focus();
            setPin({ kind: 'tasks' });
          }}
        >
          Tasks
        </button>`}
        <button class="btn small" ref=${pinButton} onClick=${() => setPin(pinned ? null : view)}>
          ${pinned ? 'Unpin' : 'Pin'}
        </button>
      </div>`}
    </div>
    <${ScreenBody} view=${view} name=${name} tasks=${tasks} motion=${motion} />
    ${kind === 'live' &&
    !pinned &&
    html`<div class="stage-actions">
      <button class="btn small" onClick=${stopShare}>Stop sharing</button>
    </div>`}
  </section>`;
}
