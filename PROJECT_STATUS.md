# Project status — 2026-12-01

## Completed in this continuation

- Created an independent backend package for accounts, sessions, role-checked admin APIs, and audit events.
- Added PostgreSQL schema and one-time initial-super-admin bootstrap command.
- Kept public registration disabled by default; if enabled, registration assigns only the Student role.
- Added documentation for local setup and the server/client boundary.
- Connected the v3 HTML account and AI Tutor screens to same-origin backend endpoints; the AI panel requires explicit per-request acknowledgement that the text is sent to OpenAI.
- Configured Express to serve the v3 HTML from `public/index.html` and the API from the same origin, suitable for a single Node web service.
- Added optional AI Tutor proxy using the OpenAI SDK, requiring login, moderating input/output, setting `store:false`, keeping the key server-side, and enforcing request and daily limits.
- Extracted 192 source vocabulary entries without edits; added checksum validation, one-time seed, immutable database trigger, and public read-only list/detail endpoints.

## Existing deliverables preserved

- `../THIEN_BAO_VOCAB_PRO_3_SMART_LEARNING.html`: offline-first standalone learning app.
- `../THIEN_BAO_VOCAB_PRO_3_UPGRADE_AUDIT.md`: source audit and larger product roadmap.

## Next implementation sequence

1. Configure PostgreSQL, install and pin dependencies with a lockfile, then run syntax, migration, and API checks.
2. Add email verification, password recovery, invitation flow, shared rate limiter, and account export/deletion.
3. After PostgreSQL is configured, run the one-time seed to load the already source-verified catalog.
4. Add user-scoped review history and server-calculated XP/streaks with idempotency.
5. Create PostgreSQL and deploy this package as one Node web service serving both the HTML and API; complete browser/API integration review.
6. Complete guardian consent, privacy and safety review before setting `AI_ENABLED=true` for learners.
7. Add teacher classrooms, assignments, offline service worker, and release review.

## Checks and limits

The generated vocabulary rows and source order were compared exactly against the original `BASE` constant (192/192 match); the manifest checksum and row count also match. No dependency installation, server startup, PostgreSQL migration, or API runtime checks were run because no database connection is configured. The AI endpoint returns `ai_not_configured` until a fresh valid key is provisioned in the backend environment; the key pasted into chat was not copied or used. The HTML app's browser data has not been imported or modified.
