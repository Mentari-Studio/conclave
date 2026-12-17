/**
 * @fileoverview ConclaveHub OSS license stub (single-owner AGPL-3.0).
 *
 * Commercial Pro features (multi-user RBAC, SSO, S3 backups, FCM push relay,
 * Zero-VPN TLS relay) live in `conclavehub-pro/`.
 */

import { z } from 'zod';

export const LICENSE_KEY_PREFIX = 'conclavehub_pro_v1.';
export const DEFAULT_LICENSE_PUBLIC_KEY = '';

export type LicenseTier = 'free' | 'pro' | 'team' | 'cloud';

export const LicensePayloadSchema = z.object({
  tier: z.enum(['free', 'pro', 'team', 'cloud']),
  maxUsers: z.number().int().min(1).max(100_000),
  features: z.array(z.string()).default([]),
  issuedTo: z.string().max(200).optional(),
  issuedAt: z.number().optional(),
  expiresAt: z.number().nullable().optional(),
});
export type LicensePayload = z.infer<typeof LicensePayloadSchema>;

export interface LicenseStatus {
  active: boolean;
  tier: LicenseTier;
  maxUsers: number;
  features: string[];
  issuedTo?: string;
  issuedAt?: number;
  expiresAt?: number | null;
  source: 'env' | 'file' | 'none';
  maskedKey?: string;
  error?: string;
}

const FREE_STATUS: LicenseStatus = {
  active: false,
  tier: 'free',
  maxUsers: 1,
  features: [],
  source: 'none',
};

export function isLicenseEnforced(): boolean {
  return true;
}

export function maskLicenseKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 24) return `${trimmed.slice(0, 12)}...`;
  return `${trimmed.slice(0, 18)}...${trimmed.slice(-6)}`;
}

export function signLicenseKey(_payload: LicensePayload, _privateKeyPem: string): string {
  throw new Error('ConclaveHub Pro required to sign commercial license keys');
}

export function verifyLicenseKey(
  _rawKey: string,
  _publicKeyPem?: string,
  _now?: number
): Omit<LicenseStatus, 'source'> {
  return {
    active: false,
    tier: 'free',
    maxUsers: 1,
    features: [],
    error: 'ConclaveHub Pro runtime required for commercial license activation',
  };
}

export function getRawLicenseKey(): string | null {
  return null;
}

export function getLicenseStatus(_now?: number): LicenseStatus {
  return FREE_STATUS;
}

export function hasProFeature(_feature: string): boolean {
  return false;
}

export async function saveLicenseKey(_key: string): Promise<LicenseStatus> {
  throw new Error('ConclaveHub Pro runtime required for commercial license activation');
}

export async function clearLicenseKey(): Promise<void> {}
