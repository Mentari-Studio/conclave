/**
 * @fileoverview Unit tests for the pure reverse-proxy base-path helpers
 * (src/config/base-path.ts). These back the server ingress strip (rewriteUrl),
 * the egress Location rewrite (onSend), and the frontend route builder, so their
 * correctness is what makes a sub-path mount work end to end.
 */
import { describe, it, expect } from 'vitest';
import {
  normalizeBasePath,
  isValidBasePath,
  assertValidBasePath,
  joinBasePath,
  stripBasePath,
} from '../src/config/base-path.js';

describe('normalizeBasePath', () => {
  it('treats root / and empty as no prefix', () => {
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('')).toBe('');
    expect(normalizeBasePath(undefined)).toBe('');
    expect(normalizeBasePath(null)).toBe('');
    expect(normalizeBasePath('   ')).toBe('');
  });

  it('adds a leading slash and drops trailing slashes', () => {
    expect(normalizeBasePath('conclavehub')).toBe('/conclavehub');
    expect(normalizeBasePath('/conclavehub')).toBe('/conclavehub');
    expect(normalizeBasePath('/conclavehub/')).toBe('/conclavehub');
    expect(normalizeBasePath('conclavehub///')).toBe('/conclavehub');
  });

  it('collapses duplicate slashes and keeps nested segments', () => {
    expect(normalizeBasePath('//a//b//')).toBe('/a/b');
    expect(normalizeBasePath('/tools/conclavehub')).toBe('/tools/conclavehub');
  });
});

describe('isValidBasePath / assertValidBasePath', () => {
  it('accepts root and well-formed segments', () => {
    expect(isValidBasePath('')).toBe(true);
    expect(isValidBasePath('/conclavehub')).toBe(true);
    expect(isValidBasePath('/tools/conclavehub-2')).toBe(true);
    expect(isValidBasePath('/a_b.c~d')).toBe(true);
  });

  it('rejects segments with unsafe characters', () => {
    expect(isValidBasePath('/a b')).toBe(false);
    expect(isValidBasePath('/a?b')).toBe(false);
    expect(isValidBasePath('/a#b')).toBe(false);
    expect(isValidBasePath('/a%2f')).toBe(false);
  });

  it('assertValidBasePath normalizes valid input and throws on bad', () => {
    expect(assertValidBasePath('/conclavehub/')).toBe('/conclavehub');
    expect(assertValidBasePath('/')).toBe('');
    expect(() => assertValidBasePath('/a b')).toThrow(/Invalid --base-url/);
    expect(() => assertValidBasePath('?x')).toThrow(/Invalid --base-url/);
  });
});

describe('joinBasePath (frontend/egress route builder)', () => {
  it('is a no-op at root', () => {
    expect(joinBasePath('', '/api/x')).toBe('/api/x');
    expect(joinBasePath('', '/')).toBe('/');
  });

  it('prefixes root-absolute app paths', () => {
    expect(joinBasePath('/conclavehub', '/api/x')).toBe('/conclavehub/api/x');
    expect(joinBasePath('/conclavehub', '/')).toBe('/conclavehub/');
    expect(joinBasePath('/conclavehub', '/ws/sessions/1/terminal')).toBe('/conclavehub/ws/sessions/1/terminal');
  });

  it('leaves absolute, protocol-relative, and relative URLs alone', () => {
    expect(joinBasePath('/conclavehub', 'https://x/y')).toBe('https://x/y');
    expect(joinBasePath('/conclavehub', 'ws://x/y')).toBe('ws://x/y');
    expect(joinBasePath('/conclavehub', '//host/y')).toBe('//host/y');
    expect(joinBasePath('/conclavehub', 'app.js')).toBe('app.js');
    expect(joinBasePath('/conclavehub', '#frag')).toBe('#frag');
    expect(joinBasePath('/conclavehub', 'data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
  });

  it('is idempotent — never double-prefixes', () => {
    expect(joinBasePath('/conclavehub', '/conclavehub/api/x')).toBe('/conclavehub/api/x');
    expect(joinBasePath('/conclavehub', '/conclavehub')).toBe('/conclavehub');
    expect(joinBasePath('/conclavehub', '/conclavehub?y=1')).toBe('/conclavehub?y=1');
  });

  it('does not treat a same-named sibling path as already-prefixed', () => {
    // /conclavehub-docs must NOT be mistaken for the /conclavehub mount.
    expect(joinBasePath('/conclavehub', '/conclavehub-docs/x')).toBe('/conclavehub/conclavehub-docs/x');
  });
});

describe('stripBasePath (server ingress)', () => {
  it('is a no-op at root', () => {
    expect(stripBasePath('', '/api/x')).toBe('/api/x');
  });

  it('strips the prefix from proxied requests', () => {
    expect(stripBasePath('/conclavehub', '/conclavehub/api/x')).toBe('/api/x');
    expect(stripBasePath('/conclavehub', '/conclavehub')).toBe('/');
    expect(stripBasePath('/conclavehub', '/conclavehub/')).toBe('/');
    expect(stripBasePath('/conclavehub', '/conclavehub?y=1')).toBe('/?y=1');
  });

  it('leaves un-prefixed requests unchanged (direct-to-port: hooks, health, docker bridge)', () => {
    expect(stripBasePath('/conclavehub', '/api/x')).toBe('/api/x');
    expect(stripBasePath('/conclavehub', '/api/hook-event')).toBe('/api/hook-event');
    // A same-named sibling is not the mount.
    expect(stripBasePath('/conclavehub', '/conclavehub-docs/x')).toBe('/conclavehub-docs/x');
  });

  it('round-trips with joinBasePath', () => {
    const base = '/tools/conclavehub';
    for (const p of ['/', '/api/x', '/ws/y', '/session/abc']) {
      expect(stripBasePath(base, joinBasePath(base, p))).toBe(p);
    }
  });
});
