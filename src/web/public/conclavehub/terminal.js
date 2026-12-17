/**
 * @fileoverview Standalone ConclaveHub interactive terminal shell for `/session/:id`.
 * Replaces the legacy Classic UI dependency for embedded and undocked agent terminals.
 */

const base = (window.__CONCLAVEHUB_BASE__ || '').replace(/\/+$/, '');
const pathMatch = location.pathname.match(/\/session\/([^/?#]+)/);
const sessionId =
  (typeof window.__CONCLAVEHUB_SOLO__ === 'string' && window.__CONCLAVEHUB_SOLO__) ||
  (pathMatch ? decodeURIComponent(pathMatch[1]) : '');

const dotEl = document.getElementById('cc-term-dot');
const titleEl = document.getElementById('cc-term-title');
const stageEl = document.getElementById('cc-term-stage');
const barEl = document.getElementById('cc-term-bar');
const ctrlcBtn = document.getElementById('cc-term-ctrlc');
const reconnectBtn = document.getElementById('cc-term-reconnect');

// Hide redundant top bar when embedded compactly via ?embed=1 or ?embed=terminal
const embedParam = new URLSearchParams(location.search).get('embed');
if ((embedParam === '1' || embedParam === 'terminal') && barEl) {
  barEl.style.display = 'none';
}

function setStatus(state, text) {
  if (dotEl) dotEl.className = `cc-term-dot ${state}`;
  if (titleEl) titleEl.textContent = text;
}

function readTheme() {
  const cs = getComputedStyle(document.documentElement);
  const pick = (name, fallbackVar) => cs.getPropertyValue(name).trim() || cs.getPropertyValue(fallbackVar).trim();
  return {
    background: pick('--ui-term-bg', '--ui-chrome'),
    foreground: pick('--ui-dark-text', '--ui-text'),
    cursor: pick('--ui-accent', '--ui-dark-text'),
  };
}

if (!sessionId) {
  setStatus('warn', 'No session id specified');
} else {
  const TerminalCtor = window.Terminal;
  const FitAddonCtor = window.FitAddon?.FitAddon ?? window.FitAddon;
  const term = new TerminalCtor({
    cursorBlink: true,
    scrollback: 5000,
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 13,
    theme: readTheme(),
  });
  const fitAddon = FitAddonCtor ? new FitAddonCtor() : null;
  if (fitAddon) term.loadAddon(fitAddon);
  const Unicode11Ctor = window.Unicode11Addon?.Unicode11Addon ?? window.Unicode11Addon;
  if (Unicode11Ctor) {
    try {
      term.loadAddon(new Unicode11Ctor());
      term.unicode.activeVersion = '11';
    } catch {
      /* unicode11 optional */
    }
  }
  term.open(stageEl);

  const clientId = `cc-${Math.random().toString(36).slice(2, 10)}`;
  let ws = null;
  let seq = 0;
  let retryTimer = null;
  let retryMs = 1000;
  let closed = false;

  const sendResize = () => {
    try {
      fitAddon?.fit();
    } catch {
      /* hidden container */
    }
    if (ws && ws.readyState === WebSocket.OPEN && term.cols > 0 && term.rows > 0) {
      ws.send(JSON.stringify({ t: 'z', c: term.cols, r: term.rows, v: 'desktop' }));
    }
  };

  const sendInput = (data) => {
    if (!data) return;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ t: 'i', d: data, cid: clientId, seq: ++seq }));
      return;
    }
    void fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/input`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ input: data }),
    }).catch(() => {});
  };

  term.onData(sendInput);
  ctrlcBtn?.addEventListener('click', () => sendInput('\x03'));

  async function loadSnapshot() {
    try {
      const r = await fetch(`${base}/api/sessions/${encodeURIComponent(sessionId)}/terminal`);
      if (!r.ok) return false;
      const body = await r.json();
      const d = body?.data;
      if (d?.captureCols && d?.captureRows) {
        try {
          term.resize(d.captureCols, d.captureRows);
        } catch {
          /* ignore */
        }
      }
      if (typeof d?.terminalBuffer === 'string' && d.terminalBuffer.length > 0) {
        term.write(`\x1bc${d.terminalBuffer}`);
      }
      return true;
    } catch {
      return false;
    }
  }

  function connect() {
    if (closed) return;
    clearTimeout(retryTimer);
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      ws = null;
    }
    setStatus('', `Connecting to ${sessionId.slice(0, 8)}…`);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}${base}/ws/sessions/${encodeURIComponent(sessionId)}/terminal?cid=${encodeURIComponent(clientId)}`;
    const sock = new WebSocket(url);
    ws = sock;

    sock.addEventListener('open', async () => {
      retryMs = 1000;
      setStatus('live', `Session ${sessionId.slice(0, 8)}`);
      await loadSnapshot();
      sendResize();
    });

    sock.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.t === 'o' && typeof msg.d === 'string') {
          term.write(msg.d);
        } else if (msg.t === 'zc' && Number.isInteger(msg.c) && Number.isInteger(msg.r)) {
          if (term.cols !== msg.c || term.rows !== msg.r) term.resize(msg.c, msg.r);
        } else if (msg.t === 'collab-locked') {
          setStatus('warn', msg.reason || `Locked by ${msg.driver || 'driver'}`);
        }
      } catch {
        /* ignore malformed frame */
      }
    });

    sock.addEventListener('close', (ev) => {
      if (closed || ws !== sock) return;
      if (ev.code === 4004) {
        setStatus('warn', 'Session ended or unavailable');
        return;
      }
      if (ev.code === 4003) {
        setStatus('warn', 'Access denied');
        return;
      }
      setStatus('warn', `Disconnected — reconnecting…`);
      retryTimer = setTimeout(connect, retryMs);
      retryMs = Math.min(retryMs * 2, 10_000);
    });
  }

  reconnectBtn?.addEventListener('click', () => {
    retryMs = 1000;
    connect();
  });

  const ro = new ResizeObserver(() => sendResize());
  ro.observe(stageEl);
  window.addEventListener('beforeunload', () => {
    closed = true;
    ro.disconnect();
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
  });

  connect();
}
