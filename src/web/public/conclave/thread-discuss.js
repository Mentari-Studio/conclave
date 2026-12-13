/**
 * @fileoverview Discuss in a thread (Live Room phase 6). Supports two modes:
 * - mode="header": compact icon + caption button in the thread header that opens a centered modal
 *   so thread messages keep maximum vertical height (LAYOUT_RULES.md).
 * - mode="inline": inline bar used inside Live Room's collapsible Thread controls drawer.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';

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
        : 'Agents discuss a topic and post one summary here.';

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
      <h2 id="discuss-modal-title">${running ? 'Discussion in progress' : 'Discuss in thread'}</h2>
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
        : html`<p class="meta">${statusText}</p>
            ${d?.phase === 'ended' &&
            onWatch &&
            html`<div class="pg-actions">
              <button type="button" class="btn small" onClick=${onWatch}>Watch last recap</button>
            </div>`}
            <${DiscussForm}
              rootText=${rootText}
              agentIds=${agentIds}
              lead=${lead}
              name=${name}
              onCancel=${onClose}
              onStart=${onStart}
            />`}
    </div>
  </dialog>`;
}

function DiscussForm({ rootText, agentIds, lead, name, onCancel, onStart }) {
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
  const submit = async (e) => {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    setErr(await onStart({ topic: topic.trim(), participants: who, rounds }));
    setBusy(false);
  };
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
