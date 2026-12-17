import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { ActionDot } from './action-dot.js';
import { api } from './api.js';
import { BASE, link } from './router.js';
import { LoadStatus, PageHead } from './page-controls.js';

function ShieldIcon({ size = 14 }) {
  return html`<svg
    width=${size}
    height=${size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>`;
}

/**
 * Compact status control in GlobalHeader (.g-head) matching .ws-search / .g-icon chrome styling.
 */
export function SafetyNetPill() {
  const [state, setState] = useState({ loading: true, active: true, count: 0 });

  useEffect(() => {
    let live = true;
    const check = () => {
      api('api/security/status')
        .then((r) => {
          if (!live || !r.ok || !r.json?.data) return;
          const d = r.json.data;
          setState({
            loading: false,
            active: Boolean(d.active),
            count: d.health?.wrappers?.length ?? 0,
          });
        })
        .catch(() => {
          if (live) setState((prev) => ({ ...prev, loading: false }));
        });
    };
    check();
    const timer = setInterval(check, 60_000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);

  const cls = state.loading ? 'g-safety' : state.active ? 'g-safety is-active' : 'g-safety is-warn';
  const label = state.loading ? 'Safety Net' : state.active ? 'Safety Net' : 'Safety Check';
  const title = state.active
    ? `Safety Net active (${state.count} CLI wrappers verified, fail-closed startup gate ON)`
    : 'Safety Net needs attention — click to inspect and repair';

  return html`<a class=${cls} href=${BASE + 'safety'} onClick=${link('/safety')} title=${title} aria-label=${title}>
    ${!state.loading && !state.active
      ? html`<${ActionDot} />`
      : html`<span class="g-safety-dot" aria-hidden="true"></span>`}
    <${ShieldIcon} size=${14} />
    <span class="g-safety-label">${label}</span>
  </a>`;
}

/** Native ConclaveHub `/safety` page using standard `.page.wide`, `.pg-head`, `.pg-box`, `.btn`, `.badge`. */
export function SafetyNetPage() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [pattern, setPattern] = useState('');
  const [reason, setReason] = useState('');
  const [isRegex, setIsRegex] = useState(false);

  async function load(deep = false) {
    setBusy(deep ? 'Running deep scan…' : 'Checking Safety Net…');
    setErr('');
    try {
      const r = await api(`api/security/status${deep ? '?deep=1' : ''}`);
      if (!r.ok || !r.json?.data) throw new Error(r.json?.error?.message || 'Could not load Safety Net status.');
      setData(r.json.data);
    } catch (e) {
      setErr(e.message || 'Could not load Safety Net status.');
    } finally {
      setBusy('');
    }
  }

  async function repair() {
    setBusy('Verifying & repairing Safety Net…');
    setErr('');
    try {
      const r = await api('api/security/repair', { method: 'POST', body: {} });
      if (!r.ok || !r.json?.data) throw new Error(r.json?.error?.message || 'Repair failed.');
      setData(r.json.data);
    } catch (e) {
      setErr(e.message || 'Repair failed.');
    } finally {
      setBusy('');
    }
  }

  async function addRule(e) {
    e.preventDefault();
    if (!pattern.trim()) return;
    setBusy('Adding custom rule across all CLI agents…');
    setErr('');
    try {
      const r = await api('api/security/rules', {
        method: 'POST',
        body: { pattern: pattern.trim(), reason: reason.trim(), isRegex },
      });
      if (!r.ok || !r.json?.data) throw new Error(r.json?.error?.message || 'Could not add rule.');
      setData(r.json.data);
      setPattern('');
      setReason('');
      setIsRegex(false);
    } catch (ex) {
      setErr(ex.message || 'Could not add rule.');
    } finally {
      setBusy('');
    }
  }

  async function removeRule(id) {
    setBusy('Removing custom rule…');
    setErr('');
    try {
      const r = await api(`api/security/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!r.ok || !r.json?.data) throw new Error(r.json?.error?.message || 'Could not remove rule.');
      setData(r.json.data);
    } catch (ex) {
      setErr(ex.message || 'Could not remove rule.');
    } finally {
      setBusy('');
    }
  }

  useEffect(() => {
    load(false);
  }, []);

  const active = Boolean(data?.active);
  const wrappers = data?.health?.wrappers ?? [];
  const findings = data?.audit?.findings ?? [];
  const customRules = data?.customBlocklist ?? [];

  return html`<main class="page wide safety-page">
    <${PageHead}
      title="Safety Net"
      lead="Automatic fail-closed protection across every CLI agent — Claude, Codex, Gemini, OpenCode, Copilot, Antigravity, and more."
    >
      <div class="pg-actions" role="group" aria-label="Safety Net actions">
        <button class="btn" type="button" disabled=${Boolean(busy)} onClick=${() => load(true)}>
          Run deep scan
        </button>
        <button class="btn primary" type="button" disabled=${Boolean(busy)} onClick=${repair}>
          Verify & repair
        </button>
      </div>
    </${PageHead}>

    ${busy && html`<p class="hint" role="status">${busy}</p>`}
    <${LoadStatus} error=${err} />

    ${
      data &&
      html`<div class="stack">
        <section class=${`pg-box safety-banner ${active ? 'is-active' : 'is-warn'}`} aria-live="polite">
          <div class="safety-banner-row">
            <div class="safety-banner-title">
              <${ShieldIcon} size=${18} />
              <strong>
                ${active
                  ? 'Safety Net is active — your workspace and production systems are protected.'
                  : 'Safety Net needs attention — some guards failed verification.'}
              </strong>
            </div>
            <span class=${`badge ${active ? 'good' : 'warn'}`}>
              ${active ? `${wrappers.length} CLI guards verified` : 'Action needed'}
            </span>
          </div>
          <p class="meta">
            ${active
              ? 'Fail-closed startup doctor is ON: if any wrapper is missing or damaged, ConclaveHub refuses to launch the CLI unprotected.'
              : data.health?.error || 'Click "Verify & repair" to restore all Safety Net wrappers immediately.'}
          </p>
        </section>

        <section class="safety-section">
          <h2 class="safety-heading">Active protection layers</h2>
          <div class="safety-grid">
            ${(data.protections ?? []).map(
              (p) =>
                html`<article class="pg-box safety-item" key=${p.id}>
                  <div class="safety-item-head">
                    <strong>${p.label}</strong>
                    <span class=${`badge ${p.active ? 'good' : 'warn'}`}>${p.active ? 'Active' : 'Check'}</span>
                  </div>
                  <p class="meta">${p.detail}</p>
                </article>`
            )}
          </div>
        </section>

        <section class="safety-section">
          <h2 class="safety-heading">Doctor & audit findings (${data.audit?.deep ? 'Deep scan' : 'Standard'})</h2>
          ${findings.length === 0
            ? html`<div class="pg-box safety-ok">
                <strong>All checks passed.</strong> No critical, high, or medium findings detected.
              </div>`
            : html`<div class="pg-grid-2 fill-last">
                ${findings.map(
                  (f) =>
                    html`<div class="pg-box safety-finding" key=${`${f.id}:${f.message}`}>
                      <div class="safety-item-head">
                        <strong>${f.id}</strong>
                        <span class=${`badge ${f.severity === 'critical' || f.severity === 'high' ? 'bad' : 'warn'}`}>
                          ${f.severity}
                        </span>
                      </div>
                      <p class="meta">${f.message}</p>
                      ${f.remediation && html`<p class="meta"><strong>Fix:</strong> ${f.remediation}</p>`}
                    </div>`
                )}
              </div>`}
        </section>

        <section class="safety-section">
          <h2 class="safety-heading">Custom blocked commands (all CLI agents)</h2>
          <form class="pg-box safety-rule-form" onSubmit=${addRule}>
            <div class="safety-rule-fields">
              <label class="field">
                <span>Command or pattern</span>
                <input
                  type="text"
                  value=${pattern}
                  placeholder="e.g. helm uninstall, rsync --delete, stripe delete"
                  onInput=${(e) => setPattern(e.currentTarget.value)}
                  disabled=${Boolean(busy)}
                  required
                />
              </label>
              <label class="field">
                <span>Reason (optional)</span>
                <input
                  type="text"
                  value=${reason}
                  placeholder="e.g. Protect production releases"
                  onInput=${(e) => setReason(e.currentTarget.value)}
                  disabled=${Boolean(busy)}
                />
              </label>
            </div>
            <div class="safety-rule-bar">
              <label class="safety-check">
                <input
                  type="checkbox"
                  checked=${isRegex}
                  onChange=${(e) => setIsRegex(e.currentTarget.checked)}
                  disabled=${Boolean(busy)}
                />
                <span>Treat as regex</span>
              </label>
              <button class="btn primary" type="submit" disabled=${Boolean(busy) || !pattern.trim()}>
                Add blocked command
              </button>
            </div>
          </form>
          ${customRules.length > 0 &&
          html`<div class="stack safety-rules-list">
            ${customRules.map(
              (r) =>
                html`<div class="pg-box safety-rule-row" key=${r.id}>
                  <div>
                    <code class="mono">${r.pattern}</code>
                    ${r.isRegex && html` <span class="badge">regex</span>`}
                    ${r.reason && html`<p class="meta">${r.reason}</p>`}
                  </div>
                  <button
                    class="btn small danger"
                    type="button"
                    disabled=${Boolean(busy)}
                    onClick=${() => removeRule(r.id)}
                  >
                    Remove
                  </button>
                </div>`
            )}
          </div>`}
        </section>
      </div>`
    }
  </main>`;
}
