import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addRemoteMcpServer,
  assertSafeRemoteMcpUrl,
  listMcpCatalog,
  removeRemoteMcpServer,
  resolveMcpServersForAgent,
} from '../src/agents/mcp-catalog.js';
import {
  writeMcpConfig,
  removeSnapshot,
  mcpConfigPath,
  opencodeMcpConfigPath,
  copilotMcpConfigPath,
} from '../src/agents/snapshot.js';

describe('mcp-catalog', () => {
  let dir: string;
  let prevDataDir: string | undefined;

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(tmpdir(), 'conclavehub-mcp-cat-'));
    prevDataDir = process.env.CONCLAVEHUB_DATA_DIR;
    process.env.CONCLAVEHUB_DATA_DIR = dir;
  });

  afterEach(async () => {
    if (prevDataDir === undefined) delete process.env.CONCLAVEHUB_DATA_DIR;
    else process.env.CONCLAVEHUB_DATA_DIR = prevDataDir;
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('rejects unsafe SSRF and non-HTTPS URLs', () => {
    for (const bad of [
      'http://mcp.example.com/sse',
      'https://localhost:3000/mcp',
      'https://127.0.0.1/mcp',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/mcp',
      'https://192.168.1.10/mcp',
      'https://[::1]/mcp',
      'https://user:pass@mcp.example.com/mcp',
      'not-a-url',
    ]) {
      expect(() => assertSafeRemoteMcpUrl(bad), bad).toThrow();
    }
    expect(assertSafeRemoteMcpUrl('https://mcp.example.com/sse').hostname).toBe('mcp.example.com');
  });

  it('seals remote headers at rest and masks them in listMcpCatalog', async () => {
    const added = await addRemoteMcpServer({
      name: 'linear',
      transport: 'sse',
      url: 'https://mcp.linear.app/sse',
      headers: { Authorization: 'Bearer lin_secret_123' },
    });
    expect(added.headerKeys).toEqual(['Authorization']);

    const raw = await fs.readFile(join(dir, 'mcp-servers.json'), 'utf-8');
    expect(raw).not.toContain('lin_secret_123');
    expect(raw).toContain('enc:v1:');

    const listed = await listMcpCatalog();
    expect(listed).toHaveLength(1);
    expect(JSON.stringify(listed)).not.toContain('lin_secret_123');
    expect(listed[0].headerKeys).toEqual(['Authorization']);

    const resolved = await resolveMcpServersForAgent(['linear']);
    expect(resolved.linear.headers?.Authorization).toBe('Bearer lin_secret_123');

    expect(await removeRemoteMcpServer('linear')).toBe(true);
    expect(await listMcpCatalog()).toEqual([]);
  });

  it('discovers CLI MCPs read-only and skips reserved conclavehub name', async () => {
    const home = join(dir, 'home');
    await fs.mkdir(home, { recursive: true });
    await fs.writeFile(
      join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          conclavehub: { command: 'fake', args: [] },
          forma: { command: 'forma-3d-mcp', args: ['--stdio'], env: { FORMA_KEY: 'abc' } },
        },
      })
    );
    const listed = await listMcpCatalog({
      home,
      targets: [{ id: 'claude', label: 'Claude', path: '.claude.json', format: 'claude-json', installed: true }],
    });
    expect(listed.map((s) => s.name)).toEqual(['forma']);
    expect(listed[0].envKeys).toEqual(['FORMA_KEY']);
    expect(JSON.stringify(listed)).not.toContain('abc');
  });

  it('merges extra MCPs into session configs while keeping conclavehub', async () => {
    const sid = 'sess-mcp-1';
    await writeMcpConfig(sid, {
      forma: { transport: 'stdio', command: 'forma-3d-mcp', args: [] },
      linear: { transport: 'sse', url: 'https://mcp.linear.app/sse', headers: { Authorization: 'Bearer tok' } },
    });
    const std = JSON.parse(await fs.readFile(mcpConfigPath(sid), 'utf-8'));
    const oc = JSON.parse(await fs.readFile(opencodeMcpConfigPath(sid), 'utf-8'));
    const cp = JSON.parse(await fs.readFile(copilotMcpConfigPath(sid), 'utf-8'));

    expect(Object.keys(std.mcpServers)).toEqual(['forma', 'linear', 'conclavehub']);
    expect(oc.mcp.forma.type).toBe('local');
    expect(oc.mcp.linear.type).toBe('remote');
    expect(cp.mcpServers.conclavehub.tools).toEqual(['*']);

    await removeSnapshot(sid);
  });
});
