# wed_hoc_tap
là 1 trang wed hoc tập tiếng anh

---

# Vocab Pro 3.0 backend foundation

This package is a single Node.js web service: Express serves `public/index.html` at `/` and the account, vocabulary, admin, and AI APIs under `/api/v1`. The v3 HTML is copied into `public/` so cookies and API calls use the same origin. The local Admin screen is still only a client-side convenience; it is not a secure control center.

## Included

- PostgreSQL schema for users, Argon2id password hashes, revocable sessions, admin audit events, and an immutable legacy vocabulary catalog.
- Optional OpenAI Responses API tutor proxy with server-only key, input/output moderation, `store:false`, hashed safety identifier, request/output caps, and per-account daily quota.
- Server-side role checks for admin APIs. Self-registration, when enabled, can only create `STUDENT` accounts.
- HttpOnly, SameSite=Strict session cookie; opaque random session tokens are stored only as SHA-256 hashes.
- Exact Origin checking for mutations, input schemas, request-size cap, Helmet headers, and login/registration throttles.
- Frontend account and AI Tutor screens use same-origin API calls with the HttpOnly session cookie; AI answers are shown in the page and not added to local learning history.
- Session listing/revocation and account lock/role admin endpoints. The API protects the last super-admin from role demotion or account lock; bootstrap refuses to run once one exists.

## Requirements

Use an actively supported Node.js LTS release (22 or 24 at the time this package was prepared), PostgreSQL, and HTTPS for public deployment. Express recommends TLS, brute-force defenses, validated input, and maintained dependencies in its [security guidance](https://expressjs.com/en/advanced/best-practice-security/). See the [Node.js release schedule](https://nodejs.org/en/about/previous-releases).

## Local setup

1. Create an empty PostgreSQL database and a restricted application database role. Use separate migration-owner and runtime roles; the runtime role must have only required table rights (including SELECT-only access to `vocabulary_word`), and must not own the schema. Do not use a database superuser.
2. Copy `.env.example` to `.env`, set `DATABASE_URL`, and keep `ALLOW_PUBLIC_REGISTRATION=false` until you intend to open sign-ups.
3. Install dependencies with `npm install` (review and commit the generated lockfile).
4. Run `npm run migrate` once against the empty database.
5. Run `npm run migrate:vocabulary` once to import the verified, immutable v2 catalog.
6. Run `npm run migrate:ai` to create the AI usage quota table.
7. Create the first administrator in a controlled shell by setting `BOOTSTRAP_EMAIL`, `BOOTSTRAP_PASSWORD` (16+ characters), and optionally `BOOTSTRAP_NAME`, then run `npm run bootstrap:admin`. Clear the password environment variable immediately after.
8. For Google Gemini, set `AI_PROVIDER=gemini` and put `GEMINI_API_KEY` only in the backend environment/secret manager. The default model is `gemini-3.1-flash-lite`; `GEMINI_MODEL` is optional unless you want another supported model. Set `AI_ENABLED=true` only after AI safety/privacy review, guardian permission flows for minors, and provider-side spending limits are ready. Never enter the key in the HTML or share it in chat.
9. Start with `npm start`. The app opens at `http://localhost:3000/`; on a host, set `APP_ORIGIN` to the exact HTTPS address given to the service and `COOKIE_SECURE=true`. Keep the database private. Configure `TRUST_PROXY=1` only when exactly one trusted proxy is in front.

## Render deployment outline

1. Put the contents of this backend folder in a private GitHub repository. Do not upload `.env`, API keys, or database passwords.
2. In Render, create a PostgreSQL database and a Node web service from that repository. Use root directory `.`, build command `npm install`, start command `npm start`, and health check `/api/v1/health`. Render's Node web services accept a port from `PORT` and provide a public service URL.
3. Add `DATABASE_URL` from the Render database connection string; set `NODE_ENV=production`, `COOKIE_SECURE=true`, and keep `AI_ENABLED=false` and `ALLOW_PUBLIC_REGISTRATION=false` initially. The app uses Render's `RENDER_EXTERNAL_URL` as `APP_ORIGIN` when you do not set `APP_ORIGIN` yourself.
4. Run `npm run migrate`, `npm run migrate:vocabulary`, and `npm run migrate:ai` once against the empty database using the migration-owner connection. Then give the runtime service a least-privilege database role.
5. Open the Render service URL. Because Express serves the HTML and API together, the browser requests stay same-origin. The static Netlify copy is not the active app in this setup.
6. Only after the old exposed API keys are revoked and the privacy/safety review is complete, add a newly created key using Render's Environment/Secret settings. Do not put it in GitHub or `public/index.html`.

Render services and database plans have different limits and may have costs; check the plan details before creating resources. Render's free Postgres expires after 30 days and has no backups, while its free web service can sleep after inactivity, so use those only for a throwaway preview—not durable learner data. See [free-tier limits](https://render.com/docs/free), the [Render Express deployment guide](https://render.com/docs/deploy-node-express-app), and [environment secrets guide](https://render.com/docs/configure-environment-variables).

## API sketch

All routes are same-origin under `/api/v1`.

- `GET /health`
- `POST /ai/tutor` (signed-in account; `{mode,prompt}`; requires the selected provider's server-side key, e.g. `GEMINI_API_KEY` when `AI_PROVIDER=gemini`)
- `POST /admin/ai-connection-check` (Admin/Super Admin; makes a small real Gemini request and reports safe configuration/status details without returning the key)
- `GET /vocabulary?unit=1&search=...&limit=50&offset=0` (public, read-only)
- `GET /vocabulary/:id` (public, read-only)
- `POST /auth/register` with `{email,password,displayName}` (requires explicit registration enablement)
- `POST /auth/login` with `{email,password}`
- `GET /auth/me`, `POST /auth/logout`
- `GET /auth/sessions`, `DELETE /auth/sessions/:id`
- `GET /admin/users?limit=50&offset=0&search=...` (Admin/Super Admin)
- `PATCH /admin/users/:id/role` (Super Admin)
- `PATCH /admin/users/:id/lock` (Admin/Super Admin)
- `GET /admin/audit-log` (Super Admin)

Mutating requests require the exact configured `Origin` header. Browser clients should use same-origin `fetch` with `credentials: 'include'`; do not expose this API on an unrelated origin.

## Not complete yet

No email verification, password recovery, invitation delivery, teacher classroom endpoints, progress/XP endpoints, data export/delete workflow, frontend integration, distributed rate limiter, or production deployment is included. Because learner accounts can belong to minors, add a reviewed data-retention and account-deletion policy before collecting real learner data. The current limiter uses process memory and must be replaced with a shared store before running multiple API instances. Admin user search and locks are operational but require product-specific review before public rollout. This package is a foundation, not a production launch approval.

AI requires a key for the selected provider and `AI_ENABLED=true` for learner requests. With `AI_PROVIDER=gemini`, the backend reads `GEMINI_API_KEY` and uses the Gemini OpenAI-compatible endpoint; `GEMINI_MODEL` defaults to `gemini-3.1-flash-lite`. The Admin AI tab has a connection check that makes a small real request to Gemini (and may count toward provider usage); it works even while learner AI is disabled. `AI_DAILY_LIMIT` defaults to 10 requests per account/day; each prompt is capped at 3,000 characters and each answer at 600 output tokens. Requests count against the quota even if the provider is unavailable. Gemini's built-in safety filters are used; prompts are sent to Google, so review provider terms, privacy settings, and guardian permissions before enabling AI for learners. See Google's [OpenAI compatibility guide](https://ai.google.dev/gemini-api/docs/openai) and [model list](https://ai.google.dev/gemini-api/docs/models).

For learners under 18, obtain parent/guardian permission and complete the product's privacy/safety review before enabling the proxy. The endpoint rejects obvious email addresses and phone numbers, but this is not complete personal-data detection. Create a project-scoped, restricted API key; put it only in the backend secret store, never in HTML, source control, or chat. Set provider-side spend alerts/limits because per-account quotas do not cap total organization spend. ChatGPT subscriptions and API billing are separate.

## Data safety

The vocabulary seed is extracted verbatim from the original `BASE` constant in the v2 HTML. It has 192 entries across Units 1–10 in the original order; an exact comparison against the source passed, and the generated manifest includes a SHA-256 integrity check. No IPA or example is invented for entries where the source has none. The seed process refuses to overwrite an existing vocabulary table, and a database trigger rejects updates/deletes.

This package does not import, update, or delete the standalone app's `localStorage` data. Build a separate migration/export flow only after mapping the existing browser backup format, user consent, duplicate handling, and rollback strategy.

