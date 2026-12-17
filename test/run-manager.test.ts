/** Dev-server runs for the Code editor's Preview: URL detection and start/stop of a real process. */
import { describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { detectLocalUrl, runStatus, startRun, stopRun } from '../src/web/run-manager.js';

describe('detectLocalUrl', () => {
  it('finds the local URL dev servers print, pointed at loopback', () => {
    expect(detectLocalUrl('  ➜  Local:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m')).toBe(
      'http://127.0.0.1:5173/'
    );
    expect(detectLocalUrl('ready - started server on 0.0.0.0:3000, url: http://0.0.0.0:3000')).toBe(
      'http://127.0.0.1:3000'
    );
    expect(detectLocalUrl('Serving HTTP on http://127.0.0.1:8000/ ...')).toBe('http://127.0.0.1:8000/');
    expect(detectLocalUrl('see https://vitejs.dev/config for options')).toBeUndefined();
  });
});

describe('startRun / stopRun', () => {
  it('captures output, detects the URL and stops the process group', async () => {
    const key = `test:${process.pid}`;
    await startRun(key, 'echo "Local: http://localhost:4321/"; sleep 30', tmpdir());
    for (let i = 0; i < 50 && runStatus(key).state !== 'running'; i++) await new Promise((r) => setTimeout(r, 50));
    const st = runStatus(key);
    expect(st.state).toBe('running');
    expect(st.url).toBe('http://127.0.0.1:4321/');
    expect(st.lines.some((l) => l.includes('Local:'))).toBe(true);
    const pid = st.pid!;
    await stopRun(key);
    expect(runStatus(key).state).toBe('idle');
    expect(() => process.kill(pid, 0)).toThrow();
  });
});
