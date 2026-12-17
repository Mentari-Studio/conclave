/**
 * @fileoverview Unsaved-edits flag (src/web/public/conclavehub/dirty.js): an edit inside a page form
 * marks the page dirty, edits in search boxes, the chat composer or a terminal do not, and a save
 * clears it. The browser flow (prompt on leave, Back, reload) is checked against a live server.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

class FakeElement {
  constructor(private readonly matches: string[]) {}
  closest(selector: string) {
    return selector.split(',').some((s) => this.matches.includes(s.trim())) ? this : null;
  }
}

describe('conclavehub unsaved-edits flag', () => {
  let doc: EventTarget;
  let mod: { isDirty: () => boolean; markSaved: () => void };
  const edit = (type: string, ...matches: string[]) => {
    const e = new Event(type);
    Object.defineProperty(e, 'target', { value: new FakeElement(matches) });
    doc.dispatchEvent(e);
  };

  beforeAll(async () => {
    doc = new EventTarget();
    vi.stubGlobal('document', doc);
    vi.stubGlobal('Element', FakeElement);
    mod = await import('../src/web/public/conclavehub/dirty.js');
  });
  afterAll(() => vi.unstubAllGlobals());

  it('marks an edit in a page form and clears it on save', () => {
    expect(mod.isDirty()).toBe(false);
    edit('input', '.pg-main');
    expect(mod.isDirty()).toBe(true);
    mod.markSaved();
    expect(mod.isDirty()).toBe(false);
    edit('change', '.ws-settings-main');
    expect(mod.isDirty()).toBe(true);
    mod.markSaved();
  });

  it('ignores search boxes, the composer, terminals and fields outside page forms', () => {
    edit('input', '.pg-main', '[type="search"]');
    edit('input', '.pg-main', '.composer');
    edit('input', '.pg-main', '.xterm');
    edit('input', '.pg-nav');
    expect(mod.isDirty()).toBe(false);
  });
});
