/**
 * @fileoverview Custom emoji (Mattermost parity, Phase 4): small images the owner uploads, used as `:name:`
 * in message text and as reactions. Server-wide like Mattermost; stored as blobs in `conclavehub.db`.
 */

import { AgentStoreError } from './agent-store.js';
import { db } from './conclavehub-db.js';
import { imageMagicMatchesExt } from '../web/routes/session-routes.js';

export const CUSTOM_EMOJI_NAME = /^[a-z0-9_-]{1,32}$/;
/** A reaction key naming a custom emoji: `:name:`. */
export const CUSTOM_EMOJI_REACTION = /^:[a-z0-9_-]{1,32}:$/;
export const MAX_CUSTOM_EMOJI_BYTES = 512 * 1024;
const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export interface CustomEmoji {
  name: string;
  creator: string;
  createdAt: number;
}

export function listCustomEmoji(): CustomEmoji[] {
  return db()
    .prepare('SELECT name, creator, created_at FROM custom_emoji ORDER BY name')
    .all()
    .map((r) => ({ name: String(r.name), creator: String(r.creator), createdAt: Number(r.created_at) }));
}

export function hasCustomEmoji(name: string): boolean {
  return !!db().prepare('SELECT 1 FROM custom_emoji WHERE name = ?').get(name);
}

export function readCustomEmoji(name: string): { mime: string; data: Buffer } | undefined {
  const r = db().prepare('SELECT mime, data FROM custom_emoji WHERE name = ?').get(name);
  return r ? { mime: String(r.mime), data: Buffer.from(r.data as Uint8Array) } : undefined;
}

/** Validates name, size and the image's own bytes (never the filename or Content-Type alone), then stores it. */
export function addCustomEmoji(name: string, fileName: string, data: Buffer, creator: string, now = Date.now()) {
  if (!CUSTOM_EMOJI_NAME.test(name))
    throw new AgentStoreError('Name: 1 to 32 lowercase letters, digits, - or _', 'invalid');
  if (data.length > MAX_CUSTOM_EMOJI_BYTES) throw new AgentStoreError('The image is over 512 KB', 'invalid');
  const ext = (fileName.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
  const mime = MIME[ext];
  if (!mime || !imageMagicMatchesExt(data, ext))
    throw new AgentStoreError('Send a PNG, GIF, JPEG or WebP image', 'invalid');
  if (hasCustomEmoji(name)) throw new AgentStoreError(`:${name}: already exists`, 'conflict');
  db()
    .prepare('INSERT INTO custom_emoji (name, mime, data, creator, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(name, mime, data, creator, now);
  return { name, creator, createdAt: now };
}

export function deleteCustomEmoji(name: string): boolean {
  return Number(db().prepare('DELETE FROM custom_emoji WHERE name = ?').run(name).changes) > 0;
}
