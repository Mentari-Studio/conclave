/**
 * @fileoverview Scheduled Team PA Briefs & Executive Digest scheduler stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/cron/pa-brief-scheduler.ts` (`scheduled-briefs`).
 */
import { AgentStoreError } from '../agents/agent-store.js';

export interface PaBriefSchedule {
  enabled: boolean;
  cronExpr: string;
  workspaceIds: string[];
  emailRecipients: string[];
  lastRunAt?: number;
}

const proRequired = () => new AgentStoreError('Scheduled Team PA Briefs require ConclaveHub Pro', 'forbidden');

export function readPaBriefSchedule(): PaBriefSchedule {
  throw proRequired();
}

export function writePaBriefSchedule(_input: unknown): PaBriefSchedule {
  throw proRequired();
}

export async function runScheduledPaBriefs(
  _force?: boolean
): Promise<{ ran: boolean; workspaces: number; emailed: number }> {
  throw proRequired();
}

/** CE seam: Community Edition has no scheduled PA brief background timer. */
export function startPaBriefScheduler(): void {}

/** CE seam: Community Edition has no scheduled PA brief background timer. */
export function stopPaBriefScheduler(): void {}
