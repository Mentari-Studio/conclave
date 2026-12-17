/**
 * @fileoverview SweetAlert-style modal dialogs (`uiAlert`, `uiConfirm`) replacing raw browser
 * `alert()` and `confirm()`. Uses native `<dialog>` top-layer with crisp icons, keyboard support
 * (Escape cancels, Enter confirms), backdrop click handling, and ConclaveHub design tokens.
 */

const ICONS = {
  info: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
  warn: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  danger: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`,
  success: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`,
  question: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  restart: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
};

function openSwal({
  title,
  text,
  tone = 'question',
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  showCancel = true,
}) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = `swal-modal tone-${tone}`;
    dlg.setAttribute('aria-modal', 'true');

    const iconWrap = document.createElement('div');
    iconWrap.className = `swal-icon tone-${tone}`;
    iconWrap.setAttribute('aria-hidden', 'true');
    iconWrap.innerHTML = ICONS[tone] || ICONS.info;

    const h = document.createElement('h2');
    h.className = 'swal-title';
    h.textContent = title;

    const p = document.createElement('p');
    p.className = 'swal-text';
    p.textContent = text;

    const actions = document.createElement('div');
    actions.className = 'swal-actions';

    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      try {
        if (dlg.open) dlg.close();
      } catch {
        /* ignore */
      }
      dlg.remove();
      resolve(val);
    };

    if (showCancel) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn';
      cancelBtn.textContent = cancelText;
      cancelBtn.addEventListener('click', () => finish(false));
      actions.appendChild(cancelBtn);
    }

    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = tone === 'danger' ? 'btn danger-btn' : 'btn primary';
    okBtn.textContent = confirmText;
    okBtn.addEventListener('click', () => finish(true));
    actions.appendChild(okBtn);

    dlg.append(iconWrap, h, p, actions);
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish(false);
    });
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) finish(false);
    });

    document.body.appendChild(dlg);
    dlg.showModal();
    okBtn.focus();
  });
}

function inferTone(message, fallback = 'question') {
  const s = String(message || '').toLowerCase();
  if (/\b(delete|remove|stop every|cannot be undone|emergency stop|erase|destroy)\b/.test(s)) return 'danger';
  if (/\b(leave|unsaved|read-only|archive|restore|revert|go back)\b/.test(s)) return 'warn';
  return fallback;
}

function inferTitle(message, tone, isAlert) {
  if (isAlert) return tone === 'danger' ? 'Action failed' : 'Notice';
  const s = String(message || '').toLowerCase();
  if (s.includes('delete') || s.includes('remove')) return 'Confirm deletion';
  if (s.includes('emergency stop') || s.includes('stop every agent')) return 'Stop all agents?';
  if (s.includes('unsaved')) return 'Leave without saving?';
  if (s.includes('restore') || s.includes('version')) return 'Restore previous version?';
  return 'Are you sure?';
}

/**
 * SweetAlert-style confirmation modal.
 * Accepts either `(message)` or `(message, { title, tone, confirmText, cancelText })`.
 */
export function uiConfirm(message, opts = {}) {
  const tone = opts.tone ?? inferTone(message, 'question');
  const title = opts.title ?? inferTitle(message, tone, false);
  const confirmText =
    opts.confirmText ?? (tone === 'danger' ? 'Yes, proceed' : tone === 'warn' ? 'Continue' : 'Confirm');
  return openSwal({
    title,
    text: String(message ?? ''),
    tone,
    confirmText,
    cancelText: opts.cancelText ?? 'Cancel',
    showCancel: true,
  });
}

/**
 * SweetAlert-style alert modal.
 * Accepts either `(message)` or `(message, { title, tone, confirmText })`.
 */
export function uiAlert(message, opts = {}) {
  const tone = opts.tone ?? inferTone(message, 'info');
  const title = opts.title ?? inferTitle(message, tone, true);
  return openSwal({
    title,
    text: String(message ?? ''),
    tone,
    confirmText: opts.confirmText ?? 'OK',
    showCancel: false,
  });
}

/**
 * Live progress dialog for blocking lifecycle operations (such as server restart & reconnect).
 * Returns a controller to update text, icon/tone, action buttons, or close the dialog.
 */
export function uiProgress({ title = 'Working…', text = '', tone = 'info', icon = 'restart', spinning = true } = {}) {
  const dlg = document.createElement('dialog');
  dlg.className = `swal-modal tone-${tone}`;
  dlg.setAttribute('aria-modal', 'true');
  dlg.setAttribute('aria-live', 'polite');

  const iconWrap = document.createElement('div');
  iconWrap.className = `swal-icon tone-${tone}${spinning ? ' spinning' : ''}`;
  iconWrap.setAttribute('aria-hidden', 'true');
  iconWrap.innerHTML = ICONS[icon] || ICONS[tone] || ICONS.info;

  const h = document.createElement('h2');
  h.className = 'swal-title';
  h.textContent = title;

  const p = document.createElement('p');
  p.className = 'swal-text';
  p.textContent = text;

  const actions = document.createElement('div');
  actions.className = 'swal-actions';
  actions.hidden = true;

  let dismissible = false;
  dlg.addEventListener('cancel', (e) => {
    if (!dismissible) e.preventDefault();
  });

  dlg.append(iconWrap, h, p, actions);
  document.body.appendChild(dlg);
  dlg.showModal();

  const close = () => {
    try {
      if (dlg.open) dlg.close();
    } catch {
      /* ignore */
    }
    dlg.remove();
  };

  return {
    setTitle(nextTitle) {
      h.textContent = String(nextTitle ?? '');
    },
    setText(nextText) {
      p.textContent = String(nextText ?? '');
    },
    setState({ title: nextTitle, text: nextText, tone: nextTone, icon: nextIcon, spinning: nextSpinning } = {}) {
      if (nextTitle !== undefined) h.textContent = String(nextTitle);
      if (nextText !== undefined) p.textContent = String(nextText);
      if (nextTone !== undefined) {
        dlg.className = `swal-modal tone-${nextTone}`;
        iconWrap.className = `swal-icon tone-${nextTone}${nextSpinning ? ' spinning' : ''}`;
      } else if (nextSpinning !== undefined) {
        iconWrap.classList.toggle('spinning', Boolean(nextSpinning));
      }
      if (nextIcon !== undefined) {
        iconWrap.innerHTML = ICONS[nextIcon] || ICONS[nextTone || tone] || ICONS.info;
      }
    },
    setActions(buttons = []) {
      actions.innerHTML = '';
      dismissible = buttons.length > 0;
      actions.hidden = buttons.length === 0;
      for (const b of buttons) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = b.primary ? 'btn primary' : 'btn';
        btn.textContent = b.label;
        btn.addEventListener('click', () => b.onClick?.(close));
        actions.appendChild(btn);
      }
    },
    close,
  };
}
