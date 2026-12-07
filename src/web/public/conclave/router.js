/** @fileoverview Conclave client router: paths relative to <base href>, history API, link handler. */

import { isDirty, markSaved } from './dirty.js';
export { markSaved };

export const BASE = new URL(document.baseURI).pathname; // always ends with '/'

/** App path ('/login') from the address bar, without the mount prefix. */
export function currentPath() {
  const p = location.pathname;
  return p.startsWith(BASE) ? '/' + p.slice(BASE.length) : p;
}

let rerender = () => {};
/** App sets this to its own re-render. */
export function onNavigate(fn) {
  rerender = fn;
}

let here = globalThis.location?.href ?? '';

function mayLeave() {
  if (isDirty() && !confirm('You have unsaved changes. Leave this page and lose them?')) return false;
  markSaved();
  return true;
}

export function navigate(path, replace = false) {
  const url = BASE + path.replace(/^\//, '');
  // A replace is a redirect the app makes on its own (after a save, a login), never a user leaving.
  if (!replace && !mayLeave()) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  here = location.href;
  rerender();
}
window.addEventListener('popstate', () => {
  // The browser has already moved: put the page back when the user chooses to stay.
  if (!mayLeave()) return history.pushState(null, '', here);
  here = location.href;
  rerender();
});

/** onClick for an in-app <a>: keeps ctrl/cmd-click as a new tab. */
export function link(path) {
  return (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };
}
