/**
 * @fileoverview Batch RL / Fine-Tuning Trajectory Export stub (Conclave Pro feature).
 *
 * Full implementation lives in `conclave-pro/src/agents/trajectory-export.ts` (`trajectory-export`).
 */
import { AgentStoreError } from './agent-store.js';

export type TrajectoryFormat = 'sharegpt' | 'openai-jsonl' | 'atropos';

export interface TrajectoryExportResult {
  format: TrajectoryFormat;
  count: number;
  redacted: boolean;
  jsonl: string;
}

const proRequired = () =>
  new AgentStoreError('Batch RL / fine-tuning trajectory export requires Conclave Pro', 'forbidden');

export async function exportTrajectories(_opts: {
  agentId?: string;
  format?: TrajectoryFormat;
  verifiedOnly?: boolean;
  limit?: number;
}): Promise<TrajectoryExportResult> {
  throw proRequired();
}
