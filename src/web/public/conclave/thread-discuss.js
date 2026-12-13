/**
 * @fileoverview Discuss in a thread (Live Room phase 6). Supports two modes:
 * - mode="header": compact icon + caption button in the thread header that opens a card-based modal
 *   with 2D agent avatar selection cards so thread messages keep maximum vertical height (LAYOUT_RULES.md).
 * - mode="inline": inline bar used inside Live Room's collapsible Thread controls drawer.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { agentAvatar, avatarUrl } from './avatar.js';

const enc = encodeURIComponent;

function DiscussIcon() {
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
    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    <path d="M8 9h8" />
    <path d="M8 13h5" />
  </svg>`;
}

/** Always returns a crisp 2D avatar image URL for agent cards (DiceBear 2D or 2D portrait still). */
function cardAvatar2d(agent, id) {
  if (!agent) return avatarUrl('notionists', id);
  const raw = String(agent.avatar || '');
  if (raw.startsWith('character:')) {
    return avatarUrl('notionists', agent.name || id);
  }
  return agentAvatar(agent);
}

const shortRole = (role) => {
  if (!role) return 'Agent';
  return String(role).split(':')[0].trim() || 'Agent';
};

export function DiscussBar({
  wsId,
  channel,
  thread,
  rootText,
  agentIds,
  agents,
  lead,
  seen,
  onWatch,
  mode = 'inline',
}) {
  const url = `api/workspaces/${enc(wsId)}/channels/${enc(channel)}/threads/${enc(thread)}/discussion`;
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const revision = useRef(0);
  const name = (id) => agents.get(id)?.name ?? id;

  // Internal turns do not publish chat events, so poll progress while the thread panel is open.
  useEffect(() => {
    if (channel.startsWith('dm-')) return;
    let stop = false;
    const read = async () => {
      const request = ++revision.current;
      const r = await api(url);
      if (!stop && r.ok && request === revision.current) setD(r.json.data);
    };
    read();
    const timer = setInterval(read, 3000);
    return () => {
      stop = true;
      clearInterval(timer);
    };
  }, [url, channel, seen]);

  if (channel.startsWith('dm-')) return null;

  const running = d && d.phase !== 'ended';
  const stopIt = async () => {
    setErr('');
    const r = await api(url + '/stop', { method: 'POST' });
    if (!r.ok) return setErr(errorText(r, 'Could not stop it.'));
    revision.current++;
    setD(r.json.data);
  };
  const startIt = async (body) => {
    const r = await api(url, { method: 'POST', body });
    if (!r.ok) return errorText(r, 'Could not start the discussion.');
    revision.current++;
    setD(r.json.data);
    setOpen(false);
    return '';
  };

  if (mode === 'header') {
    const statusText = running
      ? d.phase === 'summary'
        ? `${name(d.current)} is summing up`
        : `Round ${d.round} of ${d.rounds} · ${name(d.current)}'s turn`
      : d?.endedReason && d.endedReason !== 'finished'
        ? 'Discussion ended without a summary.'
        : 'Pick 2 to 6 agents to discuss this topic and post one clear summary.';

    return html`<button
        type="button"
        class=${'head-tool-btn' + (running ? ' is-live' : open ? ' is-active' : '')}
        aria-haspopup="dialog"
        aria-expanded=${open}
        title=${running ? `Discussion live: ${statusText}` : 'Start or manage agent discussion in this thread'}
        onClick=${() => setOpen(true)}
      >
        <span class="head-tool-icon"><${DiscussIcon} /></span>
        <span class="head-tool-label">${running ? 'Live' : 'Discuss'}</span>
        ${running && html`<span class="head-tool-dot" aria-hidden="true"></span>`}
      </button>
      ${open &&
      html`<${DiscussModal}
        d=${d}
        running=${running}
        statusText=${statusText}
        err=${err}
        rootText=${rootText}
        agentIds=${agentIds}
        agents=${agents}
        lead=${lead}
        name=${name}
        onWatch=${onWatch ? () => (setOpen(false), onWatch(d)) : null}
        onStop=${stopIt}
        onStart=${startIt}
        onClose=${() => setOpen(false)}
      />`}`;
  }

  if (running)
    return html`<div class="discuss-bar is-running" role="status">
      <strong>Discussion</strong>
      <span class="meta">
        ${d.phase === 'summary'
          ? `${name(d.current)} is summing up`
          : `Round ${d.round} of ${d.rounds} · ${name(d.current)}'s turn`}
      </span>
      <span class="spacer"></span>
      ${onWatch && html`<button type="button" class="btn small" onClick=${() => onWatch(d)}>Watch discussion</button>`}
      <button type="button" class="btn small" onClick=${stopIt}>Stop</button>
      ${err && html`<p class="live-error" role="alert">${err}</p>`}
    </div>`;

  return html`<div class="discuss-bar">
    ${!open
      ? html`<button type="button" class="btn small" onClick=${() => setOpen(true)}>Discuss</button>
          <span class="meta">
            ${d?.endedReason && d.endedReason !== 'finished'
              ? 'Discussion ended without a summary.'
              : 'Agents discuss a topic and post one summary here.'}
          </span>
          ${d?.phase === 'ended' &&
          onWatch &&
          html`<button type="button" class="btn small" onClick=${() => onWatch(d)}>Watch recap</button>`}`
      : html`<${DiscussForm}
          rootText=${rootText}
          agentIds=${agentIds}
          agents=${agents}
          lead=${lead}
          name=${name}
          onCancel=${() => setOpen(false)}
          onStart=${startIt}
        />`}
  </div>`;
}

function DiscussModal({
  d,
  running,
  statusText,
  err,
  rootText,
  agentIds,
  agents,
  lead,
  name,
  onWatch,
  onStop,
  onStart,
  onClose,
}) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.showModal?.();
  }, []);
  return html`<dialog
    class="modal-sheet"
    ref=${ref}
    aria-labelledby="discuss-modal-title"
    onClose=${onClose}
    onCancel=${onClose}
    onClick=${(e) => {
      if (e.target === ref.current) onClose();
    }}
  >
    <header class="modal-sheet-head">
      <div>
        <h2 id="discuss-modal-title">${running ? 'Discussion in progress' : 'Start Agent Discussion'}</h2>
        <p class="meta" style="margin:2px 0 0">${statusText}</p>
      </div>
      <button type="button" class="icon-btn" onClick=${onClose} aria-label="Close discussion dialog" title="Close">
        ×
      </button>
    </header>
    <div class="modal-sheet-body">
      ${running
        ? html`<div class="panel stack" role="status">
              <div class="pg-row-between">
                <strong>${d.topic || 'Live discussion'}</strong>
                <span class="badge">Live</span>
              </div>
              <p class="meta">${statusText}</p>
              <div class="pg-actions">
                ${onWatch &&
                html`<button type="button" class="btn small primary" onClick=${onWatch}>Watch discussion</button>`}
                <button type="button" class="btn small" onClick=${onStop}>Stop</button>
              </div>
            </div>
            ${err && html`<p class="live-error" role="alert">${err}</p>`}`
        : html`${d?.phase === 'ended' &&
            onWatch &&
            html`<div class="panel pg-row-between">
              <span class="meta">A previous discussion ran in this thread.</span>
              <button type="button" class="btn small" onClick=${onWatch}>Watch last recap</button>
            </div>`}
            <${DiscussForm}
              rootText=${rootText}
              agentIds=${agentIds}
              agents=${agents}
              lead=${lead}
              name=${name}
              cardMode=${true}
              onCancel=${onClose}
              onStart=${onStart}
            />`}
    </div>
  </dialog>`;
}

function DiscussForm({ rootText, agentIds, agents, lead, name, cardMode = false, onCancel, onStart }) {
  const [topic, setTopic] = useState(() => (rootText ?? '').split('\n')[0].slice(0, 200));
  // The lead goes last: it sums up after the final round as well.
  const ordered = [...agentIds.filter((a) => a !== lead), ...(agentIds.includes(lead) ? [lead] : [])];
  const [picked, setPicked] = useState(() => new Set(ordered.slice(0, 3)));
  const [rounds, setRounds] = useState(2);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const who = ordered.filter((a) => picked.has(a));
  const summarizer = who.includes(lead) ? lead : who.at(-1);
  const ok = topic.trim() && who.length >= 2 && who.length <= 6;

  const toggleAgent = (a) => {
    const next = new Set(picked);
    if (next.has(a)) next.delete(a);
    else if (next.size < 6) next.add(a);
    setPicked(next);
  };

  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    setErr(await onStart({ topic: topic.trim(), participants: who, rounds }));
    setBusy(false);
  };

  if (cardMode) {
    return html`<form class="discuss-modal-form" onSubmit=${submit}>
      <div class="field">
        <label for="discuss-topic">Topic</label>
        <input
          id="discuss-topic"
          type="text"
          maxlength="500"
          placeholder="What should the agents debate and decide?"
          value=${topic}
          onInput=${(e) => setTopic(e.currentTarget.value)}
        />
      </div>

      <div>
        <div class="discuss-section-head">
          <span class="discuss-section-label">Participants</span>
          <span class="meta">${who.length} selected (pick 2–6)</span>
        </div>
        <div class="discuss-agent-grid" role="group" aria-label="Select participating agents">
          ${ordered.map((a) => {
            const ag = agents?.get?.(a);
            const isPicked = picked.has(a);
            const orderNum = isPicked ? who.indexOf(a) + 1 : 0;
            const isSumm = isPicked && a === summarizer;
            return html`<button
              key=${a}
              type="button"
              class=${'discuss-agent-card' + (isPicked ? ' is-picked' : '')}
              aria-pressed=${isPicked}
              onClick=${() => toggleAgent(a)}
            >
              ${isPicked &&
              html`<span class="discuss-agent-order" aria-label=${`Speaker #${orderNum}`}>#${orderNum}</span>`}
              <img
                class="discuss-agent-avatar"
                src=${cardAvatar2d(ag, a)}
                alt=""
                width="48"
                height="48"
                loading="lazy"
              />
              <span class="discuss-agent-name">${name(a)}</span>
              <span class="discuss-agent-role">${shortRole(ag?.role)}</span>
              ${isSumm && html`<span class="discuss-agent-badge">Sums up</span>`}
            </button>`;
          })}
        </div>
      </div>

      <div>
        <div class="discuss-section-head">
          <span class="discuss-section-label">Rounds</span>
          <span class="meta">Each agent speaks once per round</span>
        </div>
        <div class="discuss-rounds-group" role="radiogroup" aria-label="Discussion rounds">
          ${[1, 2, 3].map(
            (n) =>
              html`<button
                key=${n}
                type="button"
                role="radio"
                aria-checked=${rounds === n}
                class=${'discuss-round-pill' + (rounds === n ? ' on' : '')}
                onClick=${() => setRounds(n)}
              >
                ${n} ${n === 1 ? 'round' : 'rounds'}
              </button>`
          )}
        </div>
      </div>

      ${who.length >= 2 &&
      html`<div class="discuss-order-strip">
        <strong>Order:</strong>
        <span>
          ${who.map((a, idx) => `${idx + 1}. ${name(a)}${a === summarizer ? ' (sums up)' : ''}`).join(' → ')}
        </span>
      </div>`}
      ${err && html`<p class="live-error" role="alert">${err}</p>`}

      <div class="discuss-modal-foot">
        <button type="button" class="btn" onClick=${onCancel}>Cancel</button>
        <button class="btn primary" disabled=${!ok || busy}>${busy ? 'Starting…' : 'Start discussion'}</button>
      </div>
    </form>`;
  }

  return html`<form class="discuss-form" onSubmit=${submit}>
    <label for="discuss-topic">Topic</label>
    <input
      id="discuss-topic"
      type="text"
      maxlength="500"
      value=${topic}
      onInput=${(e) => setTopic(e.currentTarget.value)}
    />
    <fieldset>
      <legend>Who speaks, in this order (2 to 6)</legend>
      ${ordered.map(
        (a) =>
          html`<label key=${a} class="discuss-agent"
            ><input
              type="checkbox"
              checked=${picked.has(a)}
              onChange=${(e) => {
                const next = new Set(picked);
                if (e.currentTarget.checked) next.add(a);
                else next.delete(a);
                setPicked(next);
              }}
            />
            ${name(a)}${a === summarizer ? ' (sums up)' : ''}</label
          >`
      )}
    </fieldset>
    <label for="discuss-rounds">Rounds</label>
    <select id="discuss-rounds" value=${rounds} onChange=${(e) => setRounds(Number(e.currentTarget.value))}>
      ${[1, 2, 3].map((n) => html`<option key=${n} value=${n}>${n}</option>`)}
    </select>
    <div class="discuss-actions">
      <button type="button" class="btn small" onClick=${onCancel}>Cancel</button>
      <button class="btn small primary" disabled=${!ok || busy}>Start</button>
    </div>
    ${err && html`<p class="live-error" role="alert">${err}</p>`}
  </form>`;
}
