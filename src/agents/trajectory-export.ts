/**
 * @fileoverview Batch RL / Fine-Tuning Trajectory Export stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/agents/trajectory-export.ts` (`trajectory-export`).
 */
import { AgentStoreError } from './agent-store.js';

export type TrajectoryFormat = 'sharegpt' | 'openai-jsonl' | 'atropos';

export interface TrajectoryExportResult {
  format: TrajectoryFormat;
  count: number;
  redacted: boolean;
  jsonl: string;
  includeTranscripts?: boolean;
  webhookStatus?: number;
}

const proRequired = () =>
  new AgentStoreError('Batch RL / fine-tuning trajectory export requires ConclaveHub Pro', 'forbidden');

export async function exportTrajectories(_opts: {
  agentId?: string;
  format?: TrajectoryFormat;
  verifiedOnly?: boolean;
  includeTranscripts?: boolean;
  trainerWebhookUrl?: string;
  limit?: number;
}): Promise<TrajectoryExportResult> {
  throw proRequired();
}
