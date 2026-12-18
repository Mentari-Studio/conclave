/** Conclave -> ConclaveHub rename: an existing data dir and conclave.db are carried over once, never overwritten. */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrateLegacyDataDir } from '../src/config/instance.js';
import { migrateLegacyDbFile } from '../src/agents/conclavehub-db.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'conclavehub-legacy-'));

describe('legacy data migration', () => {
  it('moves ~/.conclave to ~/.conclavehub when only the old dir exists', () => {
    const root = tmp();
    mkdirSync(join(root, '.conclave'));
    writeFileSync(join(root, '.conclave', 'state.json'), '{"a":1}');
    migrateLegacyDataDir(join(root, '.conclavehub'), join(root, '.conclave'));
    expect(readFileSync(join(root, '.conclavehub', 'state.json'), 'utf-8')).toBe('{"a":1}');
    expect(existsSync(join(root, '.conclave'))).toBe(false);
  });

  it('leaves both dirs alone when the new one already exists', () => {
    const root = tmp();
    mkdirSync(join(root, '.conclave'));
    mkdirSync(join(root, '.conclavehub'));
    migrateLegacyDataDir(join(root, '.conclavehub'), join(root, '.conclave'));
    expect(existsSync(join(root, '.conclave'))).toBe(true);
  });

  it('renames conclave.db with its -wal and -shm, and never overwrites conclavehub.db', () => {
    const dir = tmp();
    for (const s of ['', '-wal', '-shm']) writeFileSync(join(dir, `conclave.db${s}`), `old${s}`);
    migrateLegacyDbFile(join(dir, 'conclavehub.db'), join(dir, 'conclave.db'));
    for (const s of ['', '-wal', '-shm'])
      expect(readFileSync(join(dir, `conclavehub.db${s}`), 'utf-8')).toBe(`old${s}`);

    writeFileSync(join(dir, 'conclave.db'), 'stale');
    migrateLegacyDbFile(join(dir, 'conclavehub.db'), join(dir, 'conclave.db'));
    expect(readFileSync(join(dir, 'conclavehub.db'), 'utf-8')).toBe('old');
  });
});
