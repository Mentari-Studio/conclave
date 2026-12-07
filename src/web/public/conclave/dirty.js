/**
 * @fileoverview Unsaved edits on the current page. Typing or changing a field in a page's form
 * marks it dirty; a save clears it (markSaved, called by usePageAction and the pages' own saves).
 * router.js asks before leaving a dirty page; closing or reloading the tab asks too.
 * Nothing here touches the DOM unless it exists: unit tests load the UI modules in Node.
 * shortcut: one flag per page, not per form: a successful instant toggle also clears edits
 * typed elsewhere on the page. Upgrade to per-form tracking if that proves confusing.
 */
const FORM_AREAS = '.pg-main, .ws-settings-main';
const NOT_EDITS = '.xterm, .composer, [type="search"], [data-no-dirty]';
let dirty = false;

export const isDirty = () => dirty;
export function markSaved() {
  dirty = false;
}
function onEdit(e) {
  const t = e.target;
  if (t instanceof Element && t.closest(FORM_AREAS) && !t.closest(NOT_EDITS)) dirty = true;
}
globalThis.document?.addEventListener?.('input', onEdit, true);
globalThis.document?.addEventListener?.('change', onEdit, true);
globalThis.window?.addEventListener?.('beforeunload', (e) => {
  if (!dirty) return;
  e.preventDefault();
  e.returnValue = '';
});
