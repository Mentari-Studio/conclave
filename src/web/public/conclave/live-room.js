/**
 * @fileoverview Live Room (docs/LIVE_ROOM_PLAN.md, phase 3): a thread's work, watched live in the thread
 * panel. No meeting is created: the server serves the activity of a synthetic meeting per thread
 * (src/web/live-room.ts), and the room reuses the meeting's screen. The stage follows whoever ran, edited
 * or tested last (Following), until a tab or Watch pins it (Pinned). Step in sends one line to an agent,
 * as a thread reply that @mentions it, or privately to its DM with a link back to the thread. The room's
 * chat is the thread itself, rendered under it by chat.js. Everything an agent wrote renders as text.
 */
import { html, useEffect, useMemo, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { agentAvatar } from './wizard.js';
import { useMeetingActivity } from './meeting-activity.js';
import { SharedScreen, useSharedScreen } from './meeting-screen.js';
import { liveRoomId, roomSessions } from './thread-live.js';

const enc = encodeURIComponent;
const STATE = { needs: 'Needs you', working: 'Working', waiting: 'Waiting', done: 'Done', failed: 'Failed' };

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

  return html`<section class="live-room" aria-label="Live Room">
    <div class="live-room-bar">
      <span class=${'live-follow' + (pinned ? ' pinned' : '')} role="status"> ${pinned ? 'Pinned' : 'Following'} </span>
      <span class="meta">${pinned ? 'The screen stays put.' : 'The screen follows whoever works next.'}</span>
      <span class="spacer"></span>
      ${pinned && html`<button type="button" class="btn small" onClick=${() => setPin(null)}>Follow</button>`}
    </div>
    <ul class="live-room-agents" aria-label="Agents">
      ${participants.map((a) => {
        const st = states.get(a);
        const agent = agents.get(a) ?? { id: a, name: a };
        const session = live[a]?.sessionId;
        return html`<li key=${a} class=${'live-room-agent' + (view?.agent === a ? ' on' : '')}>
          <img class="av" src=${agentAvatar(agent)} alt="" width="24" height="24" />
          <span class="live-room-name">${agent.name}</span>
          ${st && html`<span class=${'live-state st-' + st.state}>${STATE[st.state]}</span>`}
          ${session &&
          html`<button
            type="button"
            class="linkish small"
            aria-label=${'Watch ' + agent.name}
            onClick=${() => setPin({ kind: 'live', agent: a, session })}
          >
            Watch
          </button>`}
          <button
            type="button"
            class="linkish small"
            aria-label=${'Step in with ' + agent.name}
            onClick=${() => {
              setTarget(a);
              document.getElementById('live-step-text')?.focus();
            }}
          >
            Step in
          </button>
        </li>`;
      })}
    </ul>
    ${view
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
        </p>`}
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
