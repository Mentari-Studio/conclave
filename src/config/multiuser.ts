/**
 * @fileoverview Single-owner OSS mode (AGPL-3.0).
 *
 * Multi-user teams, RBAC, and Hub-only Cloud orchestration live in `conclave-pro/`.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { MAX_CONCURRENT_SESSIONS } from './map-limits.js';

export function isMultiUserMode(): boolean {
  return false;
}

export function isHubOnlyMode(): boolean {
  return false;
}

export function getUserSpacesDir(): string {
  return process.env.CONCLAVE_USER_SPACES_DIR || join(homedir(), 'conclave-users');
}

export function userSpacePath(username: string, ...segments: string[]): string {
  return join(getUserSpacesDir(), username, ...segments);
}

export function userCasesDir(username: string): string {
  return join(getUserSpacesDir(), username, 'cases');
}

export function maxUsers(): number {
  return 1;
}

export function maxSessionsPerUser(): number {
  const n = Number(process.env.CONCLAVE_MAX_SESSIONS_PER_USER);
  if (Number.isInteger(n) && n > 0) return n;
  return Math.max(1, Math.floor(MAX_CONCURRENT_SESSIONS / 2));
}
