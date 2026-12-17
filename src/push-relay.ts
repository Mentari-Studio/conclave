/**
 * @fileoverview Mobile FCM Push Relay stub (ConclaveHub Pro feature).
 */

export type MobilePushPlatform = 'android-fcm' | 'android-unifiedpush';

export interface MobilePushTokenRecord {
  owner: string;
  token: string;
  platform: MobilePushPlatform;
  deviceName?: string;
  registeredAt: number;
}

export interface MobilePushMessage {
  title: string;
  body: string;
  sessionId?: string;
  kind?: 'approval' | 'error' | 'summary' | 'info';
  data?: Record<string, string>;
}

export async function registerMobilePushToken(
  _owner: string,
  _input: { token: string; platform?: MobilePushPlatform; deviceName?: string }
): Promise<MobilePushTokenRecord> {
  throw new Error('ConclaveHub Pro required for mobile push relay');
}

export async function unregisterMobilePushToken(_owner: string, _token: string): Promise<boolean> {
  return false;
}

export function listMobilePushTokens(_owner?: string): MobilePushTokenRecord[] {
  return [];
}

export async function sendMobilePushRelay(
  _owner: string | undefined,
  _msg: MobilePushMessage
): Promise<{ sent: number; failed?: number; skippedReason?: string }> {
  return { sent: 0, skippedReason: 'pro_required' };
}
