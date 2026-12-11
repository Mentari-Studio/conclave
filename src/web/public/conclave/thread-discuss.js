/**
 * @fileoverview Discuss in a thread (Live Room phase 6): the bar at the top of a channel thread. Start
 * picks a topic, the agents (in speaking order) and the rounds; the server's engine then hands out turns,
 * each one a reply in this thread (src/agents/thread-discussion.ts). While it runs the bar says whose turn
 * it is and offers Stop. Agent names render as text.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';

const enc = encodeURIComponent;

export function DiscussBar({ wsId, channel, thread, rootText, agentIds, agents, lead, seen }) {
  const url = `api/workspaces/${enc(wsId)}/channels/${enc(channel)}/threads/${enc(thread)}/discussion`;
  const [d, setD] = useState(null);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const name = (id) => agents.get(id)?.name ?? id;
  // Re-read whenever the thread moves (a turn posted, a note): no event of its own.
  useEffect(() => {
    let stop = false;
    api(url).then((r) => !stop && r.ok && setD(r.json.data));
    return () => {
      stop = true;
    };
  }, [url, seen]);
  if (channel.startsWith('dm-')) return null;
  const running = d && d.phase !== 'ended';
  const stopIt = async () => {
    setErr('');
    const r = await api(url + '/stop', { method: 'POST' });
    if (!r.ok) return setErr(errorText(r, 'Could not stop it.'));
    setD(r.json.data);
  };
  if (running)
    return html`<div class="discuss-bar is-running" role="status">
      <strong>Discussion</strong>
      <span class="meta">
        ${d.phase === 'summary'
          ? `${name(d.current)} is summing up`
          : `Round ${d.round} of ${d.rounds} · ${name(d.current)}'s turn`}
      </span>
      <span class="spacer"></span>
      <button type="button" class="btn small" onClick=${stopIt}>Stop</button>
      ${err && html`<p class="live-error" role="alert">${err}</p>`}
    </div>`;
  return html`<div class="discuss-bar">
    ${!open
      ? html`<button type="button" class="btn small" onClick=${() => setOpen(true)}>Discuss</button>
          <span class="meta">Agents take turns on a topic, right in this thread.</span>`
      : html`<${DiscussForm}
          rootText=${rootText}
          agentIds=${agentIds}
          lead=${lead}
          name=${name}
          onCancel=${() => setOpen(false)}
          onStart=${async (body) => {
            const r = await api(url, { method: 'POST', body });
            if (!r.ok) return errorText(r, 'Could not start the discussion.');
            setD(r.json.data);
            setOpen(false);
            return '';
          }}
        />`}
  </div>`;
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
            ${name(a)}${a === lead ? ' (sums up)' : ''}</label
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
