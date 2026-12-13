/**
 * @fileoverview Pure next-run-time calculations for the cron.
 *
 * All functions are pure and take an explicit `after` timestamp (epoch ms) so
 * they are deterministic and unit-testable. Times use the SERVER'S LOCAL
 * timezone for v0.1 (per the build brief) — daily/weekly wall-clock times are
 * interpreted via the host's local time.
 */

import type { CronJob } from '../types/cron.js';

/** Parse a single 5-field cron token into a set of valid integer values, or null if invalid. */
function parseCronField(field: string, min: number, max: number, normalizeDow = false): Set<number> | null {
  const out = new Set<number>();
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) return null;
    const [rangeStr, stepStr] = trimmed.split('/');
    if (trimmed.split('/').length > 2) return null;
    const step = stepStr !== undefined ? Number(stepStr) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start: number;
    let end: number;
    if (rangeStr === '*') {
      start = min;
      end = max;
    } else if (rangeStr.includes('-')) {
      const [a, b] = rangeStr.split('-');
      if (rangeStr.split('-').length !== 2 || !/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
      start = Number(a);
      end = Number(b);
    } else if (/^\d+$/.test(rangeStr)) {
      start = Number(rangeStr);
      end = stepStr !== undefined ? max : start;
    } else {
      return null;
    }

    const maxAllowed = normalizeDow ? 7 : max;
    if (start < min || end > maxAllowed || start > end) return null;
    for (let v = start; v <= end; v += step) {
      out.add(normalizeDow && v === 7 ? 0 : v);
    }
  }
  return out.size > 0 ? out : null;
}

export interface ParsedCronExpr {
  minutes: Set<number>;
  hours: Set<number>;
  doms: Set<number>;
  months: Set<number>;
  dows: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

/** Parse a standard 5-field cron expression (`min hour dom month dow`), or null if invalid. */
export function parseCronExpr(expr: string | undefined): ParsedCronExpr | null {
  if (!expr) return null;
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minutes = parseCronField(parts[0], 0, 59);
  const hours = parseCronField(parts[1], 0, 23);
  const doms = parseCronField(parts[2], 1, 31);
  const months = parseCronField(parts[3], 1, 12);
  const dows = parseCronField(parts[4], 0, 6, true);
  if (!minutes || !hours || !doms || !months || !dows) return null;
  return {
    minutes,
    hours,
    doms,
    months,
    dows,
    domWildcard: parts[2] === '*',
    dowWildcard: parts[4] === '*',
  };
}

/** Compute the next local-time fire timestamp strictly after `after` for a 5-field cron expression. */
function nextCronRunAt(expr: string | undefined, after: number): number | null {
  const parsed = parseCronExpr(expr);
  if (!parsed) return null;
  // Advance to the start of the next minute after `after`.
  const d = new Date(after);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const limitMs = after + 366 * 24 * 60 * 60_000;

  while (d.getTime() <= limitMs) {
    if (!parsed.months.has(d.getMonth() + 1)) {
      d.setMonth(d.getMonth() + 1, 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    const domMatch = parsed.doms.has(d.getDate());
    const dowMatch = parsed.dows.has(d.getDay());
    const dayMatch = !parsed.domWildcard && !parsed.dowWildcard ? domMatch || dowMatch : domMatch && dowMatch;
    if (!dayMatch) {
      d.setDate(d.getDate() + 1);
      d.setHours(0, 0, 0, 0);
      continue;
    }
    if (!parsed.hours.has(d.getHours())) {
      d.setHours(d.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!parsed.minutes.has(d.getMinutes())) {
      d.setMinutes(d.getMinutes() + 1, 0, 0);
      continue;
    }
    return d.getTime();
  }
  return null;
}

/** Parse an 'HH:MM' (24-hour) string into hours/minutes, or null if invalid. */
export function parseHHMM(value: string | undefined): { hours: number; minutes: number } | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return { hours, minutes };
}

/**
 * Returns the epoch-ms timestamp for `hours:minutes` (local time) on the day of
 * `base`, shifted by `dayOffset` days.
 */
function atLocalTime(base: number, hours: number, minutes: number, dayOffset: number): number {
  const d = new Date(base);
  d.setHours(hours, minutes, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  return d.getTime();
}

/**
 * Compute the next fire time strictly relevant to `after`, or null if the job
 * has no future run (e.g. a completed one-time job, or invalid config).
 *
 * For `once`, returns the absolute `runAt` (even if already in the past, so a
 * missed one-time job still fires once) until it has `completedOnce`.
 */
export function computeNextRunAt(job: CronJob, after: number): number | null {
  switch (job.scheduleType) {
    case 'once': {
      if (job.completedOnce) return null;
      return typeof job.runAt === 'number' ? job.runAt : null;
    }
    case 'interval': {
      const minutes = job.intervalMinutes;
      if (!minutes || minutes <= 0) return null;
      return after + minutes * 60_000;
    }
    case 'daily': {
      const t = parseHHMM(job.dailyTime);
      if (!t) return null;
      let next = atLocalTime(after, t.hours, t.minutes, 0);
      if (next <= after) next = atLocalTime(after, t.hours, t.minutes, 1);
      return next;
    }
    case 'weekly': {
      const t = parseHHMM(job.weeklyTime);
      if (!t) return null;
      const days = (job.weeklyDays ?? []).filter((d) => d >= 0 && d <= 6);
      if (days.length === 0) return null;
      for (let offset = 0; offset <= 7; offset++) {
        const cand = atLocalTime(after, t.hours, t.minutes, offset);
        if (cand > after && days.includes(new Date(cand).getDay())) return cand;
      }
      return null;
    }
    case 'cron': {
      return nextCronRunAt(job.cronExpr, after);
    }
    default:
      return null;
  }
}

/**
 * Duplicate-launch guard key: identifies a specific due time for a job. The
 * cron records the key it last consumed so an overlapping or restarted
 * loop will not launch the same due time twice.
 */
export function dueKeyFor(jobId: string, fireTime: number): string {
  return `${jobId}:${fireTime}`;
}
