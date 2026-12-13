/**
 * @fileoverview Unified Conclave v2 panels: Decision Gates, Automations (Cron), External Channels
 * (Discord, Telegram, Webhooks, Web Push), MCP & ACP Integrations, Local Model Advisor, System
 * Health (Doctor), Agent MCP Access, Memory Dreaming & Search, Skill Workshop, and Workspace
 * Verification / Worktree Diff-Merge / Team Topologies.
 */
import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { ActionStatus, actionRequest, LoadStatus, usePageAction } from './page-controls.js';
import { subscribe } from './events.js';

const enc = encodeURIComponent;
const unwrap = (r) => (r.ok ? (r.json?.data ?? r.json) : null);

function useFetch(path, deps = []) {
  const [val, setVal] = useState(null);
  const [err, setErr] = useState('');
  const load = async () => {
    if (!path) return;
    setErr('');
    const r = await api(path);
    if (r.ok) setVal(unwrap(r));
    else setErr(errorText(r, 'Could not load data.'));
  };
  useEffect(() => {
    void load();
  }, [path, ...deps]);
  return [val, load, err];
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Structured Blocking Decision Gates (Activity & Thread)
// ─────────────────────────────────────────────────────────────────────────────

export function DecisionGatesBanner({ workspaceId = '' }) {
  const path = workspaceId
    ? `api/decisions?status=pending&workspaceId=${enc(workspaceId)}`
    : 'api/decisions?status=pending';
  const [data, reload] = useFetch(path, [workspaceId]);
  const [drafts, setDrafts] = useState({});
  const action = usePageAction();

  useEffect(() => {
    const off1 = subscribe('decision:pending', reload);
    const off2 = subscribe('decision:answered', reload);
    const t = setInterval(reload, 8000);
    return () => {
      off1();
      off2();
      clearInterval(t);
    };
  }, [path]);

  const items = Array.isArray(data?.decisions) ? data.decisions : [];
  if (!items.length) return null;

  const respond = (id, answer) =>
    action.run('Sending decision…', async () => {
      await actionRequest(
        `api/decisions/${enc(id)}/answer`,
        { method: 'POST', body: { answer } },
        'Could not send decision.'
      );
      await reload();
      return 'Decision sent to waiting agent.';
    });

  const dismiss = (id) =>
    action.run('Dismissing…', async () => {
      await actionRequest(`api/decisions/${enc(id)}/dismiss`, { method: 'POST' }, 'Could not dismiss decision.');
      await reload();
      return 'Decision dismissed.';
    });

  return html`<section class="pg-box stack" aria-label="Pending agent decisions">
    <div class="pg-row-between">
      <h2>Waiting for your decision (${items.length})</h2>
      <span class="badge warn">Blocking agent turn</span>
    </div>
    <${ActionStatus} action=${action} />
    <ul class="list">
      ${items.map((d) => {
        const draft = drafts[d.id] ?? '';
        return html`<li key=${d.id} class="panel stack">
          <div class="pg-row-between">
            <strong>${d.agentName}</strong>
            <span class="meta">${new Date(d.createdAt).toLocaleTimeString()}</span>
          </div>
          <p>${d.question}</p>
          ${Array.isArray(d.options) &&
          d.options.length > 0 &&
          html`<div class="pg-actions">
            ${d.options.map(
              (opt) =>
                html`<button
                  key=${opt}
                  type="button"
                  class="btn small primary"
                  disabled=${!!action.busy}
                  onClick=${() => respond(d.id, opt)}
                >
                  ${opt}
                </button>`
            )}
          </div>`}
          <form
            class="pg-actions"
            onSubmit=${(e) => {
              e.preventDefault();
              if (draft.trim()) void respond(d.id, draft.trim());
            }}
          >
            <input
              class="grow"
              aria-label="Custom decision answer"
              placeholder="Or type a custom answer…"
              value=${draft}
              onInput=${(e) => setDrafts((p) => ({ ...p, [d.id]: e.currentTarget.value }))}
            />
            <button class="btn small primary" disabled=${!!action.busy || !draft.trim()}>Answer</button>
            <button type="button" class="btn small" disabled=${!!action.busy} onClick=${() => dismiss(d.id)}>
              Dismiss
            </button>
          </form>
        </li>`;
      })}
    </ul>
  </section>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Settings → Automations (Cron Jobs)
// ─────────────────────────────────────────────────────────────────────────────

export function CronSettings() {
  const [jobsRes, reloadJobs, err] = useFetch('api/cron/jobs');
  const [runsRes, reloadRuns] = useFetch('api/cron/runs');
  const [cases] = useFetch('api/cases');
  const action = usePageAction();
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('0 9 * * 1-5');
  const [prompt, setPrompt] = useState('');
  const [caseName, setCaseName] = useState('');
  const [cli, setCli] = useState('claude');

  const jobs = Array.isArray(jobsRes?.jobs) ? jobsRes.jobs : Array.isArray(jobsRes) ? jobsRes : [];
  const runs = Array.isArray(runsRes?.runs) ? runsRes.runs : Array.isArray(runsRes) ? runsRes : [];

  const createJob = (e) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) return;
    void action.run('Creating scheduled job…', async () => {
      await actionRequest(
        'api/cron/jobs',
        {
          method: 'POST',
          body: {
            name: name.trim(),
            schedule: { kind: 'cron', expr: schedule.trim() },
            prompt: prompt.trim(),
            ...(caseName ? { caseName } : {}),
            mode: cli,
            enabled: true,
          },
        },
        'Check the cron expression and prompt.'
      );
      setName('');
      setPrompt('');
      await reloadJobs();
      return 'Scheduled job created.';
    });
  };

  const toggleJob = (job) =>
    action.run('Updating job…', async () => {
      await actionRequest(`api/cron/jobs/${enc(job.id)}/enabled`, {
        method: 'PUT',
        body: { enabled: !job.enabled },
      });
      await reloadJobs();
      return job.enabled ? 'Job paused.' : 'Job enabled.';
    });

  const runNow = (job) =>
    action.run(`Running ${job.name}…`, async () => {
      await actionRequest(`api/cron/jobs/${enc(job.id)}/run`, { method: 'POST' }, 'Could not trigger job.');
      await Promise.all([reloadJobs(), reloadRuns()]);
      return `Triggered "${job.name}".`;
    });

  const deleteJob = (job) =>
    action.run('Removing job…', async () => {
      await actionRequest(`api/cron/jobs/${enc(job.id)}`, { method: 'DELETE' });
      await reloadJobs();
      return `Deleted "${job.name}".`;
    });

  return html`<div class="stack">
    <section class="pg-box stack" aria-labelledby="cron-new-h">
      <h2 id="cron-new-h">New scheduled automation</h2>
      <p class="hint">Run recurring agent prompts on a cron schedule (local time).</p>
      <form class="stack" onSubmit=${createJob}>
        <div class="field">
          <label for="cron-name">Name</label>
          <input
            id="cron-name"
            placeholder="Daily repo health check"
            value=${name}
            onInput=${(e) => setName(e.currentTarget.value)}
            required
          />
        </div>
        <div class="pg-actions">
          <div class="field grow">
            <label for="cron-expr">Cron schedule (5-field)</label>
            <input
              id="cron-expr"
              class="mono"
              value=${schedule}
              onInput=${(e) => setSchedule(e.currentTarget.value)}
              required
            />
          </div>
          <div class="field">
            <label for="cron-case">Folder</label>
            <select id="cron-case" value=${caseName} onChange=${(e) => setCaseName(e.currentTarget.value)}>
              <option value="">Default folder</option>
              ${(Array.isArray(cases) ? cases : []).map(
                (c) => html`<option key=${c.name} value=${c.name}>${c.name}</option>`
              )}
            </select>
          </div>
          <div class="field">
            <label for="cron-cli">Engine</label>
            <select id="cron-cli" value=${cli} onChange=${(e) => setCli(e.currentTarget.value)}>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
              <option value="gemini">Gemini</option>
              <option value="opencode">OpenCode</option>
            </select>
          </div>
        </div>
        <div class="field">
          <label for="cron-prompt">Prompt</label>
          <textarea
            id="cron-prompt"
            rows="3"
            placeholder="Run tests, summarize regressions, and post to #general."
            value=${prompt}
            onInput=${(e) => setPrompt(e.currentTarget.value)}
            required
          />
        </div>
        <div class="pg-actions">
          <button class="btn primary" disabled=${!!action.busy}>${action.busy || 'Create automation'}</button>
        </div>
      </form>
      <${ActionStatus} action=${action} />
      <${LoadStatus} error=${err} />
    </section>

    <section class="pg-box stack" aria-labelledby="cron-list-h">
      <div class="pg-row-between">
        <h2 id="cron-list-h">Scheduled jobs (${jobs.length})</h2>
        <button type="button" class="btn small" onClick=${() => Promise.all([reloadJobs(), reloadRuns()])}>
          Refresh
        </button>
      </div>
      ${jobs.length === 0
        ? html`<p class="pg-none">No scheduled jobs yet.</p>`
        : html`<ul class="list">
            ${jobs.map(
              (j) =>
                html`<li key=${j.id} class="panel stack">
                  <div class="pg-row-between">
                    <strong>${j.name}</strong>
                    <span class=${'badge' + (j.enabled ? '' : ' warn')}>${j.enabled ? 'Enabled' : 'Paused'}</span>
                  </div>
                  <span class="meta mono"
                    >${j.schedule?.expr ?? j.schedule?.everyMs ?? 'scheduled'} ·
                    ${j.mode ?? 'claude'}${j.caseName ? ` · ${j.caseName}` : ''}</span
                  >
                  <p class="meta">${(j.prompt || '').slice(0, 180)}</p>
                  <div class="pg-actions">
                    <button
                      type="button"
                      class="btn small primary"
                      disabled=${!!action.busy}
                      onClick=${() => runNow(j)}
                    >
                      Run now
                    </button>
                    <button type="button" class="btn small" disabled=${!!action.busy} onClick=${() => toggleJob(j)}>
                      ${j.enabled ? 'Pause' : 'Enable'}
                    </button>
                    <button type="button" class="btn small" disabled=${!!action.busy} onClick=${() => deleteJob(j)}>
                      Delete
                    </button>
                  </div>
                </li>`
            )}
          </ul>`}
    </section>

    ${runs.length > 0 &&
    html`<section class="pg-box stack" aria-labelledby="cron-runs-h">
      <h2 id="cron-runs-h">Recent runs</h2>
      <ul class="list">
        ${runs.slice(0, 12).map(
          (r, i) =>
            html`<li key=${r.id ?? i} class="panel pg-row-between">
              <span class="grow">
                <strong>${r.jobName || r.jobId}</strong>
                <span class="meta block">${r.startedAt ? new Date(r.startedAt).toLocaleString() : ''}</span>
              </span>
              <span class=${'badge' + (r.status === 'error' ? ' warn' : '')}>${r.status || 'done'}</span>
            </li>`
        )}
      </ul>
    </section>`}
  </div>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Settings → Channels (Discord, Telegram, Webhooks)
// ─────────────────────────────────────────────────────────────────────────────

export function ChannelsSettings() {
  const [tg, reloadTg] = useFetch('api/messaging/telegram');
  const [dc, reloadDc] = useFetch('api/discord');
  const [wh, reloadWh] = useFetch('api/webhook');
  const [wss] = useFetch('api/workspaces');
  const action = usePageAction();

  // Telegram form state
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgToken, setTgToken] = useState('');
  const [tgChats, setTgChats] = useState('');
  const [tgWs, setTgWs] = useState('');
  const [tgChan, setTgChan] = useState('general');
  const [tgScope, setTgScope] = useState('attention');

  useEffect(() => {
    if (!tg?.config) return;
    setTgEnabled(!!tg.config.enabled);
    setTgChats((tg.config.allowedChatIds ?? []).join(', '));
    setTgWs(tg.config.workspaceId ?? '');
    setTgChan(tg.config.channel ?? 'general');
    setTgScope(tg.config.scope ?? 'attention');
  }, [tg]);

  // Discord form state
  const [dcEnabled, setDcEnabled] = useState(false);
  const [dcToken, setDcToken] = useState('');
  const [dcGuild, setDcGuild] = useState('');
  const [dcChannel, setDcChannel] = useState('');
  const [dcUsers, setDcUsers] = useState('');

  useEffect(() => {
    if (!dc) return;
    setDcEnabled(!!dc.enabled);
    setDcGuild(dc.guildId ?? '');
    setDcChannel(dc.parentChannelId ?? '');
    setDcUsers((dc.allowedUserIds ?? []).join(', '));
  }, [dc]);

  // Webhook form state
  const [whEnabled, setWhEnabled] = useState(false);
  const [whUrl, setWhUrl] = useState('');
  const [whFormat, setWhFormat] = useState('generic');

  useEffect(() => {
    if (!wh) return;
    setWhEnabled(!!wh.enabled);
    setWhUrl(wh.url ?? '');
    setWhFormat(wh.format ?? 'generic');
  }, [wh]);

  const saveTelegram = (e) => {
    e.preventDefault();
    void action.run('Saving Telegram settings…', async () => {
      await actionRequest('api/messaging/telegram', {
        method: 'PUT',
        body: {
          enabled: tgEnabled,
          token: tgToken.trim() ? tgToken.trim() : '__KEEP__',
          allowedChatIds: tgChats,
          workspaceId: tgWs,
          channel: tgChan.trim() || 'general',
          scope: tgScope,
        },
      });
      setTgToken('');
      await reloadTg();
      return 'Telegram gateway saved.';
    });
  };

  const saveDiscord = (e) => {
    e.preventDefault();
    void action.run('Saving Discord bridge…', async () => {
      const body = {
        enabled: dcEnabled,
        guildId: dcGuild.trim(),
        parentChannelId: dcChannel.trim(),
        allowedUserIds: dcUsers
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      };
      if (dcToken.trim()) body.token = dcToken.trim();
      await actionRequest('api/discord', { method: 'PUT', body });
      setDcToken('');
      await reloadDc();
      return 'Discord bridge saved.';
    });
  };

  const saveWebhook = (e) => {
    e.preventDefault();
    void action.run('Saving webhook…', async () => {
      await actionRequest('api/webhook', {
        method: 'PUT',
        body: { enabled: whEnabled, url: whUrl.trim(), format: whFormat },
      });
      await reloadWh();
      return 'Webhook saved.';
    });
  };

  return html`<div class="stack">
    <${ActionStatus} action=${action} />

    <section class="pg-box stack" aria-labelledby="ch-tg-h">
      <div class="pg-row-between">
        <h2 id="ch-tg-h">Telegram Bot Gateway</h2>
        <span class=${'badge' + (tg?.status?.polling ? '' : ' warn')}>
          ${tg?.status?.polling ? 'Connected (polling)' : tg?.config?.enabled ? 'Idle' : 'Off'}
        </span>
      </div>
      <p class="hint">
        Two-way alerts and replies via Telegram Bot API. Replies answer pending Decision Gates or post to your
        workspace. Token is encrypted at rest.
      </p>
      <form class="stack" onSubmit=${saveTelegram}>
        <label class="pg-check">
          <input type="checkbox" checked=${tgEnabled} onChange=${(e) => setTgEnabled(e.currentTarget.checked)} />
          <span>Enable Telegram gateway</span>
        </label>
        <div class="field">
          <label for="tg-tok">Bot token ${tg?.config?.hasToken ? `(saved: ${tg.config.maskedToken})` : ''}</label>
          <input
            id="tg-tok"
            type="password"
            placeholder="123456:ABC-DEF… (leave blank to keep current)"
            value=${tgToken}
            onInput=${(e) => setTgToken(e.currentTarget.value)}
          />
        </div>
        <div class="field">
          <label for="tg-chats">Allowed chat IDs (comma-separated numeric IDs)</label>
          <input
            id="tg-chats"
            class="mono"
            placeholder="123456789"
            value=${tgChats}
            onInput=${(e) => setTgChats(e.currentTarget.value)}
          />
        </div>
        <div class="pg-actions">
          <div class="field grow">
            <label for="tg-ws">Target workspace for replies</label>
            <select id="tg-ws" value=${tgWs} onChange=${(e) => setTgWs(e.currentTarget.value)}>
              <option value="">First workspace</option>
              ${(Array.isArray(wss) ? wss : []).map((w) => html`<option key=${w.id} value=${w.id}>${w.name}</option>`)}
            </select>
          </div>
          <div class="field">
            <label for="tg-chan">Channel</label>
            <input id="tg-chan" value=${tgChan} onInput=${(e) => setTgChan(e.currentTarget.value)} />
          </div>
          <div class="field">
            <label for="tg-scope">Scope</label>
            <select id="tg-scope" value=${tgScope} onChange=${(e) => setTgScope(e.currentTarget.value)}>
              <option value="attention">Attention only</option>
              <option value="all">All events</option>
            </select>
          </div>
        </div>
        <div class="pg-actions">
          <button class="btn primary" disabled=${!!action.busy}>Save Telegram</button>
          <button
            type="button"
            class="btn"
            disabled=${!!action.busy}
            onClick=${() =>
              action.run('Sending Telegram test…', async () => {
                await actionRequest('api/messaging/telegram/test', { method: 'POST' }, 'Telegram test failed.');
                return 'Test message sent to Telegram.';
              })}
          >
            Send test
          </button>
        </div>
      </form>
    </section>

    <section class="pg-box stack" aria-labelledby="ch-dc-h">
      <div class="pg-row-between">
        <h2 id="ch-dc-h">Discord Bridge</h2>
        <span class=${'badge' + (dc?.gateway === 'connected' ? '' : ' warn')}>${dc?.gateway || 'off'}</span>
      </div>
      <p class="hint">One Discord thread per active session, with alerts out and allowlisted replies typed back in.</p>
      <form class="stack" onSubmit=${saveDiscord}>
        <label class="pg-check">
          <input type="checkbox" checked=${dcEnabled} onChange=${(e) => setDcEnabled(e.currentTarget.checked)} />
          <span>Enable Discord bridge</span>
        </label>
        <div class="field">
          <label for="dc-tok">Bot token ${dc?.hasToken ? `(saved: ${dc.tokenMasked})` : ''}</label>
          <input
            id="dc-tok"
            type="password"
            placeholder="Leave blank to keep saved token"
            value=${dcToken}
            onInput=${(e) => setDcToken(e.currentTarget.value)}
          />
        </div>
        <div class="pg-actions">
          <div class="field grow">
            <label for="dc-guild">Server (Guild) ID</label>
            <input id="dc-guild" class="mono" value=${dcGuild} onInput=${(e) => setDcGuild(e.currentTarget.value)} />
          </div>
          <div class="field grow">
            <label for="dc-chan">Parent channel ID</label>
            <input id="dc-chan" class="mono" value=${dcChannel} onInput=${(e) => setDcChannel(e.currentTarget.value)} />
          </div>
        </div>
        <div class="field">
          <label for="dc-users">Allowed Discord user IDs</label>
          <input id="dc-users" class="mono" value=${dcUsers} onInput=${(e) => setDcUsers(e.currentTarget.value)} />
        </div>
        <div class="pg-actions">
          <button class="btn primary" disabled=${!!action.busy}>Save Discord</button>
          <button
            type="button"
            class="btn"
            disabled=${!!action.busy}
            onClick=${() =>
              action.run('Sending Discord test…', async () => {
                await actionRequest('api/discord/test', { method: 'POST' }, 'Discord test failed.');
                return 'Discord test message sent.';
              })}
          >
            Send test
          </button>
        </div>
      </form>
    </section>

    <section class="pg-box stack" aria-labelledby="ch-wh-h">
      <h2 id="ch-wh-h">Webhook Notifier (ntfy / Slack / Generic)</h2>
      <form class="stack" onSubmit=${saveWebhook}>
        <label class="pg-check">
          <input type="checkbox" checked=${whEnabled} onChange=${(e) => setWhEnabled(e.currentTarget.checked)} />
          <span>Enable outbound webhook</span>
        </label>
        <div class="pg-actions">
          <div class="field grow">
            <label for="wh-url">Webhook URL</label>
            <input
              id="wh-url"
              type="url"
              placeholder="https://ntfy.sh/my-topic"
              value=${whUrl}
              onInput=${(e) => setWhUrl(e.currentTarget.value)}
            />
          </div>
          <div class="field">
            <label for="wh-fmt">Format</label>
            <select id="wh-fmt" value=${whFormat} onChange=${(e) => setWhFormat(e.currentTarget.value)}>
              <option value="generic">Generic JSON</option>
              <option value="ntfy">ntfy</option>
              <option value="slack">Slack</option>
              <option value="discord">Discord Webhook</option>
            </select>
          </div>
        </div>
        <div class="pg-actions">
          <button class="btn primary" disabled=${!!action.busy}>Save webhook</button>
          <button
            type="button"
            class="btn"
            disabled=${!!action.busy}
            onClick=${() =>
              action.run('Sending webhook test…', async () => {
                await actionRequest('api/webhook/test', { method: 'POST' }, 'Webhook test failed.');
                return 'Webhook test sent.';
              })}
          >
            Send test
          </button>
        </div>
      </form>
    </section>
  </div>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Settings → MCP & IDE Integrations (Catalog, Cross-CLI Sync, Remote MCP, ACP)
// ─────────────────────────────────────────────────────────────────────────────

export function McpIntegrationsSettings() {
  const [catalog, reloadCatalog] = useFetch('api/mcp-catalog');
  const [syncPreview, reloadSync] = useFetch('api/mcp-sync');
  const [mcpInfo] = useFetch('api/mcp/info');
  const action = usePageAction();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [transport, setTransport] = useState('http');
  const [authHeader, setAuthHeader] = useState('');

  const servers = Array.isArray(catalog?.servers) ? catalog.servers : Array.isArray(catalog) ? catalog : [];

  const addRemote = (e) => {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    void action.run('Adding remote MCP server…', async () => {
      const headers = authHeader.trim() ? { Authorization: authHeader.trim() } : undefined;
      await actionRequest(
        'api/mcp-catalog',
        {
          method: 'POST',
          body: { name: name.trim(), transport, url: url.trim(), ...(headers ? { headers } : {}) },
        },
        'Use a valid name and HTTPS URL.'
      );
      setName('');
      setUrl('');
      setAuthHeader('');
      await reloadCatalog();
      return 'Remote MCP server saved (headers encrypted at rest).';
    });
  };

  const removeServer = (serverName) =>
    action.run(`Removing ${serverName}…`, async () => {
      await actionRequest(`api/mcp-catalog/${enc(serverName)}`, { method: 'DELETE' });
      await reloadCatalog();
      return `Removed "${serverName}".`;
    });

  const applySync = () =>
    action.run('Syncing MCP configs across CLIs…', async () => {
      await actionRequest('api/mcp-sync', { method: 'POST' }, 'MCP sync failed.');
      await reloadSync();
      return 'Synced MCP server configs across installed CLIs.';
    });

  return html`<div class="stack">
    <${ActionStatus} action=${action} />

    <section class="pg-box stack" aria-labelledby="mcp-cat-h">
      <h2 id="mcp-cat-h">MCP Server Catalog (${servers.length})</h2>
      <p class="hint">
        Add remote HTTP/SSE MCP servers here (or discover local CLI MCPs), then assign them per-agent on the Agents
        page.
      </p>
      <form class="stack" onSubmit=${addRemote}>
        <div class="pg-actions">
          <div class="field">
            <label for="mcp-name">Server name</label>
            <input
              id="mcp-name"
              placeholder="linear"
              value=${name}
              onInput=${(e) => setName(e.currentTarget.value)}
              required
            />
          </div>
          <div class="field">
            <label for="mcp-tr">Transport</label>
            <select id="mcp-tr" value=${transport} onChange=${(e) => setTransport(e.currentTarget.value)}>
              <option value="http">Streamable HTTP</option>
              <option value="sse">SSE</option>
            </select>
          </div>
          <div class="field grow">
            <label for="mcp-url">HTTPS URL</label>
            <input
              id="mcp-url"
              type="url"
              placeholder="https://mcp.example.com/sse"
              value=${url}
              onInput=${(e) => setUrl(e.currentTarget.value)}
              required
            />
          </div>
        </div>
        <div class="field">
          <label for="mcp-hdr">Authorization header (optional, encrypted at rest)</label>
          <input
            id="mcp-hdr"
            type="password"
            placeholder="Bearer …"
            value=${authHeader}
            onInput=${(e) => setAuthHeader(e.currentTarget.value)}
          />
        </div>
        <div class="pg-actions">
          <button class="btn primary" disabled=${!!action.busy}>Add MCP server</button>
        </div>
      </form>
      ${servers.length > 0 &&
      html`<ul class="list">
        ${servers.map(
          (s) =>
            html`<li key=${s.name} class="panel pg-row-between">
              <span class="grow">
                <strong>${s.name}</strong> <span class="badge">${s.transport || s.source || 'mcp'}</span>
                <span class="meta block mono">${s.url || s.command || s.source || ''}</span>
              </span>
              ${s.source === 'remote' &&
              html`<button
                type="button"
                class="btn small"
                disabled=${!!action.busy}
                onClick=${() => removeServer(s.name)}
              >
                Remove
              </button>`}
            </li>`
        )}
      </ul>`}
    </section>

    <section class="pg-box stack" aria-labelledby="mcp-sync-h">
      <div class="pg-row-between">
        <h2 id="mcp-sync-h">Cross-CLI MCP Sync</h2>
        <button type="button" class="btn small primary" disabled=${!!action.busy} onClick=${applySync}>
          Sync installed CLIs
        </button>
      </div>
      <p class="hint">
        Keeps MCP tool servers mirrored across Claude Code, Codex, Gemini CLI, OpenCode, and Copilot CLI.
      </p>
      ${syncPreview &&
      html`<p class="meta">
        Detected CLIs: ${(syncPreview.targets ?? []).map((t) => `${t.label || t.id}`).join(', ') || 'none'}
      </p>`}
    </section>

    <section class="pg-box stack" aria-labelledby="mcp-ext-h">
      <h2 id="mcp-ext-h">Connect External Clients & IDEs (HTTP MCP + ACP)</h2>
      <p class="hint">
        Use Conclave as a remote MCP server (Cursor, Claude Desktop) or connect VS Code / Zed / JetBrains via ACP.
      </p>
      ${mcpInfo &&
      html`<dl class="pg-dl">
        <dt>Remote HTTP MCP endpoint</dt>
        <dd class="mono">${mcpInfo.endpoint}</dd>
        <dt>Stdio MCP command</dt>
        <dd class="mono">${mcpInfo.stdioCommand}</dd>
        <dt>IDE ACP server command</dt>
        <dd class="mono">${mcpInfo.acpCommand}</dd>
      </dl>`}
    </section>
  </div>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Settings → Models: Local Model Hardware Advisor
// ─────────────────────────────────────────────────────────────────────────────

export function LocalModelAdvisorPanel() {
  const [status, reload, err] = useFetch('api/local-model');
  const action = usePageAction();

  if (err) return null;
  if (!status) return html`<p class="hint">Checking local hardware for on-device models…</p>`;

  const hw = status.hardware ?? {};
  const rec = status.recommendation ?? {};
  const candidates = Array.isArray(rec.candidates) ? rec.candidates : [];

  const installModel = (modelId) =>
    action.run(`Installing ${modelId}…`, async () => {
      await actionRequest('api/local-model/install', { method: 'POST', body: { modelId } }, 'Install failed.');
      await reload();
      return `Started installing ${modelId}.`;
    });

  return html`<section class="pg-box stack" aria-labelledby="lm-adv-h">
    <div class="pg-row-between">
      <h2 id="lm-adv-h">Local Model Hardware Advisor</h2>
      <button type="button" class="btn small" onClick=${reload}>Re-scan hardware</button>
    </div>
    <p class="meta">
      ${[
        hw.ramGb ? `${hw.ramGb} GB RAM` : null,
        hw.gpuName || (hw.vramGb ? `${hw.vramGb} GB VRAM` : null),
        hw.cpuCores ? `${hw.cpuCores} CPU cores` : null,
        status.install?.state ? `Runtime: ${status.install.state}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Hardware scanned'}
    </p>
    <${ActionStatus} action=${action} />
    ${candidates.length > 0
      ? html`<ul class="list">
          ${candidates.slice(0, 5).map(
            (c) =>
              html`<li key=${c.id} class="panel pg-row-between">
                <span class="grow">
                  <strong>${c.name || c.id}</strong> ${c.recommended && html`<span class="badge">Recommended</span>`}
                  <span class="meta block">${c.reason || c.sizeLabel || ''}</span>
                </span>
                <button
                  type="button"
                  class="btn small primary"
                  disabled=${!!action.busy}
                  onClick=${() => installModel(c.id)}
                >
                  ${c.installed ? 'Use' : 'Install'}
                </button>
              </li>`
          )}
        </ul>`
      : html`<p class="hint">No local model candidates matched this machine's available memory.</p>`}
  </section>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Settings → System Health (Doctor)
// ─────────────────────────────────────────────────────────────────────────────

export function DoctorSettings() {
  const [report, reload, err] = useFetch('api/doctor');
  const checks = Array.isArray(report?.checks)
    ? report.checks
    : Array.isArray(report?.tools)
      ? report.tools
      : Array.isArray(report?.dependencies)
        ? report.dependencies
        : [];

  return html`<section class="pg-box stack" aria-labelledby="doc-h">
    <div class="pg-row-between">
      <h2 id="doc-h">System Health & Diagnostics</h2>
      <button type="button" class="btn small primary" onClick=${reload}>Run diagnostics</button>
    </div>
    <p class="hint">Checks installed CLIs, tmux, git, Node, and runtime prerequisites on this host.</p>
    <${LoadStatus} error=${err} />
    ${!report && !err && html`<p class="hint">Running diagnostics…</p>`}
    ${checks.length > 0
      ? html`<ul class="list">
          ${checks.map(
            (c, i) =>
              html`<li key=${c.name ?? c.id ?? i} class="panel pg-row-between">
                <span class="grow">
                  <strong>${c.name || c.label || c.id}</strong>
                  <span class="meta block mono">${c.version || c.path || c.detail || c.message || ''}</span>
                </span>
                <span class=${'badge' + (c.ok === false || c.status === 'missing' ? ' warn' : '')}>
                  ${c.ok === true || c.status === 'ok' || c.installed ? 'OK' : c.status || 'Missing'}
                </span>
              </li>`
          )}
        </ul>`
      : report && html`<pre class="mono">${JSON.stringify(report, null, 2).slice(0, 4000)}</pre>`}
  </section>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Agents Page: Per-Agent MCP Server Access
// ─────────────────────────────────────────────────────────────────────────────

export function AgentMcpAccess({ agent, onSaved }) {
  const [catalog] = useFetch('api/mcp-catalog');
  const [picked, setPicked] = useState(Array.isArray(agent?.mcpServers) ? agent.mcpServers : []);
  const action = usePageAction();

  useEffect(() => {
    setPicked(Array.isArray(agent?.mcpServers) ? agent.mcpServers : []);
  }, [agent?.id, JSON.stringify(agent?.mcpServers ?? [])]);

  const servers = Array.isArray(catalog?.servers) ? catalog.servers : Array.isArray(catalog) ? catalog : [];
  if (!servers.length) return null;

  const toggle = (name) => {
    setPicked((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };

  const save = () =>
    action.run('Saving MCP access…', async () => {
      await actionRequest(`api/agents/${enc(agent.id)}`, {
        method: 'PATCH',
        body: { mcpServers: picked },
      });
      if (onSaved) await onSaved();
      return 'Saved per-agent MCP servers.';
    });

  return html`<section class="pg-box stack" aria-labelledby="ag-mcp-h">
    <h2 id="ag-mcp-h">MCP Tool Servers</h2>
    <p class="meta">Choose which catalog MCP servers are injected into ${agent.name}'s sessions.</p>
    <div class="stack">
      ${servers.map(
        (s) =>
          html`<label key=${s.name} class="pg-check">
            <input type="checkbox" checked=${picked.includes(s.name)} onChange=${() => toggle(s.name)} />
            <span><strong>${s.name}</strong> <span class="meta">(${s.transport || s.source || 'mcp'})</span></span>
          </label>`
      )}
    </div>
    <div class="pg-actions">
      <button type="button" class="btn small primary" disabled=${!!action.busy} onClick=${save}>
        ${action.busy || 'Save MCP access'}
      </button>
      <${ActionStatus} action=${action} />
    </div>
  </section>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Learning Page: Memory FTS5 Search, Seed, Curate & 3-Phase Memory Dreaming
// ─────────────────────────────────────────────────────────────────────────────

export function LearningToolsPanel({ agent }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState(null);
  const [dreams, reloadDreams] = useFetch(agent ? `api/agents/${enc(agent.id)}/dreams` : null, [agent?.id]);
  const action = usePageAction();

  if (!agent) return null;

  const runSearch = (e) => {
    e.preventDefault();
    if (!q.trim()) return;
    void action.run('Searching memory & transcripts…', async () => {
      const r = await api(`api/agents/${enc(agent.id)}/search?q=${enc(q.trim())}&limit=8`);
      if (!r.ok) throw new Error(errorText(r, 'Search failed.'));
      const d = unwrap(r);
      setHits(Array.isArray(d?.hits) ? d.hits : Array.isArray(d) ? d : []);
      return '';
    });
  };

  const runDream = () =>
    action.run('Running 3-phase memory dreaming…', async () => {
      await actionRequest(`api/agents/${enc(agent.id)}/dream`, { method: 'POST' }, 'Dreaming failed.');
      await reloadDreams();
      return 'Memory dreaming complete (Light → REM → Deep Sleep).';
    });

  const runCurate = () =>
    action.run('Curating memory & skills…', async () => {
      await actionRequest(`api/agents/${enc(agent.id)}/curate`, { method: 'POST' }, 'Curator failed.');
      await reloadDreams();
      return 'Curator finished.';
    });

  const runSeed = () =>
    action.run('Seeding memory from workspace…', async () => {
      await actionRequest(`api/agents/${enc(agent.id)}/seed`, { method: 'POST', body: {} }, 'Seed failed.');
      return 'Seeded agent memory from project context.';
    });

  const entries = Array.isArray(dreams?.entries) ? dreams.entries : [];

  return html`<div class="stack">
    <section class="pg-box stack" aria-labelledby="mem-search-h">
      <div class="pg-row-between">
        <h2 id="mem-search-h">Memory Search & Consolidation (${agent.name})</h2>
        <div class="pg-actions">
          <button type="button" class="btn small primary" disabled=${!!action.busy} onClick=${runDream}>
            Run Dreaming
          </button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${runCurate}>Curate now</button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${runSeed}>Seed from repo</button>
        </div>
      </div>
      <form class="pg-actions" onSubmit=${runSearch}>
        <input
          class="grow"
          aria-label="Search past sessions and memory"
          placeholder="Search transcripts, summaries, MEMORY.md, and USER.md…"
          value=${q}
          onInput=${(e) => setQ(e.currentTarget.value)}
        />
        <button class="btn small primary" disabled=${!!action.busy || !q.trim()}>Search</button>
      </form>
      <${ActionStatus} action=${action} />
      ${Array.isArray(hits) &&
      (hits.length === 0
        ? html`<p class="hint">No matching memories or transcripts found.</p>`
        : html`<ul class="list">
            ${hits.map(
              (h, i) =>
                html`<li key=${i} class="panel"><span class="badge">${h.kind}</span> <span>${h.snippet}</span></li>`
            )}
          </ul>`)}
    </section>

    <section class="pg-box stack" aria-labelledby="dream-diary-h">
      <h2 id="dream-diary-h">Dream Diary (3-Phase Memory Consolidation)</h2>
      <p class="hint">
        Light Sleep deduplicates tasks, REM extracts recurring themes & user style, and Deep Sleep promotes durable
        entries into MEMORY.md and USER.md.
      </p>
      ${entries.length === 0
        ? html`<p class="pg-none">No dream cycles recorded yet. Click "Run Dreaming" above to consolidate now.</p>`
        : html`<ul class="list">
            ${entries.slice(0, 6).map(
              (d, i) =>
                html`<li key=${i} class="panel stack">
                  <div class="pg-row-between">
                    <strong>${new Date(d.at).toLocaleString()}</strong>
                    <span class="meta">Reviewed ${d.lightCandidates} · Deduped ${d.dedupedOut}</span>
                  </div>
                  <p class="meta">${d.narrative}</p>
                </li>`
            )}
          </ul>`}
    </section>
  </div>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. Skills Page: Skill Workshop (Stale Pruning)
// ─────────────────────────────────────────────────────────────────────────────

export function SkillWorkshopPanel({ agents, onReload }) {
  const [selected, setSelected] = useState(agents?.[0]?.id ?? '');
  const agentId = selected || agents?.[0]?.id || '';
  const [workshop, reload] = useFetch(agentId ? `api/agents/${enc(agentId)}/skills/workshop` : null, [agentId]);
  const action = usePageAction();

  if (!agents?.length) return null;
  const stale = Array.isArray(workshop?.stale) ? workshop.stale : [];

  const archiveStale = () =>
    action.run('Archiving stale skills…', async () => {
      const r = await actionRequest(
        `api/agents/${enc(agentId)}/skills/archive-stale`,
        { method: 'POST', body: { staleDays: 30 } },
        'Could not archive stale skills.'
      );
      await reload();
      if (onReload) await onReload();
      const count = r.json?.data?.archived?.length ?? 0;
      return count ? `Archived ${count} stale skill(s).` : 'No stale unpinned skills to archive.';
    });

  return html`<section class="pg-box stack" aria-labelledby="sw-h">
    <div class="pg-row-between">
      <h2 id="sw-h">Skill Workshop</h2>
      <div class="pg-actions">
        <select aria-label="Agent for skill workshop" value=${agentId} onChange=${(e) => setSelected(e.target.value)}>
          ${agents.map((a) => html`<option key=${a.id} value=${a.id}>${a.name}</option>`)}
        </select>
        <button type="button" class="btn small" disabled=${!!action.busy} onClick=${archiveStale}>
          Archive stale (&gt;30d)
        </button>
      </div>
    </div>
    <p class="meta">
      ${workshop
        ? `Total: ${workshop.total ?? 0} · Active: ${workshop.active ?? 0} · Drafts: ${workshop.draft ?? 0} · Stale (>30d unpinned): ${stale.length}`
        : 'Checking skill health…'}
    </p>
    <${ActionStatus} action=${action} />
  </section>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// 10. Workspace Settings: Verify Recipe, Worktree Diff/Merge & Team Topologies
// ─────────────────────────────────────────────────────────────────────────────

export function WorkspaceV2Panels({ ws }) {
  const [recipeRes, reloadRecipe] = useFetch(ws ? `api/workspaces/${enc(ws.id)}/verify-recipe` : null, [ws?.id]);
  const [wtRes, reloadWt] = useFetch(ws?.caseName ? `api/cases/${enc(ws.caseName)}/worktrees` : null, [ws?.caseName]);
  const [topoRes] = useFetch('api/topologies');
  const [cmd, setCmd] = useState('');
  const [diffView, setDiffView] = useState(null);
  const action = usePageAction();

  useEffect(() => {
    if (recipeRes) setCmd(recipeRes.command ?? '');
  }, [recipeRes]);

  const worktrees = Array.isArray(wtRes?.worktrees) ? wtRes.worktrees : Array.isArray(wtRes) ? wtRes : [];
  const topologies = Array.isArray(topoRes?.topologies) ? topoRes.topologies : [];

  const saveVerify = (e) => {
    e.preventDefault();
    void action.run('Saving verification command…', async () => {
      await actionRequest(`api/workspaces/${enc(ws.id)}/verify-recipe`, {
        method: 'PUT',
        body: { command: cmd.trim() },
      });
      await reloadRecipe();
      return cmd.trim() ? 'Verification recipe saved to PROJECT.md.' : 'Verification recipe cleared.';
    });
  };

  const inspectDiff = (wtName) =>
    action.run(`Loading diff for ${wtName}…`, async () => {
      const r = await api(`api/cases/${enc(ws.caseName)}/worktrees/${enc(wtName)}/diff`);
      if (!r.ok) throw new Error(errorText(r, 'Could not load worktree diff.'));
      setDiffView({ name: wtName, ...(unwrap(r) ?? {}) });
      return '';
    });

  const mergeWorktree = (wtName) =>
    action.run(`Merging ${wtName}…`, async () => {
      await actionRequest(
        `api/cases/${enc(ws.caseName)}/worktrees/${enc(wtName)}/merge`,
        { method: 'POST', body: { cleanup: true } },
        'Merge failed (resolve conflicts or clean main repo first).'
      );
      setDiffView(null);
      await reloadWt();
      return `Merged "${wtName}" into main branch and cleaned up worktree.`;
    });

  return html`<div class="stack">
    <${ActionStatus} action=${action} />

    <section class="panel stack" aria-labelledby="ws-ver-h">
      <h2 id="ws-ver-h">Verification Command Recipe</h2>
      <p class="hint">
        Runs automatically before delegated worker tasks are marked done (stored as <code>verify:</code> in
        <code>PROJECT.md</code>).
      </p>
      <form class="pg-actions" onSubmit=${saveVerify}>
        <input
          class="grow mono"
          aria-label="Verification command"
          placeholder="npm test"
          value=${cmd}
          onInput=${(e) => setCmd(e.currentTarget.value)}
        />
        ${recipeRes?.detected &&
        !cmd &&
        html`<button type="button" class="btn small" onClick=${() => setCmd(recipeRes.detected)}>
          Use detected (${recipeRes.detected})
        </button>`}
        <button class="btn small primary" disabled=${!!action.busy}>Save</button>
      </form>
    </section>

    <section class="panel stack" aria-labelledby="ws-wt-h">
      <div class="pg-row-between">
        <h2 id="ws-wt-h">Parallel Git Worktrees (${worktrees.length})</h2>
        <button type="button" class="btn small" onClick=${reloadWt}>Refresh</button>
      </div>
      ${worktrees.length === 0
        ? html`<p class="hint">No active worker worktrees for this repository.</p>`
        : html`<ul class="list">
            ${worktrees.map((w) => {
              const wtName = w.name || w.branch || w.path?.split('/').pop();
              return html`<li key=${wtName} class="panel pg-row-between">
                <span class="grow">
                  <strong class="mono">${wtName}</strong>
                  <span class="meta block mono">${w.branch || w.path || ''}</span>
                </span>
                <div class="pg-actions">
                  <button
                    type="button"
                    class="btn small"
                    disabled=${!!action.busy}
                    onClick=${() => inspectDiff(wtName)}
                  >
                    Review diff
                  </button>
                  <button
                    type="button"
                    class="btn small primary"
                    disabled=${!!action.busy}
                    onClick=${() => mergeWorktree(wtName)}
                  >
                    Merge & cleanup
                  </button>
                </div>
              </li>`;
            })}
          </ul>`}
      ${diffView &&
      html`<div class="pg-box stack">
        <div class="pg-row-between">
          <strong class="mono">Diff: ${diffView.name} (${diffView.commitsAhead ?? 0} commits ahead)</strong>
          <button type="button" class="btn small" onClick=${() => setDiffView(null)}>Close</button>
        </div>
        <pre class="mono">${(diffView.stat || '') + '\n' + (diffView.diff || 'No changes.')}</pre>
      </div>`}
    </section>

    ${topologies.length > 0 &&
    html`<section class="panel stack" aria-labelledby="ws-topo-h">
      <h2 id="ws-topo-h">Team Topologies (Reusable Presets)</h2>
      <p class="hint">Recommended squad structures and verification recipes for this workspace.</p>
      <ul class="list">
        ${topologies.map(
          (t) =>
            html`<li key=${t.id} class="panel stack">
              <div class="pg-row-between">
                <strong>${t.name}</strong>
                ${t.suggestedVerify && html`<span class="badge mono">${t.suggestedVerify}</span>`}
              </div>
              <p class="meta">${t.tagline} — ${t.bestFor}</p>
              <span class="meta">Roles: ${t.members.map((m) => m.label).join(', ')}</span>
            </li>`
        )}
      </ul>
    </section>`}
  </div>`;
}
