/**
 * @fileoverview Server wiring for the reverse-proxy base path (#381): prefixed and
 * unprefixed forms both route, the shell gets the base injected, root-absolute
 * redirects are rebased without double-prefixing, and a WebSocket upgrade under the
 * prefix reaches the terminal route. The pure helpers are covered by
 * test/base-path.test.ts; this boots a real WebServer in test mode.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebServer } from '../src/web/server.js';

describe('reverse-proxy base path: server wiring', () => {
  let server: WebServer;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let app: any;
  beforeAll(async () => {
    server = new WebServer(0, false, true, '127.0.0.1', undefined, false, '/conclavehub');
    await server.start();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    app = (server as any).app;
  });
  afterAll(async () => {
    await server.stop();
  });

  it('routes prefixed, unprefixed and /api/v1 forms', async () => {
    for (const url of ['/conclavehub/api/status', '/api/status', '/conclavehub/api/v1/status']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(JSON.parse(r.body).success).toBe(true);
    }
  });

  it('serves the shell with the base injected at /conclavehub, /conclavehub/ and /conclavehub/session/:id', async () => {
    for (const url of ['/conclavehub', '/conclavehub/', '/conclavehub/session/abc']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.body).toContain('<base href="/conclavehub/">');
      // The root is the ConclaveHub shell (relative URLs under <base>); the classic page keeps its runtime base.
      if (url.includes('/session/')) expect(r.body).toContain('window.__CONCLAVEHUB_BASE__="/conclavehub"');
    }
  });

  it('serves sw.js under the prefix', async () => {
    const r = await app.inject({ method: 'GET', url: '/conclavehub/sw.js' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('javascript');
  });

  it('serves the Safety Net shell on direct navigation, including under the base path', async () => {
    for (const url of ['/safety', '/conclavehub/safety']) {
      const r = await app.inject({ method: 'GET', url });
      expect(r.statusCode, url).toBe(200);
      expect(r.body).toContain('<base href="/conclavehub/">');
      expect(r.body).toContain('conclavehub/app.js');
    }
  });

  it('rebases root-absolute redirects and never double-prefixes', async () => {
    const qr = await app.inject({ method: 'GET', url: '/conclavehub/q/abcdef' });
    expect(qr.statusCode).toBe(302);
    expect(qr.headers.location).toBe('/conclavehub/');
    const wv = await app.inject({ method: 'GET', url: '/conclavehub/webview/somecap' });
    expect(wv.statusCode).toBe(302);
    expect(wv.headers.location).toBe('/conclavehub/webview/somecap/');
  });

  it('serves the Page-not-found shell to an unknown page, also when a service worker forwards it', async () => {
    const html = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    // A direct navigation, and the same navigation re-fetched by sw.js (`Sec-Fetch-Dest: empty`).
    for (const dest of ['document', 'empty']) {
      const r = await app.inject({ method: 'GET', url: '/nope', headers: { accept: html, 'sec-fetch-dest': dest } });
      expect(r.statusCode, dest).toBe(404);
      expect(r.body, dest).toContain('conclavehub/app.js');
    }
    // A script's own fetch of a missing file is not a page: keep the JSON body.
    const asset = await app.inject({
      method: 'GET',
      url: '/nope.js',
      headers: { accept: '*/*', 'sec-fetch-dest': 'empty' },
    });
    expect(asset.statusCode).toBe(404);
    expect(JSON.parse(asset.body).statusCode).toBe(404);
  });

  it('unknown prefixed API path still gets the 404 envelope', async () => {
    const r = await app.inject({ method: 'GET', url: '/conclavehub/api/nope' });
    expect(r.statusCode).toBe(404);
    expect(JSON.parse(r.body).success).toBe(false);
  });

  it('routes a prefixed WebSocket upgrade to the terminal route', async () => {
    const { WebSocket } = await import('ws');
    const close = (path: string) =>
      new Promise<{ code: number; reason: string }>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.boundPort}${path}`, {
          headers: { origin: `http://127.0.0.1:${server.boundPort}` },
        });
        ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() }));
        ws.on('error', (e) => resolve({ code: -1, reason: String(e) }));
      });
    const prefixed = await close('/conclavehub/ws/sessions/nosuch/terminal');
    const bare = await close('/ws/sessions/nosuch/terminal');
    expect(prefixed).toEqual({ code: 4004, reason: 'Session not found' });
    expect(prefixed).toEqual(bare);
  });
});
