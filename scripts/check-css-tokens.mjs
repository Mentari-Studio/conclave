#!/usr/bin/env node
// Every colour in the workspace UI comes from src/web/public/ui/tokens.css. This refuses a raw hex
// colour in any other stylesheet of that UI, so a new rule cannot drift from the palette again.
// Scope: ui/ (minus tokens.css and vendor/) and conclave/ must hold none. The terminal dashboard
// (styles.css, mobile.css) is mid-migration: its skin palettes are literal by design, so it is held
// to a ratchet instead. Its count may only fall; lower RATCHET when a migration removes some.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = join(repoRoot, 'src/web/public');
const ROOTS = ['ui', 'conclave'];
const SKIP = new Set(['ui/tokens.css']);
const RATCHET = { 'styles.css': 729, 'mobile.css': 95 };

function cssFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'vendor' ? [] : cssFiles(p);
    return e.name.endsWith('.css') ? [p] : [];
  });
}

function rawColours(file) {
  const found = [];
  // Blank out comments, keeping line breaks so line numbers stay right.
  const text = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/#[0-9a-fA-F]{3,8}(?![\w-])/g)) {
      // A colour is a value, so a colon comes before it on its line; an id selector has none.
      if (/:/.test(line.slice(0, m.index))) found.push(`${i + 1}: ${m[0]}`);
    }
  });
  return found;
}

const failures = [];
for (const root of ROOTS) {
  for (const file of cssFiles(join(publicRoot, root))) {
    const rel = relative(publicRoot, file);
    if (SKIP.has(rel)) continue;
    for (const hit of rawColours(file)) failures.push(`${rel}:${hit} (use a var(--ui-…) token from ui/tokens.css)`);
  }
}
for (const [rel, max] of Object.entries(RATCHET)) {
  const n = rawColours(join(publicRoot, rel)).length;
  if (n > max) failures.push(`${rel}: ${n} raw colours, was ${max}. Use a token (ui/tokens.css) or a skin variable.`);
  else if (n < max) console.log(`${rel}: ${n} raw colours (ratchet ${max}): lower RATCHET in this script to ${n}.`);
}

if (failures.length) {
  console.error(`Raw colours outside ui/tokens.css:\n${failures.join('\n')}`);
  process.exit(1);
}
console.log('check:css-tokens: every colour comes from ui/tokens.css');
