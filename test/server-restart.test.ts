import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  buildRespawnHelperScript,
  planServerRestart,
  resetRestartStateForTests,
  resolveRunMode,
  stripDaemonFlags,
  triggerServerRestart,
} from '../src/web/server-restart.js';
import { WebServer } from '../src/web/server.js';

describe('server-restart', () => {
  beforeEach(() => {
    resetRestartStateForTests();
    delete process.env.CONCLAVEHUB_DISABLE_WEB_RESTART;
  });

  afterEach(() => {
    resetRestartStateForTests();
    delete process.env.CONCLAVEHUB_DISABLE_WEB_RESTART;
  });

  it('strips -d and --daemon flags before detached respawn', () => {
    expect(stripDaemonFlags(['dist/index.js', 'web', '-d', '--port', '3000', '--daemon'])).toEqual([
      'dist/index.js',
      'web',
      '--port',
      '3000',
    ]);
  });

  it('maps supervisor + pidfile status to human-readable run modes', () => {
    expect(resolveRunMode('systemd', false)).toBe('systemd');
    expect(resolveRunMode('launchd', false)).toBe('launchd');
    expect(resolveRunMode('launchd-daemon', false)).toBe('launchd-daemon');
    expect(resolveRunMode('docker-compose', false)).toBe('docker');
    expect(resolveRunMode('none', true)).toBe('daemon');
    expect(resolveRunMode('none', false)).toBe('standalone');
  });

  it('plans restarts across systemd, launchd, launchd-daemon, docker, daemon, and standalone', () => {
    const base = {
      pid: 4242,
      execPath: '/usr/bin/node',
      execArgv: ['--enable-source-maps'],
      argv: ['/usr/bin/node', '/app/dist/index.js', 'web', '-d', '--port', '3000'],
      cwd: '/app',
      pidFile: '/tmp/web.pid',
      logPath: '/tmp/web.log',
      isDaemonPidfile: false,
      uid: 501,
    };

    const systemd = planServerRestart({ ...base, supervisor: 'systemd' });
    expect(systemd.strategy).toBe('systemd');
    if (systemd.strategy === 'systemd') {
      expect(systemd.command).toBe('systemctl');
      expect(systemd.args).toContain('restart');
      expect(systemd.selfExit).toBe(false);
    }

    const launchd = planServerRestart({ ...base, supervisor: 'launchd' });
    expect(launchd.strategy).toBe('launchd');
    if (launchd.strategy === 'launchd') {
      expect(launchd.command).toBe('launchctl');
      expect(launchd.args.join(' ')).toContain('gui/501/');
      expect(launchd.selfExit).toBe(false);
    }

    const launchdDaemon = planServerRestart({ ...base, supervisor: 'launchd-daemon' });
    expect(launchdDaemon.strategy).toBe('exit-for-supervisor');
    expect(launchdDaemon.selfExit).toBe(true);

    const docker = planServerRestart({ ...base, supervisor: 'docker-compose' });
    expect(docker.strategy).toBe('exit-for-supervisor');
    expect(docker.selfExit).toBe(true);

    const daemon = planServerRestart({ ...base, supervisor: 'none', isDaemonPidfile: true });
    expect(daemon.strategy).toBe('detached-respawn');
    if (daemon.strategy === 'detached-respawn') {
      expect(daemon.command).toBe('/usr/bin/node');
      expect(daemon.args).toEqual(['--enable-source-maps', '/app/dist/index.js', 'web', '--port', '3000']);
      expect(daemon.pidFile).toBe('/tmp/web.pid');
      expect(daemon.oldPid).toBe(4242);
      expect(daemon.selfExit).toBe(true);
    }

    const standalone = planServerRestart({ ...base, supervisor: 'none', isDaemonPidfile: false });
    expect(standalone.strategy).toBe('detached-respawn');
    if (standalone.strategy === 'detached-respawn') {
      expect(standalone.pidFile).toBeNull();
    }
  });

  it('produces valid JavaScript for the detached respawn helper script', () => {
    const script = buildRespawnHelperScript();
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('CONCLAVEHUB_RESPAWN_CFG');
    expect(script).toContain('detached: true');
  });

  it('honors CONCLAVEHUB_DISABLE_WEB_RESTART=1 and dryRun mode', () => {
    const dry = triggerServerRestart(async () => {}, { dryRun: true, supervisorOverride: 'none' });
    expect(dry.ok).toBe(true);
    if (dry.ok) {
      expect(dry.dryRun).toBe(true);
      expect(dry.plan.strategy).toBe('detached-respawn');
    }

    process.env.CONCLAVEHUB_DISABLE_WEB_RESTART = '1';
    const disabled = triggerServerRestart(async () => {}, { dryRun: true, supervisorOverride: 'none' });
    expect(disabled.ok).toBe(false);
    if (!disabled.ok) {
      expect(disabled.code).toBe('disabled');
    }
  });

  it('exposes GET /api/system/runtime and POST /api/system/restart in testMode dryRun', async () => {
    const server = new WebServer(0, false, true);
    await server.start();
    const base = `http://127.0.0.1:${server.boundPort}`;
    try {
      const runtimeRes = await fetch(`${base}/api/system/runtime`);
      expect(runtimeRes.status).toBe(200);
      const runtimeBody = (await runtimeRes.json()) as {
        success: boolean;
        data: { pid: number; startedAt: number; canRestart: boolean };
      };
      expect(runtimeBody.success).toBe(true);
      expect(runtimeBody.data.pid).toBe(process.pid);
      expect(typeof runtimeBody.data.startedAt).toBe('number');
      expect(runtimeBody.data.canRestart).toBe(true);

      const restartRes = await fetch(`${base}/api/system/restart`, { method: 'POST' });
      expect(restartRes.status).toBe(200);
      const restartBody = (await restartRes.json()) as {
        success: boolean;
        data: { restarting: boolean; dryRun: boolean; pid: number };
      };
      expect(restartBody.success).toBe(true);
      expect(restartBody.data.restarting).toBe(true);
      expect(restartBody.data.dryRun).toBe(true);
      expect(restartBody.data.pid).toBe(process.pid);

      process.env.CONCLAVEHUB_DISABLE_WEB_RESTART = '1';
      const blockedRes = await fetch(`${base}/api/system/restart`, { method: 'POST' });
      expect(blockedRes.status).toBe(403);
    } finally {
      await server.stop();
    }
  });
});
