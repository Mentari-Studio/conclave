# Repository Guidelines

> **ConclaveHub:** see [`docs/conclavehub/ARCHITECTURE.md`](docs/conclavehub/ARCHITECTURE.md) and [`docs/conclavehub/GUIDE.md`](docs/conclavehub/GUIDE.md) for architecture and user docs.

Quick pointers:

- Type check: `tsc --noEmit` · Lint: `npm run lint` · Format: `npm run format:check`
- Tests: `npm test` (the CI gate, safe to run bare) or `npm test -- test/<file>.test.ts` for one file
- Route tests use `app.inject()`; new tests needing a socket bind port 0 (`new WebServer(0, …)` + `boundPort`); mobile tests use `createTestServer()` and read `server.boundPort`
- Branch off `main` for all work; Conventional Commit-style messages (`fix(mobile): ...`)
- Never commit secrets or local state from `~/.conclavehub/`

## Community Edition & Design Rules

- **Single-Owner AGPL-3.0 Only:** This public repo is **ConclaveHub Community Edition** (`maxUsers() === 1`, `isMultiUserMode() === false`). Never add Pro/commercial features here (multi-user RBAC, SSO/OAuth2, S3/R2 backups, audit export, FCM push relay, Zero-VPN TLS relay, or Pro license activation) — those belong in private `conclavehub-pro/`.
- **UI Palette & components:** Every colour, spacing, radius, shadow and font of the workspace UI is a token in `src/web/public/ui/tokens.css` (`--ui-*`; Open Props supplies the shadow/easing scales). Shared controls (`.btn`, `.icon-btn`, `.field`, `.panel`, `.badge`, `.tag`, `.chip`, `.pop`, `.menu-pop`) are defined once in `src/web/public/ui/components.css`; page CSS places them but never restyles the base. `npm run check:css-tokens` (CI + pre-push) refuses a raw hex colour anywhere else. Keep the tokens aligned with `Mentari-Studio` / ConclaveHub Cloud (`docs/DESIGN.md`).
- **Workspace page layout & UX standards:** Follow `../docs/LAYOUT_RULES.md`. Use `main.page`, `main.page.wide`, or `.pg-main` from `src/web/public/conclavehub/page-layout.css` with `PageHead` from `page-controls.js` and generous bottom padding (`clamp(64px, 10vh, 96px)`). Predict input character length before choosing columns: use `.pg-form-grid` / `.pg-grid-2` / `.pg-grid-3` for short/medium fields and peer cards, and keep long-string fields (API keys, URLs, tokens, commands, paths) `.pg-col-full` or 1-column (`Model Providers`). Enforce identical height/sizing across `<input>` and `<select>` controls. In fixed-height inner-scroll panes (Channel, Thread, Editor, Live Room), primary content (`.msgs`, canvas, stage) MUST retain `>= 55%` of pane height at `900px` (`>= 45%` at `720px`); place secondary controls as compact header `.head-tool-btn` triggers or corner pills opening `<dialog class="modal-sheet">` modals. Never use raw browser `alert()`/`confirm()` — use `uiAlert`/`uiConfirm` from `src/web/public/conclavehub/modal.js`. Keep detail config cards tab-scoped, use in-context modals for referenced items, border AI agents on avatars only, inset sidebar utility controls with `<hr>`, and wrap long endpoints/commands in `.code-copy-box`.
