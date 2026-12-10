/**
 * @fileoverview Hub-to-Member transfer stub (Conclave Pro feature).
 *
 * Moving a self-hosted hub into another hub lives in `conclave-pro/`. Community Edition refuses both
 * sides: sending (`/api/member/convert-from-hub`) and receiving (`/api/hub/m/migrate`, `/api/hub/m/migrate/file`).
 */
import { AgentStoreError } from './agent-store.js';

export type HubMigrationBundle = Record<string, unknown>;

export interface HubMigrationImportSummary {
  checked: number;
  missing: string[];
  missingCount: number;
  [table: string]: number | string[];
}

export interface HubMigrationPurgeSummary {
  [table: string]: number;
}

export interface HubMigrationPushResult {
  bundle: HubMigrationBundle;
  localCaseNames: string[];
  memberId?: string;
  imported: HubMigrationImportSummary;
}

const proRequired = () => new AgentStoreError('Moving a hub to another hub needs Conclave Pro', 'forbidden');

export async function pushHubMigration(_baseUrl: string, _token: string): Promise<HubMigrationPushResult> {
  throw proRequired();
}

export async function importHubMigrationBundle(
  _rawBundle: unknown,
  _memberId: string
): Promise<HubMigrationImportSummary> {
  throw proRequired();
}

export async function importHubMigrationFile(_raw: unknown): Promise<{ sha256: string; written: boolean }> {
  throw proRequired();
}

export async function purgeOldHubData(_bundle: HubMigrationBundle): Promise<HubMigrationPurgeSummary> {
  throw proRequired();
}
