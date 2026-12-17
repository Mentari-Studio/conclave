/**
 * @fileoverview Host-to-Member transfer stub (ConclaveHub Pro feature).
 *
 * Moving a self-hosted host into another host (or promoting a paired member to become the host) lives in
 * `conclavehub-pro/`. Community Edition refuses all transfer endpoints.
 */
import { AgentStoreError } from './agent-store.js';

export type HostMigrationBundle = Record<string, unknown>;

export interface HostMigrationImportSummary {
  checked: number;
  missing: string[];
  missingCount: number;
  reissuedTokens?: Record<string, string>;
  [table: string]: number | string[] | Record<string, string> | undefined;
}

export interface HostMigrationPurgeSummary {
  [table: string]: number;
}

export interface HostMigrationPushResult {
  bundle: HostMigrationBundle;
  localCaseNames: string[];
  memberId?: string;
  imported: HostMigrationImportSummary;
  reissuedTokens?: Record<string, string>;
}

export interface HostRedirectRecord {
  hostUrl: string;
  at: number;
  memberTokens?: Record<string, string>;
}

export interface HostMigrationExportForMemberResult {
  takeoverId: string;
  selfMemberId: string;
  oldHostName: string;
  bundle: HostMigrationBundle;
  localCaseNames: string[];
}

export interface HostMigrationPromoteResult {
  newHostUrl: string;
  oldHostUrl: string;
  oldHostMemberId: string;
  imported: HostMigrationImportSummary;
  reissuedCount: number;
  oldHostConfirmed: boolean;
  oldHostPaired: boolean;
  purged?: HostMigrationPurgeSummary;
}

const proRequired = () => new AgentStoreError('Moving a host to another host needs ConclaveHub Pro', 'forbidden');

export function readHostRedirect(): HostRedirectRecord | undefined {
  return undefined;
}

export function recordHostRedirect(_hostUrl: string, _memberTokens?: Record<string, string>): void {
  // Pro-only feature; Community Edition does not issue host redirects.
}

export async function pushHostMigration(_baseUrl: string, _token: string): Promise<HostMigrationPushResult> {
  throw proRequired();
}

export async function importHostMigrationBundle(
  _rawBundle: unknown,
  _memberId: string,
  _opts?: { selfMemberId?: string }
): Promise<HostMigrationImportSummary> {
  throw proRequired();
}

export async function importHostMigrationFile(_raw: unknown): Promise<{ sha256: string; written: boolean }> {
  throw proRequired();
}

export async function purgeOldHostData(_bundle: HostMigrationBundle): Promise<HostMigrationPurgeSummary> {
  throw proRequired();
}

export async function exportHostMigrationForMember(
  _requesterMemberId: string
): Promise<HostMigrationExportForMemberResult> {
  throw proRequired();
}

export async function readHostMigrationFileForMember(
  _raw: unknown
): Promise<{ sha256: string; size: number; data: string }> {
  throw proRequired();
}

export async function confirmHostTakeover(
  _requesterMemberId: string,
  _raw: unknown
): Promise<{ redirected: boolean; pairedAsMember: boolean; purged?: HostMigrationPurgeSummary }> {
  throw proRequired();
}

export async function promoteMemberToHost(
  _cfg: { hostUrl: string; token: string },
  _opts: { newHostUrl: string; removeOldData?: boolean; oldHostName?: string }
): Promise<HostMigrationPromoteResult> {
  throw proRequired();
}
