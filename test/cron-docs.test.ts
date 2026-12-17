/** @fileoverview Guards cron docs against drift from routes, schema, statuses, and UI entry points. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CronJobSchema } from '../src/web/schemas.js';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const reference = read('docs/api-reference.md');
const guide = read('docs/cron-guide.md');

const cronSection = (text: string) => text.split('## Cron jobs\n')[1]?.split('\n## ')[0] ?? '';

describe('cron documentation', () => {
  it('documents every cron route in the API reference', () => {
    const routes = [...read('src/web/routes/cron-routes.ts').matchAll(/app\.(get|post|put|delete)\('([^']+)'/g)];
    expect(routes).toHaveLength(9);
    for (const [, method, path] of routes) {
      expect(cronSection(reference)).toContain(
        `| ${method.toUpperCase()} | \`${path.replace('/api/', '/api/v1/')}\` |`
      );
    }
  });

  it('documents every accepted job field and validates the guide example', () => {
    for (const field of Object.keys(CronJobSchema.shape)) {
      expect(cronSection(reference)).toContain(`| \`${field}\` |`);
    }
    const example = guide.match(/-d '(\{[\s\S]*?\})'/)?.[1];
    expect(example).toBeDefined();
    expect(CronJobSchema.safeParse(JSON.parse(example!)).success).toBe(true);
  });

  it('documents all run statuses and the non-terminal launch history', () => {
    const statusType = read('src/types/cron.ts').match(/export type CronJobRunStatus = ([^;]+);/)?.[1];
    expect(statusType).toBeDefined();
    for (const [, status] of statusType!.matchAll(/'([^']+)'/g))
      expect(cronSection(reference)).toContain(`\`${status}\``);
    const normalized = reference.replace(/\s+/g, ' ');
    expect(normalized).toContain('session is closed during the readiness wait');
    expect(normalized).toContain('server restarts before delivery');
    expect(normalized).toContain('`session_started` indefinitely with `finishedAt: null`');
    expect(reference).toContain("also closes the previous run's session before launching");
    expect(guide).toContain('bottom toolbar');
    expect(guide).not.toMatch(/Cron\*\* (?:button )?in the header/);
  });
});
