# Repository Guidelines

> **Conclave:** see [`docs/conclave/ARCHITECTURE.md`](docs/conclave/ARCHITECTURE.md) and [`docs/conclave/GUIDE.md`](docs/conclave/GUIDE.md) for architecture and user docs.

Quick pointers:

- Type check: `tsc --noEmit` · Lint: `npm run lint` · Format: `npm run format:check`
- Tests: `npm test` (the CI gate, safe to run bare) or `npm test -- test/<file>.test.ts` for one file
- Route tests use `app.inject()`; new tests needing a socket bind port 0 (`new WebServer(0, …)` + `boundPort`); mobile tests use `createTestServer()` and read `server.boundPort`
- Branch off `main` for all work; Conventional Commit-style messages (`fix(mobile): ...`)
- Never commit secrets or local state from `~/.conclave/`

## Community Edition & Design Rules

- **Single-Owner AGPL-3.0 Only:** This public repo is **Conclave Community Edition** (`maxUsers() === 1`, `isMultiUserMode() === false`). Never add Pro/commercial features here (multi-user RBAC, SSO/OAuth2, S3/R2 backups, audit export, FCM push relay, Zero-VPN TLS relay, or Pro license activation) — those belong in private `conclave-pro/`.
- **UI Palette:** Keep `src/web/public/conclave/style.css` tokens (`--bg: #ffffff`, `--chrome: #0e2a30`, `--accent: #0b7480`, `--brand: #f0b44c`) aligned with `Mentari-Studio` / Conclave Cloud.
