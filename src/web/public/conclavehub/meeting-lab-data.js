/**
 * @fileoverview Dev fixture for meeting-lab.html: a running meeting with every tile state and HUD part
 * (model, tokens, context, plan, the step in progress, tests, warnings, approvals, queue). api.js loads
 * this only when the page URL has `?lab=<participants>`, and only the meeting's own paths are answered
 * here; everything else (agents, avatars, workspace) still comes from the server.
 */

const LAB_ID = 'mt-lab';
const ok = (data) => ({ status: 200, ok: true, json: { success: true, data } });
const real = (path) =>
  fetch(path, { credentials: 'same-origin', headers: { 'x-conclavehub-login': '1' } })
    .then((r) => r.json())
    .then((j) => j.data ?? j)
    .catch(() => null);

const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'gpt-5.2-codex', 'gemini-3-pro', 'claude-haiku-5-5'];
const HARNESS = ['claude', 'codex', 'opencode', 'gemini', 'antigravity'];

/** What each seat is doing, in order; seats past the list repeat it. */
const ROLES = [
  { kind: 'speaking' },
  { kind: 'working', tool: 'bash', detail: 'npm test -- --run', step: 'Testing', age: 75_000, test: true },
  { kind: 'needs', tool: 'bash', detail: 'git push origin feat/landing', age: 12_000 },
  { kind: 'working', tool: 'edit', detail: 'src/index.html', age: 6_000 },
  { kind: 'queued' },
  { kind: 'failed', tool: 'bash', detail: 'npm run build', age: 30_000 },
  { kind: 'working', tool: 'web_fetch', detail: 'https://example.com/docs', age: 22_000 },
  { kind: 'idle' },
  { kind: 'offline' },
  { kind: 'working', tool: 'grep', detail: 'TODO', age: 3_000 },
];

let fixture;
async function build(ws, count) {
  const [workspace, list] = await Promise.all([real(`api/workspaces/${encodeURIComponent(ws)}`), real('api/agents')]);
  const all = Array.isArray(list) ? list.map((a) => a.id) : [];
  const ids = [...new Set([...(workspace?.agents ?? []), ...all])];
  while (ids.length < count) ids.push(`lab-${ids.length + 1}`);
  const participants = ids.slice(0, count);
  const now = Date.now();
  const seat = (i) => ROLES[i % ROLES.length];
  const say = [
    'Plan: hero first, then menu and hours. I will keep the copy short.',
    'Tests are running on the menu section now.',
    'I need to push the branch, waiting on approval.',
    'Editing the hero markup to match DESIGN.md.',
    'I will take the footer after this.',
  ];
  const meeting = {
    id: LAB_ID,
    workspace: ws,
    channel: 'general',
    topic: `Layout lab · ${count} participants · every tile state`,
    mode: 'free',
    moderator: participants[0],
    participants,
    limits: { maxRounds: 3, maxChars: 2000 },
    state: 'running',
    round: 2,
    queue: participants.filter((_, i) => seat(i).kind === 'queued'),
    waiting: [],
    turns: [
      { by: 'human', round: 1, ts: now - 600_000, text: 'Kick-off: build the Kopi Senja landing page, report here.' },
      ...participants
        .slice(0, 5)
        .map((by, i) => ({ by, round: i < 2 ? 2 : 1, ts: now - 500_000 + i * 60_000, text: say[i] })),
    ],
    summary: '',
    decisions: ['Plain HTML and CSS, no framework.'],
    notes: {},
    createdAt: now - 720_000,
    startedAt: now - 700_000,
    turnStartedAt: now - 20_000,
    updatedAt: now,
  };
  const sessions = {};
  const activity = {};
  participants.forEach((id, i) => {
    const role = seat(i);
    if (role.kind === 'offline') return;
    const sessionId = `lab-session-${id}`;
    sessions[id] = { sessionId, working: role.kind === 'working' || role.kind === 'needs' };
    const at = now - (role.age ?? 0);
    const call = role.tool && {
      kind: 'tool',
      call: `c-${id}`,
      name: role.tool,
      detail: role.detail,
      step: role.step,
      running: role.kind !== 'failed',
      at,
      ...(role.kind === 'failed' ? { end: at + 4000, ok: false, output: 'Error: Cannot find module ./menu.js' } : {}),
    };
    activity[id] = {
      sessionId,
      harness: HARNESS[i % HARNESS.length],
      model: MODELS[i % MODELS.length],
      tokens: 18_000 + i * 41_337,
      context: Math.min(96, 22 + i * 13),
      planRemaining: Math.max(8, 88 - i * 17),
      events: [],
      calls: call ? [call] : [],
      counts: { bash: 3 + i, read: 7, edit: i },
      prompt: 'Build the hero section',
      thought: role.kind === 'working' ? 'Checking the layout at 390px first.' : undefined,
      active: call && call.running ? call : undefined,
      long: !!call && call.running && now - at > 60_000,
      quiet: false,
      failed: role.kind === 'failed',
      repeated: false,
      loop: false,
      test: role.test ? i % 2 === 0 : undefined,
      failure: role.kind === 'failed' ? { at: at + 4000, call: call.call } : undefined,
      needsApproval: role.kind === 'needs' || undefined,
    };
  });
  const approvals = participants
    .filter((id, i) => seat(i).kind === 'needs' && sessions[id])
    .map((id) => ({ sessionId: sessions[id].sessionId, kind: 'tool' }));
  return { meeting, sessions, activity, approvals };
}

const LINES = [
  'The hero is in. I kept the headline to six words so it holds on a phone.',
  'Tests pass on the menu section. **Two** snapshots changed, both expected.',
  'I am blocked on the push. Can someone approve `git push origin feat/landing`?',
  'Opening hours now read from one JSON file, so the footer and the card agree.',
  'The build failed on a missing `menu.js`. I am restoring it from the last commit.',
  'Lighthouse says 98 on mobile. The only miss is the map embed, I will lazy load it.',
  'Proposal: ship the landing today and leave the booking form for tomorrow.',
];

/**
 * The lab room talks: every few seconds a seat that is in the room says the next line, delivered as the
 * `agent:meeting` event the server would send, so speech bubbles, captions and the transcript run on the
 * real path. events.js starts this in place of the stream.
 */
export async function labTalk(count, emit) {
  const ws = decodeURIComponent(location.pathname.match(/\/w\/([^/]+)/)?.[1] ?? '');
  if (!ws) return () => {};
  fixture ??= build(ws, Math.max(1, Math.min(16, count || 6)));
  const f = await fixture;
  const speakers = f.meeting.participants.filter((_, i) => ROLES[i % ROLES.length].kind !== 'offline');
  let n = 0;
  const timer = setInterval(() => {
    if (document.hidden || !speakers.length) return;
    const by = speakers[n % speakers.length];
    const now = Date.now();
    f.meeting = {
      ...f.meeting,
      turns: [...f.meeting.turns, { by, round: f.meeting.round, ts: now, text: LINES[n % LINES.length] }],
      turnStartedAt: now,
      updatedAt: now,
    };
    n++;
    emit('agent:meeting', { meeting: f.meeting });
  }, 6500);
  return () => clearInterval(timer);
}

/** The fixture's answer for `path`, or null to let the request reach the server. */
export async function labResponse(path, method, count) {
  const p = path.replace(/^\//, '');
  const ws = decodeURIComponent(location.pathname.match(/\/w\/([^/]+)/)?.[1] ?? '');
  if (!ws) return null;
  fixture ??= build(ws, Math.max(1, Math.min(16, count || 6)));
  const f = await fixture;
  if (p === `api/meetings/${LAB_ID}` && method === 'GET') return ok(f.meeting);
  if (p.startsWith(`api/meetings/${LAB_ID}/activity`))
    return ok({ agents: f.activity, tasks: [{ title: 'Build hero', status: 'in_progress' }] });
  if (p.startsWith(`api/meetings/${LAB_ID}/`)) return ok({});
  if (p === 'api/approvals') return ok({ approvals: f.approvals });
  const session = p.match(/^api\/workspaces\/[^/]+\/agents\/([^/]+)\/session$/);
  if (session) return ok(f.sessions[decodeURIComponent(session[1])] ?? null);
  // A lab page never changes anything real: Stop all, End, chat posts and the rest go nowhere.
  if (method !== 'GET') return ok({});
  return null;
}
