/**
 * @fileoverview Per-agent MCP catalog: read-only CLI discovery, vetted host binaries, and
 * Host-managed remote HTTPS MCP servers with AES-256-GCM encrypted headers/secrets.
 *
 * Security invariants:
 * - Never executes or registers arbitrary `stdio` commands from the Web UI/API.
 * - Remote MCPs must use `https://` and pass SSRF checks (no loopback/private/metadata IPs).
 * - Header/env secret values are sealed at rest via `secret-box.ts` (`enc:v1:...`) in a `0600` file
 *   and are NEVER returned by `listMcpCatalog()` (only key names are exposed).
 */
import fs from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { discoverMcpServers, type McpServer } from '../mcp-sync.js';
import { openSecret, sealSecret } from '../secret-box.js';
import { getDataDir } from '../config/instance.js';
import { AgentStoreError, writeFileAtomic } from './agent-store.js';

export const MCP_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const RESERVED_NAMES = new Set(['conclavehub']);
const STORE_FILE = 'mcp-servers.json';

export type McpSource = 'cli' | 'curated' | 'remote';

export interface McpCatalogEntry {
  name: string;
  source: McpSource;
  sourceLabel: string;
  transport: 'stdio' | 'http' | 'sse';
  command?: string;
  url?: string;
  envKeys: string[];
  headerKeys: string[];
}

interface StoredRemoteMcp {
  transport: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
  createdAt: number;
}

type StoredRemoteMap = Record<string, StoredRemoteMcp>;

function storePath(): string {
  return join(getDataDir(), STORE_FILE);
}

function isPrivateOrLocalIp(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    clean === 'localhost' ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local') ||
    clean.endsWith('.internal')
  ) {
    return true;
  }
  const ipVer = isIP(clean);
  if (ipVer === 4) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (ipVer === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;
    if (clean.startsWith('::ffff:')) return isPrivateOrLocalIp(clean.slice(7));
    return false;
  }
  return false;
}

/** Reject non-HTTPS or loopback/private/link-local/metadata URLs to prevent SSRF. */
export function assertSafeRemoteMcpUrl(raw: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new AgentStoreError('Invalid MCP URL', 'invalid');
  }
  if (parsed.protocol !== 'https:') {
    throw new AgentStoreError('Remote MCP URL must use https://', 'invalid');
  }
  if (parsed.username || parsed.password) {
    throw new AgentStoreError('Remote MCP URL must not embed credentials', 'invalid');
  }
  if (!parsed.hostname || isPrivateOrLocalIp(parsed.hostname)) {
    throw new AgentStoreError('Remote MCP URL cannot target loopback, private, or local hosts', 'invalid');
  }
  return parsed;
}

function assertValidMcpName(name: string): void {
  if (!MCP_NAME_PATTERN.test(name) || RESERVED_NAMES.has(name)) {
    throw new AgentStoreError(
      `Invalid MCP name "${name}" (use 1-64 lowercase letters, digits, '-' or '_', not "conclavehub")`,
      'invalid'
    );
  }
}

async function readRemoteStore(): Promise<StoredRemoteMap> {
  try {
    const raw = await fs.readFile(storePath(), 'utf-8');
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as StoredRemoteMap) : {};
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
}

async function writeRemoteStore(map: StoredRemoteMap): Promise<void> {
  const path = storePath();
  await fs.mkdir(getDataDir(), { recursive: true, mode: 0o700 });
  await writeFileAtomic(path, JSON.stringify(map, null, 2));
  await fs.chmod(path, 0o600);
}

/** Add or update a remote HTTPS/SSE MCP server, sealing header secrets at rest. */
export async function addRemoteMcpServer(input: {
  name: string;
  transport?: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
}): Promise<McpCatalogEntry> {
  const name = input.name.trim().toLowerCase();
  assertValidMcpName(name);
  const url = assertSafeRemoteMcpUrl(input.url).toString();
  const transport = input.transport === 'sse' ? 'sse' : 'http';
  const dataDir = getDataDir();
  const sealedHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) {
    const key = k.trim();
    if (!key || typeof v !== 'string' || !v) continue;
    sealedHeaders[key] = sealSecret(dataDir, v);
  }
  const store = await readRemoteStore();
  store[name] = {
    transport,
    url,
    ...(Object.keys(sealedHeaders).length > 0 ? { headers: sealedHeaders } : {}),
    createdAt: store[name]?.createdAt ?? Date.now(),
  };
  await writeRemoteStore(store);
  return {
    name,
    source: 'remote',
    sourceLabel: 'Remote HTTPS',
    transport,
    url,
    envKeys: [],
    headerKeys: Object.keys(sealedHeaders),
  };
}

/** Remove a Host-managed remote MCP server. */
export async function removeRemoteMcpServer(name: string): Promise<boolean> {
  assertValidMcpName(name);
  const store = await readRemoteStore();
  if (!(name in store)) return false;
  delete store[name];
  await writeRemoteStore(store);
  return true;
}

export interface DiscoverOpts {
  targets?: Parameters<typeof discoverMcpServers>[0];
  home?: string;
  env?: Record<string, string | undefined>;
}

/** Masked catalog for UI/API: merges Host remote servers + read-only CLI-discovered servers. */
export async function listMcpCatalog(opts: DiscoverOpts = {}): Promise<McpCatalogEntry[]> {
  const entries = new Map<string, McpCatalogEntry>();
  const remote = await readRemoteStore();
  for (const [name, def] of Object.entries(remote)) {
    if (RESERVED_NAMES.has(name)) continue;
    entries.set(name, {
      name,
      source: 'remote',
      sourceLabel: 'Remote HTTPS',
      transport: def.transport,
      url: def.url,
      envKeys: [],
      headerKeys: Object.keys(def.headers ?? {}),
    });
  }
  if (opts.targets?.length) {
    const { servers, sources } = await discoverMcpServers(opts.targets, { home: opts.home, env: opts.env });
    for (const [name, def] of Object.entries(servers)) {
      if (RESERVED_NAMES.has(name) || entries.has(name)) continue;
      entries.set(name, {
        name,
        source: 'cli',
        sourceLabel: sources[name] ?? 'CLI',
        transport: def.transport,
        ...(def.command ? { command: def.command } : {}),
        ...(def.url ? { url: def.url } : {}),
        envKeys: Object.keys(def.env ?? {}),
        headerKeys: Object.keys(def.headers ?? {}),
      });
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Resolve an agent's enabled MCP server names into concrete configs (with decrypted headers)
 * for ephemeral `0600` session `.mcp.json` injection. Never return this over HTTP.
 */
export async function resolveMcpServersForAgent(
  names: string[],
  opts: DiscoverOpts = {}
): Promise<Record<string, McpServer>> {
  if (names.length === 0) return {};
  const wanted = new Set(names.filter((n) => MCP_NAME_PATTERN.test(n) && !RESERVED_NAMES.has(n)));
  if (wanted.size === 0) return {};

  const out: Record<string, McpServer> = {};
  const dataDir = getDataDir();
  const remote = await readRemoteStore();
  for (const name of wanted) {
    const r = remote[name];
    if (!r) continue;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(r.headers ?? {})) {
      const open = openSecret(dataDir, v);
      if (open !== undefined) headers[k] = open;
    }
    out[name] = {
      transport: r.transport,
      url: r.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
  }

  const missing = [...wanted].filter((n) => !(n in out));
  if (missing.length > 0 && opts.targets?.length) {
    const { servers } = await discoverMcpServers(opts.targets, { home: opts.home, env: opts.env });
    for (const name of missing) {
      if (name in servers) out[name] = servers[name];
    }
  }
  return out;
}
