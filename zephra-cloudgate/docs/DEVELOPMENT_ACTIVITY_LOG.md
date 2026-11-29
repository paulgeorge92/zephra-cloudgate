# Development activity log

This is an append-only operational record for meaningful repository work. It complements `CHANGELOG.md`: the changelog describes release-relevant outcomes, while this log records implementation and maintenance activity. Do not record secrets, tokens, personal data, or raw production log content.

## Entry format

```md
## YYYY-MM-DD — short activity title

- Scope: files/features touched
- Work: factual summary of what changed or was investigated
- Validation: commands/tests run and outcome, or `not run` with reason
- Follow-up: known risk or next action, if any
```

## 2026-10-13 — Repository knowledge baseline

- Scope: developer documentation only (`AGENTS.md`, `CHANGELOG.md`, `docs/MEMORY_BANK.md`, this file).
- Work: inspected runtime wiring, UI routes, API modules, Prisma schema/migrations, scripts, Docker configuration, git history, and current worktree state; created durable onboarding and maintenance context.
- Validation: documentation cross-checked against source and commits `c2f6c7d`, `97b3625`, `d916e4c`, and `be648c1`; no runtime behavior changed.
- Follow-up: keep the memory bank aligned with the actively evolving R2, notification, import, and log-ingestion work.

## 2026-10-13 — PowerShell execution utility documented

- Scope: `server/backend/utils/powershell.ts`, developer documentation.
- Work: recorded the utility's platform executable selection, non-interactive process options, JSON-only output contract, error behavior, and command-injection considerations in the memory bank.
- Validation: reviewed the source implementation; no runtime behavior changed.
- Follow-up: use fixed PowerShell command templates with validated arguments and add direct unit tests when the first feature adopts this utility.

## 2026-11-28 — Full repository architecture memory bank

- Scope: documentation (`memory-bank/*.md`, `CHANGELOG.md`, this activity log).
- Work: reviewed the current `src`, `server`, `prisma`, configuration, scripts, Docker/release tooling, existing documentation, Git history, and active working-tree state; documented runtime architecture, UI/backend design, complete Prisma ownership model, build/release process, consolidated feature history, development guardrails, and current schema/import/log/R2/testing risks.
- Validation: cross-checked controller routes, API client calls, Nest module composition, Cloudflare adapter paths, Prisma schema/migrations, package scripts, and historical commits; no runtime source or generated artifact changed.
- Follow-up: align migrations and `db:init` with `Notification`, activate or remove the incomplete import module, make log ingestion idempotent, and replace the static logs screen with an intentional data source.

## 2026-06-28 — Cloudflare log import cron job

- Scope: cron module, Cloudflare log persistence, migrations, release tooling.
- Work: added the committed log-import scheduling feature and its database support (commit `be648c1`).
- Validation: not reconstructed from historical commit metadata.

## 2026-06-26 — Single-port deployment

- Scope: custom server deployment model.
- Work: changed the committed runtime to serve Next.js and NestJS through one port (commit `d916e4c`).
- Validation: not reconstructed from historical commit metadata.

## 2026-11-28 — Codebase gap and coverage audit

- Scope: [gap inventory](../memory-bank/gaps.md) and this activity log.
- Work: audited security boundaries, setup, resource workflows, persistence, scheduled imports, UI behavior, build and release tooling, and automated coverage.
- Validation: both no-emit TypeScript checks passed. Lint reported 16 errors. In-memory SQL confirmed the missing notification table. The installed SQLite addon failed to load under the active Node runtime due to an ABI mismatch.
- Follow-up: the gap inventory records code evidence, release priorities, and areas that still need runtime or provider verification.

## 2026-11-28 — Project discovery questions

- Scope: [open questions](../memory-bank/open-questions.md) and this activity log.
- Work: recorded outstanding product, permissions, deployment, resource ownership, data lifecycle, UX, compatibility, and release decisions as a numbered questionnaire.
- Validation: checked question identifiers and local references. Documentation-only change.

## 2026-11-28 — Resume interrupted first-run setup

- Scope: setup status, local admin session handling, and first-run wizard.
- Work: exposed only admin existence on public setup status, reused the existing admin session or sign-in, and preserved the existing account. Authentication responses now select public user fields explicitly.
- Validation: two regression tests passed. The production frontend build and backend no-emit check passed. The running preview reported an existing admin and incomplete setup. Scoped lint had no errors. Repository lint still reports the 16 existing errors.
- Follow-up: full browser interaction was not exercised in the dev preview.

## 2026-11-28 — Enforce Cloudflare verification during setup

- Scope: Cloudflare credential verification, setup completion, and the first-run wizard.
- Work: verified the authenticated email and exact account through Cloudflare user and account lookups. Setup now writes its completion marker only for successfully verified credentials that stayed unchanged during verification. Legacy completion markers require re-verification.
- Validation: ten mocked regression tests passed, including wrong key, mismatched email or account, timeout, and stale credentials. Production frontend build and backend no-emit checks passed. The dev server reported incomplete setup and rejected unauthenticated completion. Repository lint reports 15 pre-existing errors.
- Follow-up: live Cloudflare and browser scenarios were not exercised.

## 2026-11-28 — Cloudflare setup error details

- Scope: setup verification diagnostics and local preview.
- Work: included the failing lookup, HTTP status, sanitized provider messages and codes, and connection errors. Restarted the loopback preview with outbound HTTPS after a credential-free check showed the restricted runtime could not reach the provider.
- Validation: 11 regression tests and the production frontend build with backend no-emit check passed. Local preview returned HTTP 200. Repository lint still reports 15 unrelated errors.

## 2026-11-29 — Feature backlog baseline

- Scope: the feature backlog and contributor guidance.
- Work: mapped current application and deployment capabilities to the owner's requirements. Recorded implemented, partial, planned, deferred, and undecided work with stable identifiers.
- Validation: checked backlog source references and item IDs. The previous dev preview was unavailable during the read-only check. Statuses reflect source and existing verification evidence.

## 2026-11-29 — Administrator profile, sessions, and directory identities

- Implemented ONB-07, ONB-11, and USR-05. Settings verifies the current password for account edits. Password changes revoke issued sessions, JWTs expire after seven days, and concurrent bootstrap permits one administrator.
- Added a SQLite migration that preserves the administrator ID and credential hash and separates Cloudflare directory membership. Imports match provider member IDs before normalized email and prune linked members only after a complete snapshot.
- Validation passed for 12 regression tests, the production frontend build, backend TypeScript checking, and repeated initialization of a disposable SQLite database. SQLite migration SQL and the Nest API passed against disposable databases. Prisma CLI migration deployment returned an empty schema-engine error. Repository lint reports 15 existing errors. Browser and live-provider flows were outside the executed checks.

## 2026-11-29 — Windows dev startup with Node 24

- Reinstalled the local `better-sqlite3` native addon for Node 24.22.1, ABI 137. The previous addon was built for ABI 127. npm 12 skipped its lifecycle script during a plain rebuild, so the SQLite package's install script was invoked directly.
- Verified an in-memory SQLite query, `npm run dev` startup on a disposable database, HTTP 200 from the setup status endpoint, and all 12 regression tests on Node 24. Recorded the targeted reinstall command in the release notes.

## 2026-11-29 — Upgrade the existing Prisma-managed dev database

- Tested the pending administrator identity migration on a SQLite backup of the existing dev database. The Prisma CLI applied the migration and retained the administrator ID and password hash and the existing application, configuration, log, and notification row counts.
- Made a separate pre-upgrade backup and applied the migration to the working database. Verified SQLite integrity, the applied migration record, and an HTTP 200 setup status response from `npm run dev` against the upgraded database. No application source changes were needed.

## 2026-11-29 — Use one database target throughout dev startup

- Loaded the app and parent `.env` before launching either subprocess, preserving shell precedence. Passed the same `DATABASE_URL` to SQLite initialization and the watched server. Added explicit subprocess launch errors and preserved nonzero startup exit statuses.
- Added launcher regression coverage for default, parent, app, and shell database selection and initializer failure. The test and scoped lint passed. `npm run db:init` passed on a disposable database. An isolated `npm run dev` returned HTTP 200 using the database selected by `.env` and did not create a default database.
