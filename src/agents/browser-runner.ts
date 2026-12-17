/**
 * @fileoverview Headless Chromium (Playwright/CDP) browser runner for agent MCP tools
 * and Design Mode cropped element screenshots.
 *
 * Lazy-imports `playwright` so installs without Chromium boot cleanly and report a clear
 * hint only when invoked. Every URL passes SSRF/egress policy checks before navigation.
 */
import { AgentStoreError } from './agent-store.js';
import { blockedWebviewHostReason } from '../web/webview-egress-policy.js';

interface PlaywrightPage {
  goto(url: string, opts?: { waitUntil?: string; timeout?: number }): Promise<{ status?: () => number } | null>;
  title(): Promise<string>;
  url(): string;
  click(selector: string, opts?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string, opts?: { timeout?: number }): Promise<void>;
  press(selector: string, key: string, opts?: { timeout?: number }): Promise<void>;
  evaluate<T>(fn: string | ((...args: unknown[]) => T), ...args: unknown[]): Promise<T>;
  locator(selector: string): {
    first(): { screenshot(opts?: { type?: 'png'; timeout?: number }): Promise<Buffer> };
  };
  screenshot(opts?: {
    type?: 'png';
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number };
    timeout?: number;
  }): Promise<Buffer>;
  route?(
    url: string,
    handler: (route: {
      request(): { url(): string };
      abort(errorCode?: string): Promise<void>;
      continue(): Promise<void>;
    }) => Promise<void> | void
  ): Promise<unknown>;
  close(): Promise<void>;
  isClosed(): boolean;
}

interface PlaywrightBrowser {
  newContext(opts?: { viewport?: { width: number; height: number } }): Promise<{
    newPage(): Promise<PlaywrightPage>;
    close(): Promise<void>;
  }>;
  close(): Promise<void>;
  isConnected(): boolean;
}

interface SessionEntry {
  page: PlaywrightPage;
  closeContext: () => Promise<void>;
  lastUsedAt: number;
}

const MAX_SESSIONS = 8;
const IDLE_TTL_MS = 5 * 60_000;
const MAX_SNAPSHOT_CHARS = 12_000;
const MAX_EVAL_CHARS = 8_000;

let sharedBrowser: PlaywrightBrowser | undefined;
const sessions = new Map<string, SessionEntry>();
let sweepTimer: ReturnType<typeof setInterval> | undefined;

function assertAllowedBrowserUrl(rawUrl: string, allowLoopback = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AgentStoreError('Invalid URL', 'invalid');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AgentStoreError('Only http(s) URLs are allowed in browser tools', 'invalid');
  }
  if (process.env.CONCLAVEHUB_BROWSER_ALLOW_PRIVATE === '1') return parsed;
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (allowLoopback && isLoopback) return parsed;
  const blocked = blockedWebviewHostReason(host);
  if (blocked) {
    throw new AgentStoreError(`Browser navigation blocked by egress policy: ${blocked}`, 'forbidden');
  }
  return parsed;
}

async function getBrowser(): Promise<PlaywrightBrowser> {
  if (sharedBrowser?.isConnected()) return sharedBrowser;
  let pw: { chromium?: { launch(opts?: Record<string, unknown>): Promise<PlaywrightBrowser> } };
  try {
    pw = (await import('playwright')) as unknown as typeof pw;
  } catch {
    throw new AgentStoreError(
      'Playwright Chromium is not installed. Run `npx playwright install chromium` to enable browser tools.',
      'refused'
    );
  }
  if (!pw?.chromium) {
    throw new AgentStoreError('Playwright chromium launcher is unavailable.', 'refused');
  }
  sharedBrowser = await pw.chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  if (!sweepTimer) {
    sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const [k, entry] of sessions) {
        if (now - entry.lastUsedAt > IDLE_TTL_MS) {
          sessions.delete(k);
          void entry.closeContext().catch(() => {});
        }
      }
    }, 60_000);
    sweepTimer.unref?.();
  }
  return sharedBrowser;
}

async function getOrCreatePage(sessionKey: string, allowLoopback = false): Promise<PlaywrightPage> {
  const existing = sessions.get(sessionKey);
  if (existing && !existing.page.isClosed()) {
    existing.lastUsedAt = Date.now();
    return existing.page;
  }
  if (sessions.size >= MAX_SESSIONS) {
    let oldestKey: string | undefined;
    let oldestAt = Infinity;
    for (const [k, v] of sessions) {
      if (v.lastUsedAt < oldestAt) {
        oldestAt = v.lastUsedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      const victim = sessions.get(oldestKey);
      sessions.delete(oldestKey);
      await victim?.closeContext().catch(() => {});
    }
  }
  const browser = await getBrowser();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  if (typeof page.route === 'function') {
    await page.route('**/*', async (route) => {
      const reqUrl = route.request().url();
      if (reqUrl.startsWith('http://') || reqUrl.startsWith('https://')) {
        try {
          assertAllowedBrowserUrl(reqUrl, allowLoopback);
        } catch {
          await route.abort('blockedbyclient');
          return;
        }
      }
      await route.continue();
    });
  }
  sessions.set(sessionKey, { page, closeContext: () => ctx.close(), lastUsedAt: Date.now() });
  return page;
}

export async function browserNavigate(
  sessionKey: string,
  rawUrl: string,
  opts?: { allowLoopback?: boolean }
): Promise<{ url: string; title: string; status: number }> {
  const target = assertAllowedBrowserUrl(rawUrl, opts?.allowLoopback ?? false);
  const page = await getOrCreatePage(sessionKey);
  const res = await page.goto(target.toString(), { waitUntil: 'domcontentloaded', timeout: 25_000 });
  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    status: res?.status?.() ?? 200,
  };
}

export async function browserSnapshot(sessionKey: string): Promise<{
  url: string;
  title: string;
  text: string;
  interactive: Array<{ tag: string; role: string; text: string; selector: string }>;
}> {
  const page = await getOrCreatePage(sessionKey);
  const data = (await page.evaluate(`(() => {
    const cssPath = (el) => {
      if (el.id) return '#' + el.id;
      const parts = [];
      let cur = el;
      for (let i = 0; cur && cur.nodeType === 1 && i < 4; i++) {
        let p = cur.tagName.toLowerCase();
        const cls = typeof cur.className === 'string' ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
        if (cls.length) p += '.' + cls.join('.');
        parts.unshift(p);
        cur = cur.parentElement;
      }
      return parts.join(' > ');
    };
    const interactive = Array.from(document.querySelectorAll('a,button,input,textarea,select,[role="button"]'))
      .slice(0, 60)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || el.getAttribute('type') || '',
        text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || '').trim().slice(0, 100),
        selector: cssPath(el),
      }));
    const text = (document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, ${MAX_SNAPSHOT_CHARS});
    return { text, interactive };
  })()`)) as {
    text: string;
    interactive: Array<{ tag: string; role: string; text: string; selector: string }>;
  };
  return {
    url: page.url(),
    title: await page.title().catch(() => ''),
    text: data.text,
    interactive: data.interactive,
  };
}

export async function browserClick(sessionKey: string, selector: string): Promise<{ url: string; title: string }> {
  const page = await getOrCreatePage(sessionKey);
  await page.click(selector, { timeout: 10_000 });
  return { url: page.url(), title: await page.title().catch(() => '') };
}

export async function browserType(
  sessionKey: string,
  selector: string,
  text: string,
  submit = false
): Promise<{ typed: boolean; url: string }> {
  const page = await getOrCreatePage(sessionKey);
  await page.fill(selector, text, { timeout: 10_000 });
  if (submit) await page.press(selector, 'Enter', { timeout: 5_000 });
  return { typed: true, url: page.url() };
}

export async function browserScreenshot(
  sessionKey: string,
  opts?: {
    url?: string;
    allowLoopback?: boolean;
    selector?: string;
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number };
  }
): Promise<{ base64: string; bytes: number; mime: 'image/png'; url: string }> {
  if (opts?.url) await browserNavigate(sessionKey, opts.url, { allowLoopback: opts.allowLoopback });
  const page = await getOrCreatePage(sessionKey);
  let buf: Buffer;
  if (opts?.selector) {
    buf = await page.locator(opts.selector).first().screenshot({ type: 'png', timeout: 10_000 });
  } else if (opts?.clip && opts.clip.width > 0 && opts.clip.height > 0) {
    buf = await page.screenshot({ type: 'png', clip: opts.clip, timeout: 10_000 });
  } else {
    buf = await page.screenshot({ type: 'png', fullPage: !!opts?.fullPage, timeout: 10_000 });
  }
  return { base64: buf.toString('base64'), bytes: buf.length, mime: 'image/png', url: page.url() };
}

export async function browserEval(sessionKey: string, expression: string): Promise<{ result: string }> {
  const page = await getOrCreatePage(sessionKey);
  const raw = await page.evaluate(`(() => { return (${expression}); })()`);
  const serialized = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null);
  return { result: String(serialized).slice(0, MAX_EVAL_CHARS) };
}

export async function closeBrowserSession(sessionKey: string): Promise<boolean> {
  const entry = sessions.get(sessionKey);
  if (!entry) return false;
  sessions.delete(sessionKey);
  await entry.closeContext().catch(() => {});
  return true;
}

export async function closeAllBrowserSessions(): Promise<void> {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = undefined;
  }
  for (const [, entry] of sessions) await entry.closeContext().catch(() => {});
  sessions.clear();
  if (sharedBrowser) {
    await sharedBrowser.close().catch(() => {});
    sharedBrowser = undefined;
  }
}
