/**
 * @fileoverview Custom emoji (Mattermost parity Phase 4): the server's list, kept here for the whole page, and how
 * one is drawn. `:name:` in text and as a reaction key. `useCustomEmoji()` re-renders a component when the list changes.
 */

import { html, useEffect, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { BASE } from './router.js';

export const CUSTOM_NAME = /^[a-z0-9_-]{1,32}$/;
const KEY = /^:([a-z0-9_-]{1,32}):$/;
const IN_TEXT = /:([a-z0-9_-]{1,32}):/;

let names = new Set();
let loading = null;
const subs = new Set();

/** Fetches the list (once, unless `force`), then tells every subscriber. */
export function loadCustomEmoji(force = false) {
  if (loading && !force) return loading;
  loading = fetch('api/emoji', { credentials: 'same-origin', headers: { 'x-conclave-login': '1' } })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => {
      if (j?.data) names = new Set(j.data.map((e) => e.name));
      subs.forEach((f) => f(names));
      return j?.data ?? [];
    })
    .catch(() => []);
  return loading;
}

export function useCustomEmoji() {
  const [, set] = useState(names);
  useEffect(() => {
    subs.add(set);
    loadCustomEmoji();
    return () => subs.delete(set);
  }, []);
  return names;
}

export const customNames = () => names;
export const customUrl = (name) => `${BASE}api/emoji/${encodeURIComponent(name)}`;

/** `:name:` of a custom emoji that exists, else null. */
export function customOf(key) {
  const m = KEY.exec(key);
  return m && names.has(m[1]) ? m[1] : null;
}

export const customImg = (name) =>
  html`<img class="emoji-custom" src=${customUrl(name)} alt=${':' + name + ':'} title=${':' + name + ':'} />`;

/** A reaction or a picked emoji: the image for a custom one, else the text itself. */
export const emojiFace = (e) => {
  const n = customOf(e);
  return n ? customImg(n) : e;
};

/** Plain text with every known `:name:` drawn as its image (unknown names stay as written). */
export function withCustomEmoji(text) {
  if (!names.size || !text.includes(':')) return text;
  const parts = text.split(new RegExp(IN_TEXT.source, 'g'));
  if (parts.length === 1) return text;
  return parts.map((p, i) => (i % 2 === 0 ? p : names.has(p) ? customImg(p) : `:${p}:`));
}

/** Names that start with (then contain) `q`, best first. */
export function searchCustom(q, limit = 40) {
  const s = q.trim().toLowerCase().replace(/^:|:$/g, '');
  const all = [...names].sort();
  if (!s) return all.slice(0, limit);
  return [...all.filter((n) => n.startsWith(s)), ...all.filter((n) => !n.startsWith(s) && n.includes(s))].slice(
    0,
    limit
  );
}
