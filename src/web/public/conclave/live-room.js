/**
 * @fileoverview Live Room (docs/LIVE_ROOM_PLAN.md, phase 3): a thread's work, watched live in the thread
 * panel. No meeting is created: the server serves the activity of a synthetic meeting per thread
 * (src/web/live-room.ts), and the room reuses the meeting's screen. The stage follows whoever ran, edited
 * or tested last (Following), until a tab or Watch pins it (Pinned). Step in sends one line to an agent,
 * as a thread reply that @mentions it, or privately to its DM with a link back to the thread. The room's
 * chat is the thread itself, rendered under it by chat.js. Everything an agent wrote renders as text.
 *
 * Phase 4: two looks, one toggle remembered per device. Work: no avatars, a grid with each agent's latest
 * screen and its usage (a harness copy only on Watch, since each costs a tmux capture per viewer). Fun:
 * animated avatars in a themed room (office photos, or café / base / space drawn from tokens), the
 * following stage, and reactions that stay on this screen (never posted).
 *
 * Phase 5: on a phone the room shows one agent per screen, swiped sideways (CSS scroll snap), with Step in
 * at the bottom aimed at the agent in view. Leaving the room while work runs leaves `LivePip`, a small
 * floating strip that returns to it.
 */
import { html, useEffect, useMemo, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { agentAvatar } from './wizard.js';
import { useMeetingActivity } from './meeting-activity.js';
import { SCREEN_LABELS, ScreenBody, SharedScreen, useSharedScreen } from './live-screen.js';
import { AnimatedAvatar, tileBackground } from './meeting.js';
import { compactCount, modelLabel } from './meeting-activity.js';
import { cellView, liveRoomId, roomSessions } from './thread-live.js';

const enc = encodeURIComponent;
const STATE = { needs: 'Needs you', working: 'Working', waiting: 'Waiting', done: 'Done', failed: 'Failed' };
const MOOD = { needs: 'needs', failed: 'needs', working: 'working' };
const THEMES = [
  ['office', 'Office'],
  ['cafe', 'Café'],
  ['base', 'Base'],
  ['space', 'Space'],
];
const REACTIONS = ['👍', '👏', '🎉', '❤️', '😂', '👀'];
const VIEW_KEY = 'conclave-live-room-view';
const THEME_KEY = 'conclave-live-room-theme';

/** A per-device choice in localStorage (storage blocked: the default, not saved). */
function useDevicePref(key, fallback, allowed) {
  const [v, setV] = useState(() => {
    try {
      const x = localStorage.getItem(key);
      return allowed.includes(x) ? x : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (x) => {
    setV(x);
    try {
      localStorage.setItem(key, x);
    } catch {
      /* storage blocked */
    }
  };
  return [v, set];
}

const PHONE = '(max-width: 768px)';
function usePhone() {
  const [phone, setPhone] = useState(() => matchMedia(PHONE).matches);
  useEffect(() => {
    const m = matchMedia(PHONE);
    const on = () => setPhone(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return phone;
}

/** The office photo an agent gets (the meeting tiles' rule: its own background, else one by its id). */
const officePhoto = (agent) =>
  agent.background
    ? `backgrounds/${agent.background}.webp`
    : `backgrounds/office-${String(([...agent.id].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 0) % 10) + 1).padStart(2, '0')}.webp`;

export function LiveRoom({ origin, summary, agents, link }) {
  const mid = liveRoomId(origin);
  const feed = useMeetingActivity(mid, true);
  const participants = useMemo(
    () => [...new Set([...summary.tasks].sort((a, b) => a.createdAt - b.createdAt).flatMap((t) => [t.from, t.to]))],
    [summary.tasks]
  );
  const who = participants.join(',');
  const [chat, setChat] = useState({});
  useEffect(() => {
    let stop = false;
    const load = () =>
      Promise.all(
        participants.map((a) =>
          api(`api/workspaces/${enc(origin.workspace)}/agents/${enc(a)}/session`).then((r) => [
            a,
            r.ok ? r.json.data : null,
          ])
        )
      )
        .then((pairs) => !stop && setChat(Object.fromEntries(pairs)))
        .catch(() => {});
    load();
    const t = setInterval(load, 4000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [origin.workspace, who]);
  const live = useMemo(() => roomSessions(summary.tasks, chat), [summary.tasks, chat]);
  const meeting = useMemo(() => ({ participants, state: 'running' }), [who]);
  const { view, pinned, setPin } = useSharedScreen(meeting, feed, live, true);
  const name = (id) => agents.get(id)?.name ?? id;
  const states = new Map(summary.agents.map((a) => [a.id, a]));
  const [target, setTarget] = useState('');
  const to = target || view?.agent || summary.agents.find((a) => a.state === 'working')?.id || participants[0];

  const phone = usePhone();
  const [look, setLook] = useDevicePref(VIEW_KEY, 'work', ['work', 'fun']);
  const [theme, setTheme] = useDevicePref(
    THEME_KEY,
    'office',
    THEMES.map(([k]) => k)
  );
  const [watching, setWatching] = useState(() => new Set());
  const [bursts, setBursts] = useState([]);
  const react = (emoji) => {
    const id = Math.random().toString(36).slice(2);
    setBursts((list) => [...list.slice(-11), { id, emoji, x: 10 + Math.random() * 80 }]);
    setTimeout(() => setBursts((list) => list.filter((x) => x.id !== id)), 2400);
  };
  const stepIn = (a) => {
    setTarget(a);
    document.getElementById('live-step-text')?.focus();
  };
  const toggleWatch = (a) =>
    setWatching((set) => {
      const next = new Set(set);
      if (!next.delete(a)) next.add(a);
      return next;
    });
  const stage = view
    ? html`<${SharedScreen}
        view=${view}
        presenter=${view.agent && (agents.get(view.agent) ?? { id: view.agent, name: view.agent })}
        name=${name}
        tasks=${feed.tasks}
        pinned=${pinned}
        setPin=${setPin}
        motion=${true}
        stopShare=${() => setPin(null)}
        ended=${false}
        data=${view.agent && feed.agents[view.agent]}
        live=${live}
      />`
    : html`<p class="live-room-empty">
        ${summary.live || summary.needs
          ? 'Nothing on screen yet. The screen shows the next agent who runs, edits or tests.'
          : 'The work in this thread has finished. The recap is in the thread below.'}
      </p>`;

  if (phone)
    return html`<section class="live-room is-phone" aria-label="Live Room">
      <${PhoneRoom}
        participants=${participants}
        agents=${agents}
        states=${states}
        feed=${feed}
        live=${live}
        name=${name}
        onAgent=${setTarget}
      />
      ${to &&
      html`<${StepIn}
        origin=${origin}
        agent=${to}
        agents=${participants}
        name=${name}
        setTarget=${setTarget}
        link=${link}
      />`}
    </section>`;

  return html`<section class=${'live-room look-' + look} aria-label="Live Room">
    <div class="live-room-bar">
      ${look === 'fun' &&
      html`<span class=${'live-follow' + (pinned ? ' pinned' : '')} role="status">
          ${pinned ? 'Pinned' : 'Following'}
        </span>
        ${pinned && html`<button type="button" class="btn small" onClick=${() => setPin(null)}>Follow</button>`}`}
      ${look === 'work' && html`<span class="meta">Each agent's latest screen. Watch opens its harness.</span>`}
      <span class="spacer"></span>
      ${look === 'fun' &&
      html`<label class="sr-only" for="live-theme">Room</label>
        <select id="live-theme" class="live-theme" value=${theme} onChange=${(e) => setTheme(e.currentTarget.value)}>
          ${THEMES.map(([k, l]) => html`<option key=${k} value=${k}>${l}</option>`)}
        </select>`}
      <div class="live-look" role="group" aria-label="Look">
        ${[
          ['work', 'Work'],
          ['fun', 'Fun'],
        ].map(
          ([k, l]) =>
            html`<button key=${k} type="button" aria-pressed=${look === k} onClick=${() => setLook(k)}>${l}</button>`
        )}
      </div>
    </div>
    ${look === 'work'
      ? html`<ul class="live-grid" aria-label="Agents' screens">
          ${participants.map((a) => {
            const agent = agents.get(a) ?? { id: a, name: a };
            const st = states.get(a);
            const data = feed.agents[a];
            const session = live[a]?.sessionId;
            const cell = cellView(a, data, session, watching.has(a));
            const usage = [
              data?.model && modelLabel(data.model),
              data?.context != null && `context ${Math.round(data.context)}%`,
              data?.planRemaining != null && `plan ${Math.round(data.planRemaining)}% left`,
              data?.tokens && `${compactCount(data.tokens)} tokens`,
            ].filter(Boolean);
            return html`<li key=${a} class=${'live-cell' + (view?.agent === a ? ' on' : '')}>
              <header class="live-cell-head">
                <strong>${agent.name}</strong>
                ${st && html`<span class=${'live-state st-' + st.state}>${STATE[st.state]}</span>`}
                ${cell && html`<span class="meta">${SCREEN_LABELS[cell.kind]}</span>`}
                <span class="spacer"></span>
                ${session &&
                html`<button
                  type="button"
                  class="linkish small"
                  aria-pressed=${watching.has(a)}
                  aria-label=${(watching.has(a) ? 'Stop watching ' : 'Watch ') + agent.name}
                  onClick=${() => toggleWatch(a)}
                >
                  ${watching.has(a) ? 'Latest' : 'Watch'}
                </button>`}
                <button
                  type="button"
                  class="linkish small"
                  aria-label=${'Step in with ' + agent.name}
                  onClick=${() => stepIn(a)}
                >
                  Step in
                </button>
              </header>
              ${usage.length > 0 && html`<p class="live-usage">${usage.join(' · ')}</p>`}
              ${cell
                ? html`<${ScreenBody} view=${cell} name=${name} tasks=${feed.tasks} motion=${false} />`
                : html`<p class="live-cell-empty">No screen yet.</p>`}
            </li>`;
          })}
        </ul>`
      : html`<div class=${'live-fun theme-' + theme}>
            <ul class="live-tiles" aria-label="Agents">
              ${participants.map((a) => {
                const agent = agents.get(a) ?? { id: a, name: a };
                const st = states.get(a);
                return html`<li
                  key=${a}
                  class=${'live-tile' + (view?.agent === a ? ' on' : '')}
                  style=${theme === 'office' ? { backgroundImage: tileBackground(officePhoto(agent)) } : undefined}
                >
                  <${AnimatedAvatar}
                    src=${agentAvatar(agent)}
                    mood=${MOOD[st?.state] ?? 'idle'}
                    size=${56}
                    name=${agent.name}
                  />
                  <span class="live-tile-name">${agent.name}</span>
                  ${st && html`<span class=${'live-state st-' + st.state}>${STATE[st.state]}</span>`}
                  <span class="live-tile-btns">
                    ${live[a]?.sessionId &&
                    html`<button
                      type="button"
                      class="linkish small"
                      aria-label=${'Watch ' + agent.name}
                      onClick=${() => setPin({ kind: 'live', agent: a, session: live[a].sessionId })}
                    >
                      Watch
                    </button>`}
                    <button
                      type="button"
                      class="linkish small"
                      aria-label=${'Step in with ' + agent.name}
                      onClick=${() => stepIn(a)}
                    >
                      Step in
                    </button>
                  </span>
                </li>`;
              })}
            </ul>
            <div class="live-bursts" aria-hidden="true">
              ${bursts.map((x) => html`<span key=${x.id} style=${{ left: x.x + '%' }}>${x.emoji}</span>`)}
            </div>
            <div class="live-react" role="group" aria-label="Reactions, only on this screen">
              ${REACTIONS.map(
                (e) =>
                  html`<button key=${e} type="button" aria-label=${'React ' + e} onClick=${() => react(e)}>
                    ${e}
                  </button>`
              )}
            </div>
          </div>
          ${stage}`}
    ${to &&
    html`<${StepIn}
      origin=${origin}
      agent=${to}
      agents=${participants}
      name=${name}
      setTarget=${setTarget}
      link=${link}
    />`}
  </section>`;
}

/** Phone: one agent per screen, swiped sideways; the agent in view is the one Step in talks to. */
function PhoneRoom({ participants, agents, states, feed, live, name, onAgent }) {
  const track = useRef(null);
  const [index, setIndex] = useState(0);
  const onScroll = () => {
    const el = track.current;
    if (!el?.clientWidth) return;
    const i = Math.round(el.scrollLeft / el.clientWidth);
    if (i !== index && participants[i]) {
      setIndex(i);
      onAgent(participants[i]);
    }
  };
  const go = (i) => track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: 'smooth' });
  return html`<div class="live-phone">
    <div class="live-phone-track" ref=${track} onScroll=${onScroll} aria-label="Agents, swipe to switch">
      ${participants.map((a, i) => {
        const agent = agents.get(a) ?? { id: a, name: a };
        const st = states.get(a);
        const data = feed.agents[a];
        const cell = cellView(a, data, live[a]?.sessionId, false);
        return html`<section
          key=${a}
          class="live-phone-page"
          aria-label=${agent.name}
          aria-roledescription="slide"
          aria-hidden=${i !== index}
        >
          <header class="live-cell-head">
            <img class="av" src=${agentAvatar(agent)} alt="" width="28" height="28" />
            <strong>${agent.name}</strong>
            ${st && html`<span class=${'live-state st-' + st.state}>${STATE[st.state]}</span>`}
            ${cell && html`<span class="meta">${SCREEN_LABELS[cell.kind]}</span>`}
          </header>
          ${cell
            ? html`<${ScreenBody} view=${cell} name=${name} tasks=${feed.tasks} motion=${false} />`
            : html`<p class="live-cell-empty">No screen yet.</p>`}
        </section>`;
      })}
    </div>
    ${participants.length > 1 &&
    html`<div class="live-dots" role="group" aria-label="Agent">
      ${participants.map(
        (a, i) =>
          html`<button
            key=${a}
            type="button"
            aria-label=${name(a)}
            aria-current=${i === index ? 'true' : undefined}
            onClick=${() => go(i)}
          ></button>`
      )}
    </div>`}
  </div>`;
}

/**
 * The room kept small while you are elsewhere in the workspace: who works on it and how it goes. Clicking
 * it returns to the room; × lets it go (the work goes on).
 */
export function LivePip({ summary, agents, where, onReturn, onClose }) {
  const status = summary.needs ? 'needs' : summary.live ? 'live' : summary.failed ? 'failed' : 'done';
  const label = { needs: 'Needs you', live: 'Live', failed: 'Finished with failures', done: 'Finished' }[status];
  return html`<aside class=${'live-pip st-' + status} aria-label="Live Room, minimized">
    <button type="button" class="live-pip-main" onClick=${onReturn} aria-label=${'Back to the Live Room: ' + where}>
      <span class="live-pip-head"><b>${label}</b> <span class="meta">${where}</span></span>
      <span class="live-pip-agents">
        ${summary.agents.map((a) => {
          const agent = agents.get(a.id) ?? { id: a.id, name: a.id };
          return html`<span
            key=${a.id}
            class=${'live-pip-agent st-' + a.state}
            title=${agent.name + ': ' + STATE[a.state]}
          >
            <img class="av" src=${agentAvatar(agent)} alt=${agent.name} width="28" height="28" />
          </span>`;
        })}
      </span>
    </button>
    <button type="button" class="icon-btn live-pip-close" aria-label="Close the mini room" onClick=${onClose}>×</button>
  </aside>`;
}

/** One line to one agent: a thread reply with an @mention, or (Private) a DM that links the thread. */
function StepIn({ origin, agent, agents, name, setTarget, link }) {
  const [text, setText] = useState('');
  const [priv, setPriv] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const send = async (e) => {
    e.preventDefault();
    const line = text.trim();
    if (!line || busy) return;
    setBusy(true);
    setErr('');
    const base = `api/workspaces/${enc(origin.workspace)}/channels/`;
    const r = priv
      ? await api(base + enc('dm-' + agent) + '/messages', {
          method: 'POST',
          body: { text: `${line}\n\nAbout this thread: ${link}` },
        })
      : await api(base + enc(origin.channel) + '/messages', {
          method: 'POST',
          body: { text: `@${name(agent)} ${line}`, thread: origin.thread },
        });
    setBusy(false);
    if (!r.ok) return setErr(errorText(r, 'Could not send.'));
    setText('');
  };
  return html`<form class="live-step" onSubmit=${send}>
    <label class="sr-only" for="live-step-to">Step in with</label>
    <select id="live-step-to" value=${agent} onChange=${(e) => setTarget(e.currentTarget.value)}>
      ${agents.map((a) => html`<option key=${a} value=${a}>${name(a)}</option>`)}
    </select>
    <label class="sr-only" for="live-step-text">Message</label>
    <input
      id="live-step-text"
      type="text"
      maxlength="4000"
      autocomplete="off"
      placeholder=${priv ? `Only ${name(agent)} sees this…` : `Tell ${name(agent)}, in this thread…`}
      value=${text}
      onInput=${(e) => setText(e.currentTarget.value)}
    />
    <label class="live-step-priv"
      ><input type="checkbox" checked=${priv} onChange=${(e) => setPriv(e.currentTarget.checked)} /> Private</label
    >
    <button class="btn small primary" disabled=${busy || !text.trim()}>Send</button>
    ${err && html`<p class="live-error" role="alert">${err}</p>`}
  </form>`;
}
