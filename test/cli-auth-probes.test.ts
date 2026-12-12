import { beforeEach, describe, expect, it, vi } from 'vitest';
import { probeCliAuth } from '../src/utils/cli-auth-probes.js';

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  return { ...actual, execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) };
});
vi.mock('../src/utils/claude-cli-resolver.js', () => ({ getClaudeBinaryPath: () => '/mock/claude' }));
vi.mock('../src/utils/codex-cli-resolver.js', () => ({ resolveCodexBinaryPath: () => '/mock/codex' }));

describe('harness auth status', () => {
  beforeEach(() => run.mockReset());

  it('returns Claude plan status while omitting account details', async () => {
    run.mockResolvedValue({
      stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro","email":"private"}',
    });
    expect(await probeCliAuth('claude')).toEqual({ state: 'signed-in', access: 'Pro' });
    expect(run).toHaveBeenCalledWith('/mock/claude', ['auth', 'status'], expect.any(Object));
  });

  it('distinguishes a free Claude login from API key authentication', async () => {
    run.mockResolvedValueOnce({ stdout: '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"free"}' });
    run.mockResolvedValueOnce({ stdout: '{"loggedIn":true,"authMethod":"api_key"}' });
    expect(await probeCliAuth('claude')).toEqual({ state: 'plan-required' });
    expect(await probeCliAuth('claude')).toEqual({ state: 'signed-in', access: 'API key' });
  });

  it('reads Codex status from stderr and distinguishes signed-out from failure', async () => {
    run.mockResolvedValueOnce({ stdout: '', stderr: 'Logged in using ChatGPT\n' });
    run.mockRejectedValueOnce({ code: 1, stderr: 'Not logged in\n' });
    run.mockRejectedValueOnce({ code: 1, stderr: 'Configuration error\n' });
    run.mockResolvedValueOnce({ stdout: 'Usage: codex login', stderr: '' });
    expect(await probeCliAuth('codex')).toEqual({ state: 'signed-in', access: 'ChatGPT' });
    expect(await probeCliAuth('codex')).toEqual({ state: 'signed-out' });
    expect(await probeCliAuth('codex')).toEqual({ state: 'unknown' });
    expect(await probeCliAuth('codex')).toEqual({ state: 'unknown' });
  });

  it('leaves unsupported harnesses unverified without running any command', async () => {
    expect(await probeCliAuth('opencode')).toEqual({ state: 'unknown' });
    expect(run).not.toHaveBeenCalled();
  });
});
