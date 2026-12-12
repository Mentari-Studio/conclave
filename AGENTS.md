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
- **UI Palette & components:** Every colour, spacing, radius, shadow and font of the workspace UI is a token in `src/web/public/ui/tokens.css` (`--ui-*`; Open Props supplies the shadow/easing scales). Shared controls (`.btn`, `.icon-btn`, `.field`, `.panel`, `.badge`, `.tag`, `.chip`, `.pop`, `.menu-pop`) are defined once in `src/web/public/ui/components.css`; page CSS places them but never restyles the base. `npm run check:css-tokens` (CI + pre-push) refuses a raw hex colour anywhere else. Keep the tokens aligned with `Mentari-Studio` / Conclave Cloud (`docs/DESIGN.md`).
- **Workspace page layout:** Use `main.page` for a standalone page, `main.page.wide` for wide lists and tables, or `.pg-main` beside local navigation. The shared frame lives in `src/web/public/conclave/page-layout.css`. Use `PageHead` from `page-controls.js` for the page title, lead, and actions.
