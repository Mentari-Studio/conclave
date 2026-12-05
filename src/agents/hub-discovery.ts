/**
 * @fileoverview Hub auto-discovery for member pairing: given a bare IP, hostname, or URL
 * (with an optional custom port), probes Conclave's default ports (3155, 3000, 443, 80)
 * and confirms a live Conclave hub is listening before pairing or migrating.
 */
import { DEFAULT_WEB_PORT } from '../config/instance.js';

export interface HubDiscoveryResult {
  found: boolean;
  hubUrl?: string;
  tokenValid?: boolean;
  tried: string[];
  hint?: string;
}

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

function isLocalOrIp(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === 'localhost' ||
    h.endsWith('.local') ||
    h.endsWith('.lan') ||
    h.endsWith('.ts.net') ||
    IPV4_RE.test(h) ||
    h.startsWith('[')
  );
}

/** Builds ordered candidate base URLs from a user-entered address and optional custom port. */
export function buildHubCandidates(rawAddress: string, rawPort?: string | number | null): string[] {
  const trimmed = String(rawAddress || '')
    .trim()
    .replace(/\/+$/, '');
  if (!trimmed) return [];

  const portNum =
    rawPort !== undefined && rawPort !== null && String(rawPort).trim() !== ''
      ? Number(String(rawPort).trim())
      : undefined;
  const customPort = portNum && Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : undefined;

  const hasScheme = /^https?:\/\//i.test(trimmed);
  if (hasScheme) {
    try {
      const u = new URL(trimmed);
      if (customPort && !u.port) {
        u.port = String(customPort);
        return [u.origin];
      }
      if (u.port) return [u.origin];
      // Full URL without explicit port: try exact origin first, then default Conclave port
      return Array.from(new Set([u.origin, `${u.protocol}//${u.hostname}:${DEFAULT_WEB_PORT}`]));
    } catch {
      return [];
    }
  }

  // Strip any accidental trailing path
  const hostPort = trimmed.split('/')[0];
  // Check if host:port was entered directly (ignore bare IPv6 without brackets)
  const colonIdx = hostPort.lastIndexOf(':');
  const hasExplicitPort = colonIdx > 0 && /^\d{1,5}$/.test(hostPort.slice(colonIdx + 1)) && !hostPort.includes(']:');
  if (hasExplicitPort) {
    const host = hostPort.slice(0, colonIdx);
    const p = hostPort.slice(colonIdx + 1);
    return isLocalOrIp(host)
      ? [`http://${host}:${p}`, `https://${host}:${p}`]
      : [`https://${host}:${p}`, `http://${host}:${p}`];
  }

  const host = hostPort;
  if (customPort) {
    return isLocalOrIp(host)
      ? [`http://${host}:${customPort}`, `https://${host}:${customPort}`]
      : [`https://${host}:${customPort}`, `http://${host}:${customPort}`];
  }

  if (isLocalOrIp(host)) {
    return [
      `http://${host}:${DEFAULT_WEB_PORT}`,
      `https://${host}:${DEFAULT_WEB_PORT}`,
      `http://${host}:3000`,
      `https://${host}`,
      `http://${host}`,
    ];
  }

  return [
    `https://${host}`,
    `https://${host}:${DEFAULT_WEB_PORT}`,
    `http://${host}:${DEFAULT_WEB_PORT}`,
    `http://${host}`,
  ];
}

async function probeCandidate(
  baseUrl: string,
  token: string | undefined,
  fetchFn: typeof fetch,
  timeoutMs: number
): Promise<{ ok: boolean; tokenValid?: boolean }> {
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetchFn(`${baseUrl}/api/hub/m/hello`, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 200) {
      const json = (await res.json().catch(() => null)) as { success?: boolean; data?: { memberId?: string } } | null;
      if (json?.success && json.data?.memberId) return { ok: true, tokenValid: true };
    }
    if (res.status === 401) {
      const json = (await res.json().catch(() => null)) as { errorCode?: string; error?: string } | null;
      if (
        json?.errorCode === 'UNAUTHORIZED' ||
        String(json?.error || '')
          .toLowerCase()
          .includes('member token')
      ) {
        return { ok: true, tokenValid: false };
      }
    }
    // Fallback check on /api/health in case reverse proxy / auth middleware responded differently
    const health = await fetchFn(`${baseUrl}/api/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    }).catch(() => null);
    if (health?.ok) return { ok: true, tokenValid: undefined };
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

/**
 * Probes candidate URLs for a Conclave hub and returns the first responding hub URL.
 * Returns a clear hint about custom port / firewall if none respond.
 */
export async function discoverHub(
  opts: { address: string; port?: string | number | null; token?: string },
  deps: { fetch?: typeof fetch; timeoutMs?: number } = {}
): Promise<HubDiscoveryResult> {
  const fetchFn = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? 2500;
  const tried = buildHubCandidates(opts.address, opts.port);
  if (!tried.length) {
    return {
      found: false,
      tried: [],
      hint: 'Enter a hub IP address, hostname, or URL (for example 192.168.1.50 or https://hub.conclave.cloud).',
    };
  }

  for (const url of tried) {
    const probe = await probeCandidate(url, opts.token?.trim() || undefined, fetchFn, timeoutMs);
    if (probe.ok) {
      return { found: true, hubUrl: url, tokenValid: probe.tokenValid, tried };
    }
  }

  return {
    found: false,
    tried,
    hint: `No Conclave hub responded on ${tried.join(', ')}. Enter the custom port if your hub uses a different port, or check that the hub is running and its firewall allows incoming connections on port ${DEFAULT_WEB_PORT}.`,
  };
}
