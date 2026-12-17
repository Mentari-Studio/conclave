/**
 * @fileoverview Multiplayer real-time shared session presence & driver lock stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/web/session-collab.ts` (`multiplayer-sessions`).
 */
import { AgentStoreError } from '../agents/agent-store.js';

export interface CollabParticipant {
  username: string;
  role: 'admin' | 'member' | 'viewer';
  joinedAt: number;
  isDriver: boolean;
}

export interface CollabSessionState {
  sessionId: string;
  driver: string | null;
  participants: CollabParticipant[];
}

const proRequired = () => new AgentStoreError('Multiplayer shared sessions require ConclaveHub Pro', 'forbidden');

export function joinCollabSession(
  _sessionId: string,
  _user: { username: string; role: 'admin' | 'member' | 'viewer' }
): CollabSessionState {
  throw proRequired();
}

export function leaveCollabSession(_sessionId: string, _username: string): CollabSessionState {
  throw proRequired();
}

export function requestCollabControl(
  _sessionId: string,
  _user: { username: string; role: 'admin' | 'member' | 'viewer' }
): CollabSessionState {
  throw proRequired();
}

export function releaseCollabControl(_sessionId: string, _username: string): CollabSessionState {
  throw proRequired();
}

export function getCollabState(_sessionId: string): CollabSessionState {
  throw proRequired();
}

export type CollabWriteCheck =
  | { allow: true }
  | { allow: false; code: 'forbidden' | 'conflict'; driver: string | null; reason: string };

/** CE seam: Community Edition is single-owner, so collab sharing is always off. */
export function canViewCollabSession(_sessionId: string, _username: string): boolean {
  return false;
}

/** CE seam: Community Edition has no driver lock, so owner writes are always allowed. */
export function checkCollabWriteAccess(
  _sessionId: string,
  _user: { username: string; role: string }
): CollabWriteCheck {
  return { allow: true };
}
