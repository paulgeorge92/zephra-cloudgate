# Zephra CloudGate architecture

> Current implementation snapshot: 2026-11-28. This document describes the checked-out working tree, including uncommitted source. Generated `.next/` and `dist-server/` output is not authoritative.

## 1. System purpose and boundaries

Zephra CloudGate is a self-hosted administration application for Cloudflare Zero Trust and a small home/server environment. It combines a browser UI, a local management API, SQLite application state, host telemetry, and Cloudflare's v4 API in one Node.js deployment.

Cloudflare is the source of truth for tunnels, tunnel routes/configuration, DNS zones and records, Access applications and policies, Gateway rules and lists, devices/posture, account members, traffic logs, and R2. SQLite is authoritative for local users, local application projections, configuration/secrets, imported traffic logs, import history, and notifications.

## 2. Technology stack

| Layer | Technology | Current role |
| --- | --- | --- |
| Web framework | Next.js 16 App Router, React 19, TypeScript 5 | Routes, client-rendered management screens, two Next route handlers |
| UI | Tailwind CSS 4, Base UI, shadcn configuration, Lucide icons | Dark glass-panel design system and accessible primitives |
| API framework | NestJS 11 on Express 5 | Controllers, guards, services, feature modules |
| Unified host | Custom Express/HTTP server | Serves `/uploads`, mounts Nest at `/api`, sends everything else to Next |
| Persistence | Prisma 7, `@prisma/adapter-better-sqlite3`, SQLite | Local state and imported logs |
| Authentication | Passport JWT, `@nestjs/jwt`, bcrypt | Seven-day bearer tokens and password hashes |
| External I/O | Axios | Browser-to-local API and server-to-Cloudflare/health/weather/IP APIs |
| Host telemetry | Node `os`, `systeminformation`, `node-disk-info`, OS commands/files | CPU, memory, network, disk, uptime |
| Tooling | ESLint 9, Node watch + ts-node, TypeScript compiler | Development, linting, frontend/backend production builds |
| Packaging | Docker, Compose, custom release bundler | Container and portable directory bundle |

Node 22 is the container baseline. The generated release scripts currently state Node 18+, but Node 22 is the safest supported production target because that is what the Docker image and current dependency set use.

## 3. Runtime topology

```text
Browser
  |
  | Next pages and client components
  v
src/lib/api.ts (Axios, localStorage JWT)
  |
  | same-origin /api/v1/*
  v
server/index.ts (one HTTP port)
  +-- /uploads/* ------> generated logo filenames in UPLOADS_DIR
  +-- /api/* ----------> NestJS Express adapter
  |                       +-- JwtAuthGuard
  |                       +-- controller -> service
  |                       +-- Prisma SQLite
  |                       +-- Cloudflare v4 / weather / IP APIs
  +-- all other paths --> Next.js request handler
```

`server/index.ts` is the production and normal development entry point. It loads `.env` from the current directory and its parent, prepares Next, creates Nest with an Express adapter, sets Nest's prefix to `v1`, mounts that adapter at `/api`, and listens on one port. Therefore Nest controllers are exposed at `/api/v1/...`.

`server/backend/main.ts` is a legacy standalone bootstrap for a separate backend port (`BACKEND_PORT`, default `5000`). It is excluded from `tsconfig.server.json` and is not part of the normal build or deployment architecture.

## 4. Repository structure

| Path | Responsibility |
| --- | --- |
| `src/app/` | Next App Router pages, root layout, CSS, and Next-only route handlers |
| `src/components/` | Layout, setup/auth, feature, chart, and reusable UI components |
| `src/lib/api.ts` | Sole intended browser-to-Nest API boundary |
| `src/lib/wirefilter.util.ts` | Gateway expression parsing, serialization, selectors, and labels |
| `src/lib/firewall-config.json` | UI metadata for Gateway fields, operators, actions, and field types |
| `server/index.ts` | Single-port production/custom server |
| `server/backend/app.module.ts` | Nest module composition root |
| `server/backend/<feature>/` | Feature controller, service, and module |
| `server/backend/cloudflare/` | Cloudflare types and the central v4 API adapter |
| `server/backend/shared/types.ts` | Shared browser/server contract types and response envelope |
| `server/backend/utils/` | AES-GCM secret encryption and JSON-returning PowerShell execution |
| `prisma/` | Prisma schema and committed migrations |
| `scripts/` | Development watcher, SQLite initializer, release bundler |
| `public/` | Static public assets |
| `data/`, `uploads/` | Runtime state; never source or release history |
| `.next/`, `dist-server/` | Generated frontend/server output; never edit manually |

Aliases are configured as `@/* -> src/*`, `@shared/* -> server/backend/shared/*`, and `@cloudflare -> server/backend/cloudflare/cloudflare.types.ts`. The backend compiler separately maps `src/*` to `server/backend/*` for existing server imports.

## 5. Frontend architecture

Most pages are client components. `AppLayout` is the management-shell auth gate: it requires `auth_token`, calls `/auth/me`, loads the public server profile, and redirects failures to `/`. `Sidebar` provides the feature navigation and logout by removing the token.

The entry route `/` calls public setup status. An incomplete setup renders the eight-step `SetupWizard`; a complete setup renders `LoginPage`. `/login` is a compatibility login route that redirects authenticated users to `/dashboard`.

`src/lib/api.ts` centralizes all Axios calls. Its request interceptor attaches the bearer token. Its response interceptor preserves the `RequestResponse<T>` object in `response.data`; paginated responses additionally retain `result_info`. A 401 removes the token and navigates to `/`.

The frontend uses local component state and `useEffect`; there is no global state manager, server-action layer, or query cache. Pages explicitly reload data after mutations. Destructive actions generally use the shared modal, though error handling is inconsistent and some flows only log to the console.

## 6. Backend architecture

The Nest composition root imports global configuration and Prisma plus these active feature modules:

| Module | Local persistence | External/system responsibility |
| --- | --- | --- |
| `auth` | Reads and updates singleton `LocalAdmin` | Credential verification, JWT issuance, and session revocation |
| `setup` | `Configuration`, database reset | Cloudflare verification, branding, SMTP placeholder, logo upload |
| `dashboard` | Counts `Application`/`User` | Host metrics, Cloudflare counts, IP geolocation, Open-Meteo weather |
| `applications` | CRUD/projected `Application` | DNS, tunnel ingress, Access app orchestration, destination health |
| `tunnels` | Reads local applications for counts | Tunnel CRUD/status/token/config/routes |
| `users` | CRUD `User` | Best-effort Cloudflare account-member synchronization |
| `cloudflare` | Reads configuration; imports users/apps | Central Cloudflare API adapter and import endpoint |
| `devices` | None | Device and posture reads |
| `policies` | None | Access policy reads/create-through-cloudflare/delete and app lookup |
| `lists` | None | Gateway list CRUD |
| `domains` / `dns` | None | Zone reads and DNS mutation |
| `firewall` | None | Gateway rule CRUD and UI metadata |
| `logs` | Gateway logs, Network sessions, import windows and checkpoints | Read-only Log Explorer proxies and account-scoped SQLite traffic, session analytics, and import status |
| `cron` | Log tables, Explorer leases and progress, history, notifications | Scheduled 24-hour Log Explorer import, startup recovery, retention, and DNS ranking refresh |
| `r2` | None | R2 bucket/object/domain proxy |
| `notifications` | `Notification` | Unread list, create, mark read |

Controllers parse HTTP inputs, call a service, and return the shared envelope. Services own orchestration and adapters own external request details. The global `JwtAuthGuard` requires a valid local-admin session and verified setup for management handlers. Individual endpoints use `@ApiAccess('public')` for anonymous access or `@ApiAccess('setup')` for authenticated wizard operations. The guard returns HTTP 401 for invalid sessions and HTTP 403 when an authenticated admin tries to use management APIs before finishing setup.

`HttpExceptionFilter` emits `{ success: false, response: null, message }`. Successful controllers normally emit `{ success: true, result, result_info? }`. There are several nested-envelope inconsistencies in the current code, especially Cloudflare, logs, DNS, list creation, and R2 paths; new work should normalize rather than copy them.

## 7. Cloudflare integration

`CloudflareService` is the integration hub. It reads encrypted global API key plus email and account ID from `Configuration`, builds `X-Auth-Key`/`X-Auth-Email` headers, and sends requests to `https://api.cloudflare.com/client/v4`. Although an API token is stored and verified during setup, normal adapter calls currently use the global API key, not the token.

The adapter covers account members/roles, Cloudflare Tunnels, private network routes, zones/DNS, Access applications/policies/groups, devices/posture, Gateway lists/rules/metadata, Log Explorer, data import, and R2 endpoints. It also migrates an old `config.json` when no database configuration exists.

Local application creation writes to SQLite and can optionally link or create a Cloudflare Access app. Creating a private Access app validates the destination and selected policy before calling Cloudflare. It uses an existing private route. Published creation provisions remote resources before inserting a local record and attempts to undo remote writes on failure. Existing app IDs remain stable, and new records use a separate provider ID for Access. The application edit service checks local version and provider ownership, updates DNS, ingress, and Access as needed, and saves SQLite after provider operations succeed. It attempts to restore earlier provider changes on failure. Application deletion currently removes the SQLite record.

## 8. Background processing

`CronService` uses a five-field cron matcher with `setTimeout` in Asia/Kolkata. It reads the saved schedule, then `CRON_CLOUDFLARE_24HR_LOGS`, then `36 16 * * *`. Startup checks the original due time for any missed occurrence.

The import worker leases the account, queries DNS, Network, HTTP, and Network sessions through Log Explorer, and stores verified slices and their cursors together. It resumes incomplete ranges and publishes complete, partial or failed results through import history and notifications. [Upgrade and architecture details](../docs/Log-Explorer-Upgrade.md)

## 9. Security architecture

- JWTs are signed with `JWT_SECRET` and expire in seven days. A hard-coded development fallback exists and must never be relied on in production.
- The browser stores the bearer token in `localStorage`; this is simple but exposes the token to successful XSS. There is no refresh-token or revocation mechanism.
- Passwords use bcrypt with cost 10.
- Cloudflare global key/API token and SMTP password are encrypted with AES-256-GCM. `ENCRYPTION_KEY` is read at module load and must be exactly 32 bytes; changing it makes stored secrets unreadable.
- Setup reset is destructive: it disables foreign keys and deletes all rows from every non-system SQLite table.
- `executePowerShellCommand` runs trusted raw commands with execution-policy bypass and expects exactly one JSON value. Never expose user-composed command text to it.
- Application health checks are server-side requests to stored destinations. Treat destination input as an SSRF boundary and validate allowed networks/protocols before expanding this behavior.

## 10. Current architectural gaps

- No formal Prisma relations exist. IDs connecting applications to Cloudflare resources and notification users are plain strings.
- `Configuration.name` is not unique at the database level; services deduplicate rows in application code.
- R2 uses the Cloudflare v4 object API through the shared adapter. The authenticated R2 module streams binary bodies, validates object keys, and checks conflicts and folder contents before writes. It uses Cloudflare's list cursors to build the bucket browser.
- Test coverage is effectively one scaffold controller test and no configured `test` script.
- `server/backend/main.ts` and `src/app/api/config` are legacy entry points outside the normal typed API path.
- The working tree contains active uncommitted features. Future work must inspect diffs before changing overlapping files.


## Analytics Engine readiness (Gate U1.5, December 2026)

The existing analytics worker remains the sole publisher. It builds account-scoped IST date partitions from the four Log Explorer datasets and writes daily core, hourly core, dimension and measurement rows in one guarded SQLite transaction. Definition version 2 distinguishes verified service attribution from the previous current-configuration matching. Migration `20261217010000_analytics_mapping_readiness` preserves raw logs and existing aggregate rows while increasing source revisions and marking dates dirty. The new read API requires version-2 publications; the previous log analytics routes retain their envelopes. No raw full-history scans are part of new analytics reads.

`server/backend/analytics/analytics-mapping-lifecycle.ts` derives exact mapping evidence from current Application configuration and the existing Cloudflare adapter. A successful provider observation opens or extends a time interval for an exact published alias, private endpoint with verified unique route, or the linked Access application's actual `aud`. Provider failures retain the last verified interval without extending it. A changed destination or observation gap retires the old interval. Name/logo resolution uses Application on reads, so label changes do not require a rebuild. The historical mapping review API exposes current references, prior verified intervals and candidate-only observed periods. Explicit owner verification is implemented as preview then confirmation with identical exact candidate and timestamps, using an account-bound review hash and overlap rejection. Only the selected interval's partitions are queued after confirmation. No production owner verification was run during development.

Session worker groups account/native SessionID variants, selects one identical fact, excludes conflicting variants or invalid/missing end facts, and reconciles direction counts and bytes against exactly one exclusive service dimension. Five buckets distinguish managed services, other internet, other private, ambiguous, and unclassified. Route and provider application taxonomy are independent dimensions. Unverified historical candidates are retained as evidence, not classified service bytes. Existing raw log tables and ingestion are retained.

`server/backend/analytics/analytics-readiness-query.ts` exposes consolidated transactional reads through `AnalyticsReadinessController`. The existing JWT management guard applies. A revision fingerprint binds requested bounds, published/source partition revisions, coverage and reference label inputs. Ranking sorts the selected metric after grouping and uses bounded revision/scope-bound pagination. User names resolve by normalized recorded email through the existing User table; provider IDs and hashed email fallback keys stay stable. Reference requests use a bounded account-specific memory cache refreshed outside SQLite transactions; recorded labels remain fallbacks. Current directory/device inventory is shown separately from observed usage; registered WARP eligibility and historic policy no-match eligibility remain unverified.

The latest compatible 24-hour import uses precomputed `window:<endMs>:` measures in existing dimension and measurement tables. Markers identify which affected date partitions have published the slot, including covered zero. This supports non-midnight and non-hour schedules without per-dashboard raw boundary scans. The existing retention job expires superseded window rows when a recent complete window exists. Ordinary ranges read reusable daily values. Read endpoints: `/api/v1/analytics/overview`, `/internet`, `/rankings`, `/entities`, `/details/:kind/:key`, `/diagnostics`, `/security`, `/mapping-review` and authenticated preview/confirm `POST /mapping-review/verify`. See the U1.5 completion report and API contract. Production Analytics UI remains a separate gated initiative, with dark-only Zephra UI 2.1 as the approved baseline.
