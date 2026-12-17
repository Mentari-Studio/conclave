/**
 * @fileoverview Bi-directional A2UI Live Canvas event store.
 *
 * Sandboxed `/html-view/:cap/*` pages emit structured user actions through the host ConclaveHub
 * frame (`postMessage` -> `POST /api/html-view/:cap/action`), persisted here so agents can
 * inspect interactive user inputs via `canvas_read_events` (or receive wake notifications).
 */
import { randomUUID } from 'node:crypto';
import { getDoc, putDoc } from './conclavehub-db.js';

export interface CanvasEvent {
  id: string;
  cap: string;
  action: string;
  payload: Record<string, unknown>;
  workspaceId?: string;
  at: number;
}

const MAX_EVENTS_PER_CANVAS = 50;

export function recordCanvasEvent(input: {
  cap: string;
  action: string;
  payload?: Record<string, unknown>;
  workspaceId?: string;
}): CanvasEvent {
  const prev = getDoc<CanvasEvent[]>('canvas-event', input.cap) ?? [];
  const ev: CanvasEvent = {
    id: `cev-${randomUUID().slice(0, 10)}`,
    cap: input.cap,
    action: input.action.trim().slice(0, 80),
    payload: input.payload ?? {},
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
    at: Date.now(),
  };
  const next = [...prev, ev].slice(-MAX_EVENTS_PER_CANVAS);
  putDoc('canvas-event', input.cap, next, ev.at);
  return ev;
}

export function listCanvasEvents(cap: string, since = 0): CanvasEvent[] {
  const list = getDoc<CanvasEvent[]>('canvas-event', cap) ?? [];
  return since > 0 ? list.filter((e) => e.at > since) : list;
}
