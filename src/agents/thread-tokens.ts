/** Reported input and output tokens attributed to the thread that initiated the work. */
import { getDoc, putDoc, tx } from './conclavehub-db.js';
import type { TaskOrigin } from './task-store.js';

interface Usage {
  tokens: number;
  limit: number | null;
}

export const THREAD_TOKEN_LIMIT = 'Thread token limit reached';
const keyOf = (o: TaskOrigin) => JSON.stringify([o.workspace, o.channel, o.thread]);
const reached = ({ limit, tokens }: Usage) => limit !== null && tokens >= limit;

export function threadTokens(origin: TaskOrigin) {
  const usage = getDoc<Usage>('thread-token-usage', keyOf(origin)) ?? { tokens: 0, limit: null };
  return { ...usage, reached: reached(usage) };
}

export function setThreadTokenLimit(origin: TaskOrigin, limit: number | null) {
  return tx(() => {
    const before = threadTokens(origin);
    const usage = { tokens: before.tokens, limit };
    putDoc('thread-token-usage', keyOf(origin), usage);
    return { ...usage, reached: reached(usage), crossed: !before.reached && reached(usage) };
  });
}

/** Retransmitted samples are idempotent. Some engines revise a message's usage as it streams. */
export function recordThreadTokens(origin: TaskOrigin, event: string, count: number): TaskOrigin | undefined {
  if (!Number.isSafeInteger(count) || count <= 0) return;
  return tx(() => {
    const prior = getDoc<{ origin: TaskOrigin; count: number }>('thread-token-event', event);
    if (prior && count <= prior.count) return;
    const attributed = prior?.origin ?? origin;
    const before = threadTokens(attributed);
    const usage = { tokens: before.tokens + count - (prior?.count ?? 0), limit: before.limit };
    putDoc('thread-token-event', event, { origin: attributed, count });
    putDoc('thread-token-usage', keyOf(attributed), usage);
    return !before.reached && reached(usage) ? attributed : undefined;
  });
}
