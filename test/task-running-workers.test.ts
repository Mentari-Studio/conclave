import { beforeEach, describe, expect, it } from 'vitest';
import { resetConclaveHubDbForTests } from '../src/agents/conclavehub-db.js';
import { applyTaskEvent, createTask, runningWorkers } from '../src/agents/task-store.js';

beforeEach(() => resetConclaveHubDbForTests());

describe('runningWorkers', () => {
  it('lists the worker sessions of running tasks in one case only', async () => {
    const mk = async (to: string, caseName: string) =>
      (await createTask({ title: 't', brief: `b-${to}-${caseName}`, from: 'mira', to, caseName, depth: 1 })).task;
    const lena = await mk('lena', 'tryout');
    const theo = await mk('theo', 'tryout');
    const other = await mk('arun', 'elsewhere');
    await applyTaskEvent(lena.id, { type: 'start', sessionId: 's-lena', cli: 'claude', now: 2 });
    await applyTaskEvent(other.id, { type: 'start', sessionId: 's-arun', cli: 'claude', now: 2 });
    expect(runningWorkers('tryout')).toEqual([{ agent: 'lena', sessionId: 's-lena' }]);
    expect(theo.state).toBe('queued');
  });
});
