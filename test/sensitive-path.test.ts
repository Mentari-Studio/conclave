/**
 * @fileoverview The shared sensitive-path blocklist (`src/web/sensitive-path.ts`).
 *
 * This list guards every browser-facing file surface: workspace download,
 * cross-workspace attachment registration, raw/preview serving, and the
 * filesystem path picker.
 *
 * It became load-bearing when the picker gained `showHidden` (issue #221).
 * Before that, the picker refused any path with a dot-prefixed segment, so most
 * of the credential locations below were unreachable by construction and the
 * list only had to cover secrets that sit in plain sight. Opting into hidden
 * entries removes that accident, which is why each entry is pinned here: a
 * pattern silently dropped in a refactor would re-expose a real token.
 *
 * The list is a BLOCKLIST by design (cross-workspace attachment is a supported
 * feature), so the "stays attachable" cases matter just as much: over-blocking
 * breaks the publish skill and the review-card loop.
 */
import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { isSensitivePath } from '../src/web/sensitive-path.js';

const HOME = '/home/dev';
const dotenvPaths: Array<[string, string]> = [
  ['dotenv', '/srv/app/.env'],
  ['local dotenv', '/srv/app/.env.local'],
  ['suffixed dotenv', '/srv/app/.env.production'],
  // Deliberate: `.env.*` is blocked wholesale for downloads and attachments, so even a
  // committed `.env.example` is refused rather than risking the one repo whose "example"
  // holds a live key. Only the File Viewer editor lifts it (`allowDotenv`), and only for
  // a file the same user already reads in the preview.
  ['a dotenv example', '/srv/app/.env.example'],
  ['nested dotenv', '/srv/app/sub/dir/.env'],
];

describe('isSensitivePath', () => {
  describe('blocks', () => {
    const blocked: Array<[string, string]> = [
      ['system shadow file', '/etc/shadow'],
      ['system gshadow file', '/etc/gshadow'],
      ['BSD master password db', '/etc/master.passwd'],

      ['ssh keys in home', `${HOME}/.ssh/id_ed25519`],
      // Not only under homedir(): a deploy key in a project is the same secret,
      // and the old homedir()-anchored pattern was captured at module load.
      ['ssh keys anywhere', '/srv/deploy/.ssh/id_rsa'],
      ['gpg keyring', `${HOME}/.gnupg/private-keys-v1.d/key.key`],

      ...dotenvPaths,

      ['generic credentials file', '/srv/app/credentials'],
      ['json credentials', '/srv/app/credentials.json'],
      ['toml credentials', '/srv/app/credentials.toml'],
      ['aws credentials', `${HOME}/.aws/credentials`],
      ['aws config', `${HOME}/.aws/config`],
      ['aws sso cache', `${HOME}/.aws/sso/cache/abc.json`],
      ['legacy gcloud credential db', `${HOME}/.gcloud/credentials.db`],
      ['modern gcloud config tree', `${HOME}/.config/gcloud/application_default_credentials.json`],
      ['azure profile', `${HOME}/.azure/accessTokens.json`],
      ['docker registry auth', `${HOME}/.docker/config.json`],
      ['kubernetes context', `${HOME}/.kube/config`],

      ['npm token', `${HOME}/.npmrc`],
      ['yarn token', `${HOME}/.yarnrc.yml`],
      ['git credential store', `${HOME}/.git-credentials`],
      ['gh cli token', `${HOME}/.config/gh/hosts.yml`],
      ['hub CLI token', `${HOME}/.config/hub`],
      ['netrc', `${HOME}/.netrc`],
      ['windows netrc', `${HOME}/_netrc`],
      ['pypi token', `${HOME}/.pypirc`],
      ['rubygems token', `${HOME}/.gem/credentials`],
      ['cargo token', `${HOME}/.cargo/credentials.toml`],
      ['terraform cli config', `${HOME}/.terraformrc`],
      ['terraform credentials dir', `${HOME}/.terraform.d/credentials.tfrc.json`],

      ['postgres password file', `${HOME}/.pgpass`],
      ['mysql client config', `${HOME}/.my.cnf`],

      ['claude oauth token', `${HOME}/.claude/.credentials.json`],
      ['conclavehub hook secret', `${HOME}/.conclavehub/hook-secret`],
      ['conclavehub user table', `${HOME}/.conclavehub/users.json`],
      ['conclavehub hook secret on a named instance', `${HOME}/.conclavehub-beta/hook-secret`],
      // state.json persists SessionState.envOverrides, and the env allowlist
      // admits key-shaped names (GEMINI_API_KEY, CLAUDE_CODE_*), so it can hold
      // a live credential. Named once .json became previewable from outside the
      // workspace.
      ['conclavehub state file', `${HOME}/.conclavehub/state.json`],
      ['conclavehub state file on a named instance', `${HOME}/.conclavehub-beta/state.json`],
      ['conclavehub state sibling (same payload)', `${HOME}/.conclavehub/state-inner.json`],
      // settings.json holds voiceSettings.apiKey by schema; push-keys.json holds
      // the VAPID PRIVATE key; intents.json is 0600 because captured prompts can
      // contain secrets and is deliberately kept out of /api/search.
      ['conclavehub settings (Deepgram key)', `${HOME}/.conclavehub/settings.json`],
      ['conclavehub push keys (VAPID private)', `${HOME}/.conclavehub/push-keys.json`],
      ['conclavehub intent profiles', `${HOME}/.conclavehub/intents.json`],
      ['conclavehub intents on a named instance', `${HOME}/.conclavehub-beta/intents.json`],
      ['conclavehub agent inbox snapshot', `${HOME}/.conclavehub/agent-inbox.json`],
      // The edit history stores hold every diff an agent wrote (keys and .env
      // contents included): 0600 and kept out of /api/search like intents.json.
      ['conclavehub edit history store', `${HOME}/.conclavehub/edit-history/s1.json`],
      ['conclavehub edit history on a named instance', `${HOME}/.conclavehub-beta/edit-history/s1.json`],
      // Credentials outside settings.json, and the backups that copy all of these.
      ['conclavehub Discord bot token', `${HOME}/.conclavehub/discord.json`],
      ['conclavehub Discord token on a named instance', `${HOME}/.conclavehub-beta/discord.json`],
      ['conclavehub webhook URL', `${HOME}/.conclavehub/webhook.json`],
      ['conclavehub custom endpoint API keys', `${HOME}/.conclavehub/custom-model-hosts.json`],
      ['a generated custom model config', `${HOME}/.conclavehub/custom-model-configs/s1/opencode.json`],
      ['a backed-up user list', `${HOME}/.conclavehub/backups/config/cfg-20261104-120000/users.json`],
      ['a backed-up settings file', `${HOME}/.conclavehub/backups/config/cfg-20261104-120000/settings.json`],
    ];

    it.each(blocked)('blocks the %s', (_label, path) => {
      expect(isSensitivePath(path)).toBe(true);
    });

    it.each(blocked.filter(([, path]) => !dotenvPaths.some(([, dotenv]) => dotenv === path)))(
      'still blocks the %s with allowDotenv:true',
      (_label, path) => {
        expect(isSensitivePath(path, { allowDotenv: true })).toBe(true);
      }
    );
  });

  describe('dotenv opt-in', () => {
    it.each(dotenvPaths)('blocks the %s with allowDotenv:false', (_label, path) => {
      expect(isSensitivePath(path, { allowDotenv: false })).toBe(true);
    });

    it.each(dotenvPaths)('blocks the %s with empty options', (_label, path) => {
      expect(isSensitivePath(path, {})).toBe(true);
    });

    it.each(dotenvPaths)('allows the %s with allowDotenv:true', (_label, path) => {
      expect(isSensitivePath(path, { allowDotenv: true })).toBe(false);
    });

    it.each([
      '/home/u/.ssh/.env',
      '/home/u/.gnupg/.env.local',
      '/home/u/.config/gh/.env',
      '/home/u/.azure/.env',
      '/home/u/.conclavehub/backups/cfg-20260101-000000/.env',
    ])('still blocks dotenv inside sensitive tree %s', (path) => {
      expect(isSensitivePath(path, { allowDotenv: true })).toBe(true);
    });

    describe.each([
      ['default', undefined],
      ['empty options', {}],
      ['allowDotenv:false', { allowDotenv: false }],
      ['allowDotenv:true', { allowDotenv: true }],
    ])('ConclaveHub login files with %s', (_label, options) => {
      it.each([
        '/home/u/.conclavehub/.env',
        '/home/u/.conclavehub-dev/.env',
        '/home/u/.conclavehub-beta/.env',
        '/srv/x/.conclavehub/.env',
        // The editor's name rule lowercases, and on a case-insensitive filesystem (the macOS
        // default) these two ARE the file above.
        '/home/u/.conclavehub/.ENV',
        '/home/u/.CONCLAVEHUB/.env',
        '/home/u/.ConclaveHub-Dev/.Env',
      ])('blocks %s', (path) => {
        expect(isSensitivePath(path, options)).toBe(true);
      });
    });
  });

  describe('leaves ordinary files attachable', () => {
    const allowed: Array<[string, string]> = [
      ['a source file', '/srv/app/src/index.ts'],
      ['a readme', '/srv/app/README.md'],
      ['a dotfile that carries no secret', '/srv/app/.gitignore'],
      ['a hidden CI directory', '/srv/app/.github/workflows/ci.yml'],
      // The publish skill and the review-card loop attach from these trees, so
      // only their named secret members are blocked, never the whole tree.
      ['a conclavehub screenshot', `${HOME}/.conclavehub/screenshots/shot.png`],
      ['a conclavehub lifecycle log', `${HOME}/.conclavehub/session-lifecycle.jsonl`],
      ['a claude transcript', `${HOME}/.claude/projects/proj/session.jsonl`],
      ['a claude team inbox', `${HOME}/.claude/teams/alpha/inboxes/bob.json`],
      // isUnderTree-style separator awareness: a sibling name that merely starts
      // with a blocked segment must not be caught.
      ['an unrelated sshd notes file', '/srv/notes/.sshd-setup.md'],
      ['a file named credentials-policy.md', '/srv/app/credentials-policy.md'],
    ];

    it.each(allowed)('allows %s', (_label, path) => {
      expect(isSensitivePath(path)).toBe(false);
    });

    it.each(allowed)('still allows %s with allowDotenv:true', (_label, path) => {
      expect(isSensitivePath(path, { allowDotenv: true })).toBe(false);
    });
  });

  it('matches on the resolved path, so callers must realpath first', () => {
    // The function itself is pure string matching; this pins the contract its
    // docblock states, which every caller depends on.
    expect(isSensitivePath('/srv/app/looks-innocent')).toBe(false);
    expect(isSensitivePath(`${HOME}/.ssh/looks-innocent`)).toBe(true);
  });

  describe('home-anchored Claude config (credential-bearing by schema)', () => {
    // ~/.claude/settings.json can hold `env: {ANTHROPIC_API_KEY}` and
    // `apiKeyHelper` by schema (settings.local.json shares it), and
    // ~/.claude.json holds account/OAuth-adjacent state. These are anchored to
    // the REAL homedir, read at CHECK time — test/setup.ts points HOME at a
    // per-file fixture, so a homedir() captured at module load would be a
    // different directory than the one this suite resolves.
    const home = homedir();

    it.each([
      ['claude account state', `${home}/.claude.json`],
      ['claude user settings', `${home}/.claude/settings.json`],
      ['claude user local settings', `${home}/.claude/settings.local.json`],
    ])('blocks the %s', (_label, path) => {
      expect(isSensitivePath(path)).toBe(true);
    });

    it.each(['.claude.json', '.claude/settings.json', '.claude/settings.local.json'])(
      'still blocks home-anchored %s with allowDotenv:true',
      (relativePath) => {
        expect(isSensitivePath(`${homedir()}/${relativePath}`, { allowDotenv: true })).toBe(true);
      }
    );

    // A blanket `/\.claude\/settings\.json$/` would also catch every CASE-level
    // settings file, which users legitimately view and edit in the File Viewer
    // (model override, hooks) — the home anchor is what keeps those servable.
    it.each([
      ['a case-level .claude/settings.json', '/srv/app/.claude/settings.json'],
      ['a case-level .claude/settings.local.json', '/srv/app/.claude/settings.local.json'],
      ['a .claude/settings.json under some OTHER home', `${HOME}/.claude/settings.json`],
      ['a .claude.json under some OTHER home', `${HOME}/.claude.json`],
    ])('keeps %s servable', (_label, path) => {
      expect(isSensitivePath(path)).toBe(false);
    });
  });
});
