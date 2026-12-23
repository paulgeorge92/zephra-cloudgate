# Zephra CloudGate contributor instructions

## Source of truth

- Edit TypeScript source in `src/`, `server/`, and `prisma/`; do not hand-edit `.next/` or `dist-server/`.
- `prisma/schema.prisma` and committed migrations must stay aligned. Add a migration for every persistent schema change and validate against a fresh SQLite database.
- `src/lib/api.ts` is the browser-to-API boundary. Add typed API functions there instead of scattering Axios calls through pages.
- `server/backend/shared/types.ts` is the shared contract layer. Update it when a request/response shape is changed.
- Read `memory-bank/development-memory.md` before making non-trivial changes. Update its current implementation notes when architecture, integrations, data, or important conventions change.

## Architecture rules

- The production entry point is `server/index.ts`, which hosts Next.js and NestJS on one port. API routes are `/api/v1/*`; do not introduce a second backend port without an explicit architecture change.
- Put backend behavior in a feature module under `server/backend/<feature>/`: controller -> service -> Prisma/external integration.
- Protect new management APIs with `JwtAuthGuard` unless they are intentionally public. The setup status/profile endpoints are the current public exceptions.
- Return the established `RequestResponse<T>` envelope consistently. Keep Axios interceptor behavior in mind: simple responses are consumed as `res.data.result`; paginated responses preserve the whole envelope.
- Cloudflare is the control-plane source for tunnels, DNS, Access, Gateway, devices, and R2. Local SQLite stores application/configuration state plus imported logs and notifications; do not assume every Cloudflare resource is local.

## Security and data handling

- Never commit `.env`, credentials, JWTs, encryption keys, database contents, or uploads. Use `.env.example` only for placeholders.
- Cloudflare and SMTP secrets are encrypted before storage. Preserve the crypto utility and `ENCRYPTION_KEY` compatibility when changing setup/configuration code.
- Treat setup reset and Cloudflare mutation operations as destructive. Confirm scope in UI/API design and add tests for their failure paths.

## Validation before handoff

1. Run `npm run lint` for TypeScript/UI changes.
2. Run `npm run build` for server, Prisma, routing, or configuration changes.
3. Run `npm run db:init` against a disposable database when modifying database initialization or schema behavior.
4. Add or update tests with feature changes. The current suite is minimal, so call out untested behavior explicitly.
5. Update the release history in `memory-bank/development-memory.md` for user-facing or release-relevant work and append a factual entry to its development activity section for every meaningful development activity.

## Feature intake

- Before starting a different approved feature, commit the completed previous feature if it has uncommitted changes. Keep follow-up fixes with the current feature.
- When asked to implement an existing backlog item, explain the proposed implementation and wait for explicit approval before making changes. For partially implemented features, list the existing functionality and the remaining work alongside the plan.
- Before implementing requested functionality, check [the feature backlog](memory-bank/feature-backlog.md). Match the request by task ID or scope.
- If an item already covers the work, use its existing ID. Update that item before implementation if the request expands or clarifies its scope.
- If no item covers the work, add an unchecked entry with a stable ID in the relevant section, then start the requested implementation. Follow any explicit approval or backlog-only instructions, and clarify material ambiguity before implementing.
- Update the item after verification and record evidence for completed work.

## Documentation upkeep

- Keep the current implementation notes in `memory-bank/development-memory.md` factual and implementation-based; distinguish current behavior from known gaps. Store future development memory and change logs in `memory-bank/`; the former root/docs log files are obsolete pointers.
- Do not overwrite another developer's working-tree changes. Generated artifacts and SQLite databases may be locally modified; inspect them but avoid treating them as source.
