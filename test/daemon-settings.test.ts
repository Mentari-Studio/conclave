/**
 * @fileoverview Tests for centralized background daemon configuration, run-history ledger,
 * Dreaming/Curator CLI+model override resolution, and output path recording.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAgent } from '../src/agents/agent-store.js';
import {
  latestRunByDaemon,
  listDaemonRuns,
  readDaemonConfig,
  recordDaemonRun,
  writeDaemonConfig,
} from '../src/agents/daemon-settings.js';
import { resolveReviewChoice } from '../src/agents/learning.js';
import { dreamAgent, readDreamDiary } from '../src/agents/memory-dreaming.js';
import { runHeartbeatCheck } from '../src/cron/heartbeat.js';

describe('Centralized background daemon settings & run ledger', () => {
  let tmpDir: string;
  let prevDataDir: string | undefined;

  beforeEach(() => {
    prevDataDir = process.env.CONCLAVEHUB_DATA_DIR;
    tmpDir = mkdtempSync(join(tmpdir(), 'conclavehub-daemons-'));
    process.env.CONCLAVEHUB_DATA_DIR = tmpDir;
  });

  afterEach(() => {
    if (prevDataDir === undefined) delete process.env.CONCLAVEHUB_DATA_DIR;
    else process.env.CONCLAVEHUB_DATA_DIR = prevDataDir;
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists daemon enable/disable toggles, Dreaming mode, and clears optional CLI/model cleanly', () => {
    const defaults = readDaemonConfig();
    expect(defaults.dreaming).toEqual({ enabled: true, intervalHours: 24, mode: 'llm' });
    expect(defaults.curator).toEqual({ enabled: true, intervalHours: 24 });
    expect(defaults.usageMonitor).toEqual({ enabled: true });
    expect(defaults.quotaFailover).toEqual({ enabled: true });

    const updated = writeDaemonConfig({
      dreaming: {
        enabled: false,
        intervalHours: 12,
        mode: 'heuristic',
        cli: 'opencode',
        model: 'opencode/deepseek-v4.1-flash-free',
      },
      curator: {
        enabled: true,
        intervalHours: 48,
        cli: 'gemini',
        model: 'gemini-2.5-flash',
      },
      usageMonitor: { enabled: false },
      quotaFailover: { enabled: false },
    });

    expect(updated.dreaming).toEqual({
      enabled: false,
      intervalHours: 12,
      mode: 'heuristic',
      cli: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
    });
    expect(updated.curator).toEqual({
      enabled: true,
      intervalHours: 48,
      cli: 'gemini',
      model: 'gemini-2.5-flash',
    });
    expect(updated.usageMonitor.enabled).toBe(false);
    expect(updated.quotaFailover.enabled).toBe(false);

    // Clearing optional CLI/model via empty string resets back to Agent default.
    const cleared = writeDaemonConfig({
      dreaming: { cli: '', model: '' },
    });
    expect(cleared.dreaming.cli).toBeUndefined();
    expect(cleared.dreaming.model).toBeUndefined();
    expect(cleared.dreaming.intervalHours).toBe(12);
    expect(cleared.dreaming.mode).toBe('heuristic');
  });

  it('records daemon runs, filters by daemon, and exposes latestRunByDaemon', () => {
    recordDaemonRun({
      daemon: 'dreaming',
      at: 1000,
      agentId: 'mira',
      status: 'failed',
      modelUsed: 'codex · gpt-5',
      summary: 'Old failed run',
      outputPaths: ['/tmp/DREAMS.md'],
      error: 'quota exceeded',
      durationMs: 420,
    });
    recordDaemonRun({
      daemon: 'dreaming',
      at: 2000,
      agentId: 'mira',
      status: 'success',
      modelUsed: 'opencode · opencode/deepseek-v4.1-flash-free',
      summary: 'Consolidated 2 memories.',
      outputPaths: ['/tmp/DREAMS.md', '/tmp/dreams.json'],
      durationMs: 1150,
    });
    recordDaemonRun({
      daemon: 'usageMonitor',
      at: 2500,
      status: 'success',
      modelUsed: 'system (quota poll)',
      summary: 'Refreshed 3 quota source(s).',
      outputPaths: ['conclavehub.db (usage)'],
      durationMs: 85,
    });

    const all = listDaemonRuns();
    expect(all).toHaveLength(3);
    expect(all[0].daemon).toBe('usageMonitor');

    const dreamingOnly = listDaemonRuns({ daemon: 'dreaming' });
    expect(dreamingOnly).toHaveLength(2);
    expect(dreamingOnly[0].status).toBe('success');
    expect(dreamingOnly[0].modelUsed).toBe('opencode · opencode/deepseek-v4.1-flash-free');

    const latest = latestRunByDaemon();
    expect(latest.dreaming?.at).toBe(2000);
    expect(latest.usageMonitor?.at).toBe(2500);
    expect(latest.curator).toBeUndefined();
  });

  it('resolves review CLI/model overrides cleanly without leaking agent default model across CLIs', async () => {
    const agent = await createAgent({
      id: 'mira',
      name: 'Mira',
      role: 'Team lead',
      preferredCli: 'codex',
      preferredModel: 'gpt-5.3-codex',
    });

    // No override -> agent's preferred CLI and model
    expect(resolveReviewChoice(agent)).toEqual({
      cli: 'codex',
      model: 'gpt-5.3-codex',
      label: 'codex · gpt-5.3-codex',
    });

    // CLI override without explicit model -> must NOT reuse codex's model on opencode
    expect(resolveReviewChoice(agent, { cli: 'opencode' })).toEqual({
      cli: 'opencode',
      label: 'opencode · default',
    });

    // Explicit CLI + model override
    expect(resolveReviewChoice(agent, { cli: 'opencode', model: 'opencode/deepseek-v4.1-flash-free' })).toEqual({
      cli: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
      label: 'opencode · opencode/deepseek-v4.1-flash-free',
    });
  });

  it('runs Dreaming in heuristic mode and logs exact modelUsed and outputPaths', async () => {
    await createAgent({
      id: 'mira',
      name: 'Mira',
      role: 'Team lead',
      preferredCli: 'codex',
    });
    writeDaemonConfig({ dreaming: { mode: 'heuristic' } });

    const entry = await dreamAgent('mira');
    expect(entry.mode).toBe('heuristic');
    expect(entry.modelUsed).toBe('heuristic (no LLM)');

    const diary = await readDreamDiary('mira');
    expect(diary).toHaveLength(1);
    expect(diary[0].modelUsed).toBe('heuristic (no LLM)');

    const latest = latestRunByDaemon().dreaming;
    expect(latest).toBeDefined();
    expect(latest?.status).toBe('success');
    expect(latest?.agentId).toBe('mira');
    expect(latest?.modelUsed).toBe('heuristic (no LLM)');
    expect(latest?.outputPaths.some((p) => p.endsWith('DREAMS.md'))).toBe(true);
    expect(latest?.outputPaths.some((p) => p.endsWith('dreams.json'))).toBe(true);
  });

  it('logs Heartbeat runs with status, modelUsed, and storage output location', async () => {
    const report = await runHeartbeatCheck({ forceNotify: false });
    expect(report.status).toBe('HEARTBEAT_OK');

    const latest = latestRunByDaemon().heartbeat;
    expect(latest).toBeDefined();
    expect(latest?.status).toBe('success');
    expect(latest?.modelUsed).toBe('system (no LLM)');
    expect(latest?.outputPaths).toEqual(['conclavehub.db (heartbeat)']);
  });
});
