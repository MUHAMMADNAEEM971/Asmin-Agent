# Opsly (formerly Asmin): notes for Claude

Read `docs/HANDOFF.md` first. It holds the project memory: requirements, decisions, QA status and next steps.

Rules for this repo:
- Keep the two-colour theme (Electric blue `#2432dd` + Lime `#abfb4e`, plus neutrals). Don't add new brand colours. Lime is very light: on light backgrounds use it only as a fill under dark text (`--accent-ink`); use `--accent-text` for green text and `--accent-line` for thin lines, dots and focus rings.
- Strict CSP: no inline `style=""` attributes or inline scripts. Build DOM with `h()` from `public/js/dom.js`, and never use `innerHTML` with user data.
- Never weaken data safety: task updates must send `version`, history and audit stay append-only, deletes are soft by default.
- Before you commit, run `npm run test:unit` and `npm run test:e2e` (6 device profiles). Add a positive **and** a negative test for every new feature.
- Test passwords must pass the password policy: at least 10 characters, letters and numbers, and no part of the email name.
- New API areas go in their own module under `server/routes/` (see twofa, attachments, approvals, reports) instead of growing `server/app.js`.
- Database changes: add columns/tables in `migrate()` in `server/db.js` (only add, never drop), bump `SCHEMA_VERSION`, and keep the backup-before-upgrade step.
