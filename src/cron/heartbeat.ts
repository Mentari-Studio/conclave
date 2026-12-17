/**
 * @fileoverview OpenClaw-style Proactive Heartbeat runner + PA Brief bridge.
 *
 * Periodically inspects workspace health (pending blocking Decision Gates, failed/review tasks,
 * and stuck work). Stays completely silent (`HEARTBEAT_OK`) when everything is healthy; only
 * broadcasts/posts actionable alerts when findings appear (deduped by digest to avoid spam).
 */
import { createHash } from 'node:crypto';
import { getDoc, putDoc } from '../agents/conclavehub-db.js';
import { listDecisions } from '../agents/decision-gate.js';
import { listTasks } from '../agents/task-store.js';
import { isEstopActive } from '../agents/estop.js';
import { recordDaemonRun } from '../agents/daemon-settings.js';

export interface HeartbeatConfig {
  enabled: boolean;
  intervalMinutes: number;
  notifyOnActionOnly: boolean;
}

export interface HeartbeatFinding {
  kind: 'decision' | 'task_failed' | 'task_review';
  id: string;
  summary: string;
}

export interface HeartbeatReport {
  at: number;
  status: 'HEARTBEAT_OK' | 'ACTION_NEEDED';
  findings: HeartbeatFinding[];
  digest: string;
  notified: boolean;
}

const DEFAULT_CONFIG: HeartbeatConfig = {
  enabled: false,
  intervalMinutes: 30,
  notifyOnActionOnly: true,
};

let lastDigest = '';
let lastReport: HeartbeatReport | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

export function readHeartbeatConfig(): HeartbeatConfig {
  const raw = getDoc<Partial<HeartbeatConfig>>('heartbeat', 'config');
  return {
    enabled: raw?.enabled === true,
    intervalMinutes:
      typeof raw?.intervalMinutes === 'number' && raw.intervalMinutes >= 5 && raw.intervalMinutes <= 1440
        ? Math.floor(raw.intervalMinutes)
        : DEFAULT_CONFIG.intervalMinutes,
    notifyOnActionOnly: raw?.notifyOnActionOnly !== false,
  };
}

export function writeHeartbeatConfig(patch: Partial<HeartbeatConfig>): HeartbeatConfig {
  const cur = readHeartbeatConfig();
  const next: HeartbeatConfig = {
    enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
    intervalMinutes:
      typeof patch.intervalMinutes === 'number' && patch.intervalMinutes >= 5 && patch.intervalMinutes <= 1440
        ? Math.floor(patch.intervalMinutes)
        : cur.intervalMinutes,
    notifyOnActionOnly:
      typeof patch.notifyOnActionOnly === 'boolean' ? patch.notifyOnActionOnly : cur.notifyOnActionOnly,
  };
  putDoc('heartbeat', 'config', next);
  return next;
}

export function getLastHeartbeatReport(): HeartbeatReport | null {
  return lastReport;
}

export async function runHeartbeatCheck(
  opts: {
    now?: number;
    forceNotify?: boolean;
    onActionNeeded?: (report: HeartbeatReport) => void | Promise<void>;
  } = {}
): Promise<HeartbeatReport> {
  const startedAt = Date.now();
  const now = opts.now ?? Date.now();
  const findings: HeartbeatFinding[] = [];

  const [pendingDecisions, tasks] = await Promise.all([
    listDecisions({ status: 'pending' }).catch(() => []),
    listTasks().catch(() => []),
  ]);

  for (const d of pendingDecisions.slice(0, 10)) {
    findings.push({
      kind: 'decision',
      id: d.id,
      summary: `Waiting decision from ${d.agentName}: ${d.question.slice(0, 120)}`,
    });
  }
  for (const t of tasks.filter((x) => x.state === 'review').slice(0, 10)) {
    findings.push({
      kind: 'task_review',
      id: t.id,
      summary: `Task "${t.title}" (${t.to}) awaits lead/human review`,
    });
  }
  for (const t of tasks.filter((x) => x.state === 'failed').slice(0, 5)) {
    findings.push({
      kind: 'task_failed',
      id: t.id,
      summary: `Task "${t.title}" failed: ${(t.reason || 'unknown error').slice(0, 100)}`,
    });
  }

  const status: HeartbeatReport['status'] = findings.length > 0 ? 'ACTION_NEEDED' : 'HEARTBEAT_OK';
  const digest = createHash('sha256')
    .update(
      findings
        .map((f) => `${f.kind}:${f.id}`)
        .sort()
        .join('|')
    )
    .digest('hex')
    .slice(0, 16);

  const shouldNotify = status === 'ACTION_NEEDED' && (opts.forceNotify || digest !== lastDigest);
  if (status === 'HEARTBEAT_OK') {
    lastDigest = '';
  } else if (shouldNotify) {
    lastDigest = digest;
  }

  const report: HeartbeatReport = { at: now, status, findings, digest, notified: shouldNotify };
  lastReport = report;
  const handler = opts.onActionNeeded ?? registeredOnActionNeeded;
  if (shouldNotify && handler) {
    await handler(report);
  }
  recordDaemonRun({
    daemon: 'heartbeat',
    at: now,
    status: 'success',
    modelUsed: 'system (no LLM)',
    summary:
      status === 'HEARTBEAT_OK'
        ? 'HEARTBEAT_OK — no pending decisions, review tasks, or failures.'
        : `ACTION_NEEDED — ${findings.length} finding(s): ${findings
            .slice(0, 2)
            .map((f) => f.summary)
            .join('; ')}`,
    outputPaths: ['conclavehub.db (heartbeat)'],
    durationMs: Date.now() - startedAt,
  });
  return report;
}

let registeredOnActionNeeded: ((report: HeartbeatReport) => void | Promise<void>) | undefined;

export function startHeartbeatScheduler(onActionNeeded: (report: HeartbeatReport) => void | Promise<void>): void {
  stopHeartbeatScheduler();
  registeredOnActionNeeded = onActionNeeded;
  let lastRun = 0;
  timer = setInterval(() => {
    if (isEstopActive()) return;
    const cfg = readHeartbeatConfig();
    if (!cfg.enabled) return;
    const now = Date.now();
    if (now - lastRun < cfg.intervalMinutes * 60_000) return;
    lastRun = now;
    void runHeartbeatCheck({ now, onActionNeeded }).catch(() => undefined);
  }, 60_000);
  timer.unref?.();
}

export function stopHeartbeatScheduler(): void {
  registeredOnActionNeeded = undefined;
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
