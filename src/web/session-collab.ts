/**
 * @fileoverview Multiplayer real-time shared session presence & driver lock stub (Conclave Pro feature).
 *
 * Full implementation lives in `conclave-pro/src/web/session-collab.ts` (`multiplayer-sessions`).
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

const proRequired = () => new AgentStoreError('Multiplayer shared sessions require Conclave Pro', 'forbidden');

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
