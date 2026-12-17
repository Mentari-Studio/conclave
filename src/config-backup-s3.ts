/**
 * @fileoverview S3 / R2 encrypted backup stub (ConclaveHub Pro feature).
 */

export interface S3BackupConfig {
  configured: boolean;
  endpoint: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
  region: string;
  prefix: string;
  encryptionKey: string;
}

export function getS3BackupConfig(): S3BackupConfig {
  return {
    configured: false,
    endpoint: '',
    bucket: '',
    accessKey: '',
    secretKey: '',
    region: 'auto',
    prefix: 'conclavehub-backups/',
    encryptionKey: '',
  };
}

export function encryptBackupPayload(_plaintext: Buffer, _secret: string): Buffer {
  throw new Error('ConclaveHub Pro required for encrypted S3/R2 backups');
}

export function decryptBackupPayload(_blob: Buffer, _secret: string): Buffer {
  throw new Error('ConclaveHub Pro required for encrypted S3/R2 backups');
}

export function signS3Request(_opts: Record<string, unknown>): Record<string, string> {
  throw new Error('ConclaveHub Pro required for encrypted S3/R2 backups');
}

export function bundleConfigFiles(_dataDir: string): { files: Record<string, string>; createdAt: number } {
  return { files: {}, createdAt: Date.now() };
}

export async function uploadEncryptedBackupToS3(
  _dataDir: string,
  _cfg?: S3BackupConfig
): Promise<{ key: string; bytes: number; filesCount: number }> {
  throw new Error('ConclaveHub Pro required for encrypted S3/R2 backups');
}

export async function listS3Backups(_cfg?: S3BackupConfig): Promise<Array<{ key: string; size: number }>> {
  return [];
}

export async function restoreEncryptedBackupFromS3(
  _dataDir: string,
  _objectKey: string,
  _cfg?: S3BackupConfig
): Promise<{ key: string; restoredFiles: string[] }> {
  throw new Error('ConclaveHub Pro required for encrypted S3/R2 backups');
}
