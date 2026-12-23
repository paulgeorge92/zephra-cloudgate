# Zephra CloudGate development instructions

> These guardrails supplement the repository `AGENTS.md`. If they conflict, follow the stricter current repository instruction and verify against source.

## 1. Source of truth

- Edit TypeScript source in `src/` and `server/`, Prisma source in `prisma/`, and tooling/configuration at repository root.
- Never hand-edit `.next/` or `dist-server/`; rebuild them.
- Do not treat SQLite files, WAL/SHM files, uploads, generated Prisma client code, or release bundles as source.
- Read `memory-bank/development-memory.md` and this `memory-bank/` set before non-trivial work. Reconcile documentation with current source and active diffs.
- Inspect `git status` before editing. The working tree may contain another developer's uncommitted work; preserve it and avoid generated-file noise.

## 2. Architecture guardrails

- Keep `server/index.ts` as the normal single-port entry point. Do not introduce a second backend port without an explicit architecture decision.
- Keep management API routes under `/api/v1/*`.
- Put backend behavior in a feature module: controller -> service -> Prisma/external adapter.
- Keep controllers thin. Put validation, mapping, orchestration, compensation, and business rules in services.
- Keep Cloudflare request construction in `CloudflareService` or a deliberately extracted integration layer, not pages/controllers.
- Put browser API functions and types in `src/lib/api.ts`; do not scatter Axios/fetch calls through management pages.
- Update `server/backend/shared/types.ts` whenever browser/server request or response shapes change. Keep provider-specific wire types in `cloudflare.types.ts`.
- Return one consistent `RequestResponse<T>` envelope. Do not nest a complete Cloudflare envelope under `result` unless the public contract explicitly requires it.

## 3. Authentication and authorization

- Add management endpoints under the globally registered `JwtAuthGuard`, which checks both the admin session and verified setup.
- Use `@ApiAccess('public')` or `@ApiAccess('setup')` only on individual handlers that need anonymous access or support completing setup with an authenticated admin. Document and test new exceptions.
- Never expose password hashes, JWT secrets, encryption keys, SMTP passwords, Cloudflare keys/tokens, or raw provider error bodies to the browser.
- Do not rely on fallback JWT/encryption secrets outside local development.
- Consider authorization as well as authentication; current guards do not enforce role-specific permissions.

## 4. Secrets and configuration

- Never commit `.env`, credentials, databases, uploads, or production logs.
- Use `.env.example` for placeholders only.
- Preserve AES-256-GCM format and `ENCRYPTION_KEY` compatibility. A key change makes saved secrets unreadable.
- Validate `ENCRYPTION_KEY` length at startup when improving configuration handling.
- Keep configuration keys centralized; add database uniqueness/migration before assuming one row per key.
- Do not return decrypted Cloudflare/SMTP secrets to UI unless a reviewed workflow absolutely requires it.

## 5. Database changes

- Change `prisma/schema.prisma` and add a committed migration together for every persistent change.
- Validate migrations against a fresh disposable SQLite database and a prior-schema fixture with existing records. Verify the upgrade preserves records and that a failed upgrade leaves the schema and migration history intact.
- Keep the legacy startup path in `scripts/init-sqlite.js` aligned with committed migrations. Prisma-managed databases apply pending migrations at startup using their migration history.
- Prefer Prisma CRUD and `$transaction`. Use raw/unsafe SQL only with a documented need and strict identifier/value handling.
- Do not add implicit array-in-string conventions. Model scalar versus collection data consistently.
- Add indexes/unique constraints intentionally for lookup, reconciliation, and idempotency keys.
- Treat setup reset as destructive and test scope/failure behavior.

## 6. Cloudflare and external integrations

- Cloudflare is authoritative for tunnels, DNS, Access, Gateway, devices, logs, and R2. Do not invent local authority for remote resources.
- Verify provider endpoint, authentication method, pagination, rate-limit, and error semantics against current official documentation before adding/changing calls.
- Make remote mutation workflows idempotent where possible.
- For multi-step operations, document ordering, partial failure, compensation, and retry behavior. Never claim atomicity across Cloudflare and SQLite.
- Do not silently swallow remote sync failure. If local state is retained, surface a clear reconciliation state or error.
- Validate user-controlled URLs, CIDRs, hosts, object keys, and query strings before using them in server requests or provider paths.
- Application destination health checks are an SSRF-sensitive feature; keep protocol/network restrictions explicit.
- Preserve provider pagination metadata when the UI needs it.

## 7. UI and client design

- Preserve the dark glass-panel visual language, Cloudflare orange accent, responsive layouts, and existing shared primitives.
- Every async screen/flow should design loading, empty, error, success, disabled, and retry states.
- Destructive actions require scope-aware confirmation. State whether local data, Cloudflare resources, or both will be removed.
- Avoid console-only user errors. Show the normalized API message without leaking secrets.
- Keep accessibility basics: semantic buttons/links, keyboard activation, labels, focus states, and meaningful alt/aria text.
- Do not display hard-coded sample data as live. Clearly label prototypes or connect them to real endpoints.
- Use `next/image` when its constraints fit; if using `<img>`, preserve explicit sizing and safe source behavior.

## 8. Background jobs and imports

- Scheduled work runs inside the single application process; assume restarts, missed runs, and duplicate execution are possible.
- Make log ingestion idempotent by unique remote IDs and tested conflict handling.
- Record job start, completion/failure, counts, and actionable errors without storing secrets/raw sensitive payloads.
- Use transactions where history status and local writes must agree; otherwise document partial-import behavior.
- Bound cron expression search/validation; invalid expressions must not create unbounded CPU loops.
- Do not activate `server/backend/import/` until its imports, providers, module registration, duplication with Cloudflare import, and tests are resolved.

## 9. Process execution and platform behavior

- `executePowerShellCommand` accepts trusted code, invokes `powershell.exe` on Windows or `pwsh` elsewhere, and parses one JSON value. Never compose its command from unvalidated request input.
- Prefer Node APIs or maintained cross-platform libraries when they provide equivalent functionality.
- When an OS command is unavoidable, define timeouts, output limits, exit handling, platform availability, and tests.
- Keep non-Windows `pwsh` requirements in release documentation for any feature that depends on the helper.

## 10. Testing and validation

For every meaningful change, add/update tests proportional to risk. Current coverage is minimal, so do not use the absence of a test harness as a reason to skip verification.

Minimum handoff checks:

1. Run `npm run lint` for TypeScript/UI changes.
2. Run `npm run build` for server, routing, Prisma, configuration, or release changes.
3. For schema/init changes, apply migrations to a fresh disposable SQLite database and run `npm run db:init` as a compatibility check if the initializer remains supported.
4. Exercise affected API happy path, auth failure, validation failure, provider failure, and destructive/partial-failure path.
5. Exercise affected UI loading, empty, error, success, refresh, and mobile/desktop behavior.
6. Call out anything not tested and why.

When adding a test framework, separate service unit tests, controller/API integration tests with disposable SQLite, and browser E2E tests. Prioritize auth/setup, application sagas, secret encryption, Cloudflare request composition, log idempotency, and database reset.

## 11. Documentation and change tracking

- Before starting a different approved feature, commit the completed previous feature if it has uncommitted changes. Keep follow-up fixes with the current feature.

- Check the [feature backlog](feature-backlog.md) before implementing requested functionality. Match by task ID or scope, and update the existing item if the request changes its scope. Add an unchecked item with a stable ID when no item covers the request.
- For a request to implement a backlog feature, explain the proposed implementation and wait for explicit approval before changing code or backlog status. For a partial feature, list the functionality that already exists and the pending functionality alongside the plan. Once approved, record the scope and start implementation. Follow backlog-only instructions and clarify material ambiguity before implementation. Update the item after verification and record evidence for completed work.
- Update the release history in `memory-bank/development-memory.md` for user-facing or release-relevant changes.
- Append a factual entry to the development activity section of `memory-bank/development-memory.md` for every meaningful development activity.
- Update the current implementation notes in `memory-bank/development-memory.md` and relevant `memory-bank/*.md` when architecture, data, integrations, release procedures, design conventions, or known constraints change. Keep all future development memory and change logs under `memory-bank/`; never resume writing to the obsolete root/docs log files.
- Keep changelog facts separated into committed releases versus unreleased working-tree behavior.
- Never record secrets, personal data, raw production traffic logs, or tokens in documentation.

## 12. Definition of done

A feature is done only when source and shared contracts agree; authorization and validation are explicit; database schema/migrations/initializer are aligned if persistence changed; remote partial failures are handled; UI states are complete; lint/build/tests or documented alternatives pass; and changelog/activity/memory-bank documentation is updated.

