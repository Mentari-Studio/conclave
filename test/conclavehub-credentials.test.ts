/**
 * @fileoverview The one credential reader `conclavehub attach`, `conclavehub tui` and
 * `conclavehub agent` share: env first, the data dir's `.env` as the fallback.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { basicAuthHeader, readConclaveHubCredentials, readConclaveHubEnvFile } from '../src/conclavehub-credentials.js';

describe('readConclaveHubCredentials', () => {
  let dir: string;
  const saved = { user: process.env.CONCLAVEHUB_USERNAME, pass: process.env.CONCLAVEHUB_PASSWORD };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'conclavehub-cred-'));
    delete process.env.CONCLAVEHUB_USERNAME;
    delete process.env.CONCLAVEHUB_PASSWORD;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (saved.user === undefined) delete process.env.CONCLAVEHUB_USERNAME;
    else process.env.CONCLAVEHUB_USERNAME = saved.user;
    if (saved.pass === undefined) delete process.env.CONCLAVEHUB_PASSWORD;
    else process.env.CONCLAVEHUB_PASSWORD = saved.pass;
  });

  it('falls back to the .env file, quotes and an export prefix stripped, default user admin', () => {
    const env = join(dir, '.env');
    writeFileSync(env, '# a comment\nnot an assignment\nexport CONCLAVEHUB_PASSWORD="hunter2"\n');
    expect(readConclaveHubCredentials(env)).toEqual({ username: 'admin', password: 'hunter2' });
  });

  it('prefers the environment over the file', () => {
    const env = join(dir, '.env');
    writeFileSync(env, 'CONCLAVEHUB_USERNAME=file\nCONCLAVEHUB_PASSWORD=file-pass\n');
    process.env.CONCLAVEHUB_USERNAME = 'envuser';
    process.env.CONCLAVEHUB_PASSWORD = 'env-pass';
    expect(readConclaveHubCredentials(env)).toEqual({ username: 'envuser', password: 'env-pass' });
  });

  it('an absent file means no password, and no header to send', () => {
    const creds = readConclaveHubCredentials(join(dir, 'missing'));
    expect(creds).toEqual({ username: 'admin' });
    expect(basicAuthHeader(creds)).toBeUndefined();
    expect(readConclaveHubEnvFile(join(dir, 'missing'))).toEqual({});
  });

  it('takes an explicit environment, field by field', () => {
    const env = join(dir, '.env');
    writeFileSync(env, 'CONCLAVEHUB_USERNAME=joe\n');
    expect(readConclaveHubCredentials(env, { CONCLAVEHUB_PASSWORD: 'pw' })).toEqual({
      username: 'joe',
      password: 'pw',
    });
  });

  it('builds a Basic header from a password', () => {
    expect(basicAuthHeader({ username: 'joe', password: 'pw' })).toBe(
      `Basic ${Buffer.from('joe:pw').toString('base64')}`
    );
  });
});
