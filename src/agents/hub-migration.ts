/**
 * @fileoverview Hub-to-Member transfer stub (ConclaveHub Pro feature).
 *
 * Moving a self-hosted hub into another hub (or promoting a paired member to become the hub) lives in
 * `conclavehub-pro/`. Community Edition refuses all transfer endpoints.
 */
import { AgentStoreError } from './agent-store.js';

export type HubMigrationBundle = Record<string, unknown>;

export interface HubMigrationImportSummary {
  checked: number;
  missing: string[];
  missingCount: number;
  reissuedTokens?: Record<string, string>;
  [table: string]: number | string[] | Record<string, string> | undefined;
}

export interface HubMigrationPurgeSummary {
  [table: string]: number;
}

export interface HubMigrationPushResult {
  bundle: HubMigrationBundle;
  localCaseNames: string[];
  memberId?: string;
  imported: HubMigrationImportSummary;
  reissuedTokens?: Record<string, string>;
}

export interface HubRedirectRecord {
  hubUrl: string;
  at: number;
  memberTokens?: Record<string, string>;
}

export interface HubMigrationExportForMemberResult {
  takeoverId: string;
  selfMemberId: string;
  oldHubName: string;
  bundle: HubMigrationBundle;
  localCaseNames: string[];
}

export interface HubMigrationPromoteResult {
  newHubUrl: string;
  oldHubUrl: string;
  oldHubMemberId: string;
  imported: HubMigrationImportSummary;
  reissuedCount: number;
  oldHubConfirmed: boolean;
  oldHubPaired: boolean;
  purged?: HubMigrationPurgeSummary;
}

const proRequired = () => new AgentStoreError('Moving a hub to another hub needs ConclaveHub Pro', 'forbidden');

export function readHubRedirect(): HubRedirectRecord | undefined {
  return undefined;
}

export function recordHubRedirect(_hubUrl: string, _memberTokens?: Record<string, string>): void {
  // Pro-only feature; Community Edition does not issue hub redirects.
}

export async function pushHubMigration(_baseUrl: string, _token: string): Promise<HubMigrationPushResult> {
  throw proRequired();
}

export async function importHubMigrationBundle(
  _rawBundle: unknown,
  _memberId: string,
  _opts?: { selfMemberId?: string }
): Promise<HubMigrationImportSummary> {
  throw proRequired();
}

export async function importHubMigrationFile(_raw: unknown): Promise<{ sha256: string; written: boolean }> {
  throw proRequired();
}

export async function purgeOldHubData(_bundle: HubMigrationBundle): Promise<HubMigrationPurgeSummary> {
  throw proRequired();
}

export async function exportHubMigrationForMember(
  _requesterMemberId: string
): Promise<HubMigrationExportForMemberResult> {
  throw proRequired();
}

export async function readHubMigrationFileForMember(
  _raw: unknown
): Promise<{ sha256: string; size: number; data: string }> {
  throw proRequired();
}

export async function confirmHubTakeover(
  _requesterMemberId: string,
  _raw: unknown
): Promise<{ redirected: boolean; pairedAsMember: boolean; purged?: HubMigrationPurgeSummary }> {
  throw proRequired();
}

export async function promoteMemberToHub(
  _cfg: { hubUrl: string; token: string },
  _opts: { newHubUrl: string; removeOldData?: boolean; oldHubName?: string }
): Promise<HubMigrationPromoteResult> {
  throw proRequired();
}
