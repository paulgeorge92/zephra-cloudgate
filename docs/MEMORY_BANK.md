# Zephra CloudGate memory bank

> Updated 2026-11-29 for administrator, session, and directory changes. Validate this onboarding reference against source when altering a feature. The current worktree contains active uncommitted work.

## Product and boundaries

Zephra CloudGate is a self-hosted Cloudflare Zero Trust control plane for home/server infrastructure. It supplies a dark, single-page-style administration UI for local applications, Cloudflare Tunnels, Access policies/apps, Gateway firewall and reusable lists, devices, DNS/domains, R2 buckets, Cloudflare logs, users, and setup.

Cloudflare remains the remote control-plane source for most infrastructure resources. SQLite owns local credentials/configuration, local application records, local user credentials/mappings, imported traffic logs, import history, and notifications.

## Runtime topology

```text
Browser (Next.js routes/components)
  -> src/lib/api.ts (Axios + localStorage JWT)
  -> /api/v1/*
Express custom server (`server/index.ts`)
  -> NestJS feature controllers/services -> Prisma SQLite
  -> Cloudflare v4 APIs
  -> /uploads static files
  -> all remaining requests -> Next.js handler
```

`server/index.ts` is the production runtime entry point. It prepares Next.js, mounts the NestJS Express adapter at `/api`, and assigns the Nest global prefix `v1`; therefore API URLs are `/api/v1/...`. `server/backend/main.ts` is a standalone two-port bootstrap that is excluded from the server build and is not the normal runtime path.

The default port is `3000` (`PORT`, with legacy `FRONTEND_PORT` fallback). The app uses `HOST` (default `0.0.0.0`). The custom server serves generated logo filenames from `UPLOADS_DIR` under `/uploads`. The upload handler resolves the same directory.

## Code map

| Area | Location | Responsibility |
| --- | --- | --- |
| Browser UI | `src/app`, `src/components` | Next.js App Router pages and client components |
| Client contract | `src/lib/api.ts` | Axios client, JWT attachment/401 redirect, API functions |
| Shared frontend utilities | `src/lib/types.ts`, `src/lib/utils.ts`, `src/lib/wirefilter.util.ts` | Local UI types/helpers and firewall-expression utilities |
| Backend utilities | `server/backend/utils/crypto.util.ts`, `server/backend/utils/powershell.ts` | Encryption helpers and safe-process PowerShell execution |
| API contract | `server/backend/shared/types.ts` | Backend DTOs and `RequestResponse<T>` envelope |
| Backend features | `server/backend/<feature>` | Nest controllers, modules, services |
| Persistence | `prisma/schema.prisma`, `prisma/migrations` | Prisma/SQLite schema and migration history |
| Runtime/tooling | `server/index.ts`, `scripts/*`, Docker files | Hosting, development, initialization, release bundles |
| Generated output | `dist-server`, `.next` | Build output; never hand edit |

Path aliases: `@/*` maps to `src/*`; `@shared/*` maps to `server/backend/shared/*`; `@cloudflare` maps to the Cloudflare type file.

## UI context and route inventory

`AppLayout` is a client-side auth gate for management pages. It checks `auth_token`, calls `getMe`, fetches server branding, and uses `Sidebar`. The sidebar defines the primary navigation: Dashboard, Users, Tunnels, Applications, Devices, Firewall, Policies, Reusable Lists, R2 Storage, Logs, and Settings. Login/setup entry is at `/` and `/login`.

Feature routes live in `src/app`: dashboard; users; tunnels and tunnel detail; applications and detail; devices, device detail, device profiles, and device posture; firewall list/create/detail; policies list/create/detail; reusable lists list/create/detail; R2 buckets list/detail; logs; settings. `src/app/api/config` is a legacy Next route handler. Reusable specialised components include `SetupWizard`, `LoginPage`, `AddApplicationModal`, `ExpressionBuilder`, charts, pagination, modal, and select.

Styling is Tailwind CSS v4 with shared global styling in `src/app/globals.css`, Lucide icons, and a dark visual theme. Most pages are client components that fetch via the centralized API layer.

The root layout hosts Base UI action toasts. Client actions use `src/lib/toast.ts` for transient success and error feedback. The viewport is fixed and persists across route transitions. Forms and recovery screens render persistent validation, load failures, and confirmation details in place.

Firewall rule, Tunnel, Device, Reusable List, Access Policy, and R2 bucket details, plus device cards, share `ManageInCloudflare`. Each page gets the configured account ID through `useCloudflareAccountId` and the authenticated `GET /api/v1/cloudflare/account` endpoint. The shortcut opens a new tab for the supplied Cloudflare resource ID or bucket name. `src/lib/cloudflare-dashboard.ts` validates the account ID, encodes the resource identifier as a path segment, and selects the path with a switch on `target.kind`. Pages should use this component and route builder for new shortcuts.

Dashboard paths under `https://dash.cloudflare.com/{accountId}`

| Target kind | Path |
| --- | --- |
| `firewall` | `/one/traffic-policies/policies/{id}/details` |
| `tunnel` | `/tunnels/{id}/overview` |
| `device` | `/one/team-resources/devices/{id}` |
| `list` | `/one/reusable-components/lists/{id}` |
| `policy` | `/one/access-controls/policies/{id}` |
| `bucket` | `/r2/default/buckets/{bucketName}` |

## Backend module map

`ApiAccessModule` registers `JwtAuthGuard` globally. Management handlers require a valid local-admin JWT and the verified setup marker. `@ApiAccess('public')` permits anonymous requests to the API greeting, login, first-admin creation, setup status, and server profile. `@ApiAccess('setup')` permits the authenticated admin to read their session and complete wizard steps before setup is verified.

The main feature modules are listed here.

- `auth`: local bcrypt credentials, first-admin creation, seven-day revocable JWTs, and current-password-confirmed profile updates through `PATCH /auth/me`.
- `setup`: persists Cloudflare, SMTP, and server branding configuration. Supports verification, logo upload, replacement and removal, completion, reset, and legacy `config.json` migration. The public status, server profile, and logo support the sign-in view. Reset deletes data from all non-system SQLite tables.
- `applications`: local application CRUD plus Cloudflare/DNS/Access orchestration and destination health checks for published records. `LOCAL` mode saves a SQLite record and can link an existing Access app or create a private Access app with an optional reusable policy. Both links use `accessAppId`. A private Access destination relies on existing routing. Import reconciles by Access ID or verified hostname and preserves Local records.
  - `PUT /api/v1/applications/:id` preserves the local application ID. Edits use an optimistic timestamp and check live ingress before changing app-owned public routes. Retargeting or deleting DNS requires the saved record ID, live tunnel target, and CloudGate ownership comment. The service retires obsolete ingress, applies Access changes, publishes ingress and DNS, and then saves SQLite. A tunnel move with the same hostname patches the CNAME target in place. A hostname or zone change verifies the replacement CNAME before deleting the previous record.
  - Add and Edit save encrypted Cloudflare rollback steps in SQLite before each write. A successful application transaction clears the rollback record. On failure, CloudGate rechecks live resources before undoing changes. It removes newly published routing before backing out Access and restores previous DNS after restoring prior routing. A lost response or conflicting resource change can pause recovery. The authenticated Applications recovery endpoints expose progress and allow retry against the original Cloudflare account. While recovery is pending, other application mutations and application import are blocked.
  - Add and Edit can provision WARP private routes. IP origins reuse the effective route in the default virtual network or create a single-address IPv4/IPv6 route. Hostname origins use Cloudflare private hostname routes. A route that points to a different tunnel is a conflict. Optional Access uses the origin and port, with the default virtual network on IP destinations. WARP edits preserve previous route and Access coverage. Import preserves the configured WARP origin and tunnel.
  - Add and Edit Application reject a newly assigned public hostname or origin host and port when another CloudGate application already uses it. The checks run before Cloudflare writes and again in the SQLite save transaction. An exact public hostname without a CloudGate assignment can still be borrowed when the live tunnel and origin match. The planner records these routes in `sharedPublicHostnames` and preserves them on detachment, along with legacy routes still used by other apps. Protected references require existing Access protection.
  - Protected publication requires at least one Cloudflare Access policy. The wizard reviews the ordered policies and hostnames. The server creates one self-hosted Access app for newly published hostnames across zones and reads back full-host coverage and policies before publishing. Adopted routes need existing full-host coverage with the selected reusable policies. If a deployment fails and routing cannot be rolled back, CloudGate keeps Access protection and reports the incomplete rollback.
  - Add and Edit configure Login Methods for supported Cloudflare Access apps. CloudGate returns only the identity provider ID, name, and type to the browser. Linking displays the current Access settings and requires an explicit edit to change them. Cloudflare stores the allowed provider IDs and Instant Auth setting. The service validates selected provider IDs and verifies the saved settings.
  - Settings **Import All** reads account-scoped DNS, remotely managed tunnel ingress, and Access apps. It groups exact DNS-backed public hostnames by origin. The projection uses the matching Access app name or the origin and preserves distinct Access IDs. The application sync commits in one SQLite transaction after provider reads succeed.
  - Application names and logos have separate ownership flags. CloudGate creates and edits local display values, including cleared logos. Imports refresh provider-managed fields and verified routes. The presentation migration treats existing display values as local because older rows did not track ownership.
  - Application deletion uses a live preview and requires its confirmation. CloudGate verifies public DNS ownership from the stored DNS ID and the CloudGate application comment. It tracks Access apps and private routes created by CloudGate. Linked, imported, shared, and reachable resources are preserved when ownership or safe cleanup cannot be verified. A dedicated tunnel is eligible only when explicitly requested and verified to have no other routes, DNS references, or active connectors. Progress is recorded in SQLite and the local record is deleted last.
- `users`: local directory projections and guarded deletion. `GET /users/:id/deletion-preview` scans configured-account memberships, Access policies, Gateway email lists, and Gateway rule references. `DELETE /users/:id` requires confirmation from a current preview. Default mode `cleanup` applies policy and list cleanup before membership and SQLite deletion. Mode `user-only` skips policy and list edits. Both modes check Cloudflare administrator status and keep the local record if membership removal fails.
- `policies`: reusable policies are edited in place with an update timestamp check. The editor shows linked applications and preserves provider fields it does not edit. Add and Edit Application manage reusable or app-only policies with a Cloudflare snapshot, explicit mode-change confirmation, and policy order verification after saving.
  - A shared Access selector registry drives policy editing and validation for reusable and app-only policies. Identity provider, device posture, Access group, Gateway list, and service token options come from Cloudflare. Each option source loads independently. `GET /api/v1/policies/service-token-options` returns only token IDs and names. Rules that CloudGate cannot represent are read-only, and edits retain their Cloudflare payloads and unedited policy fields. Incomplete Include, Require, or Exclude rows block saving.
  - `GET /api/v1/policies/:id/deletion-preview` and `GET /api/v1/lists/:id/deletion-preview` check live dependencies in the configured Cloudflare account. Policy deletion checks attached Access apps in the account and its zones. List deletion also checks Access policy selectors, approval lists, nested Access groups, Gateway expressions, and serial-number or device-ID posture checks. The corresponding `DELETE` requires a confirmation from a clear preview and repeats the dependency check before making the Cloudflare request. An incomplete check or a remaining dependency blocks deletion.
  - The same dependency scan protects list entry changes and checks organization-level Access MFA for AAGUID lists. `POST /api/v1/lists/:id/change-preview` validates the proposed entries using the live list type, resolves references, predicts the remaining count, and returns a confirmation tied to the account, list snapshot, requested changes, and references. `PATCH /api/v1/lists/:id` rechecks those inputs, requires acknowledgment for referenced lists, and verifies the saved entries through paginated Cloudflare reads. CloudGate uses PATCH only for entries and permits only name and description on the metadata endpoint.
- `mail`: optional SMTP delivery for new individual Cloudflare Access grants from application and reusable-policy changes in CloudGate. Policy evaluation compares before and after states and resolves explicit addresses, verified email lists, and Access groups whose membership can be determined from supported selectors. Broad and uncertain results do not trigger email. Application saves insert queued messages in the same SQLite transaction as the application record. The queue rechecks current Access before sending and distinguishes SMTP rejection from unconfirmed delivery. The SMTP test sends to the signed-in administrator using the values currently entered in Settings without saving them. A blank password reuses the saved credential when the connection settings match. Outgoing email uses the saved Instance Name as the From display name.
- `cloudflare`: central external API adapter for Access, tunnels, routes, members, DNS, import, logs, and R2. Keep external request composition here rather than controllers.
- `dns`: authenticated `GET /api/v1/dns/application/:applicationId` returns the current application revision and live ownership by hostname. Application Details shows management status, Cloudflare zone and record IDs, the tunnel target, and other linked applications. Authenticated `POST`, `PATCH`, and `DELETE /api/v1/dns` are app-scoped and use the same edit service as Add and Edit Application. Mutations require a current application revision. Replacing or removing a selected record requires confirmation and a matching live zone, hostname, and owned record ID. The application has one chosen tunnel for public routing. Changes to its tunnel apply to the entire current hostname set. Removing the final public hostname requires an application exposure change or application deletion.
  - Access application creation reports Cloudflare's HTTP status and sanitized error details on rejection, and reports connection errors separately. Credentials and raw response bodies are excluded from these messages.
- `devices`: `GET /api/v1/devices` searches the configured account's Cloudflare physical-device inventory and exposes a next cursor. Inventory lists devices with active registrations, sorts by enrollment time, and deduplicates each page by Cloudflare device ID. Cards show the ID, inventory recency within 24 hours, and an unknown state when there is no valid last-seen timestamp.
  - Inventory supports an account-wide `tag=key:value` filter with cursor navigation. The tags editor merges changed keys into the current provider map before replacing it and verifies readback. A concurrent change to an edited key requires a reload. Cloudflare owns these tags.
  - Device profile assignment previews the proposed `device.tags` condition, current observed profile, and enabled profiles with equal or earlier precedence. CloudGate checks client enrollment, updates and verifies the selected enabled custom profile before writing the device tag, and verifies the tag on readback. The displayed request and the last observed profile are separate. Clearing the request removes the CloudGate tag so Cloudflare reevaluates the device against the configured rules.
  - Registration revocation reviews the selected WARP registration, verifies its association with the physical device, rechecks its enrollment details, and confirms `revoked_at` through Cloudflare. WARP revocation preserves registration history and uses the provider's deprecated revoke operation.
  - Device Details offers device-wide WARP revocation and physical-device deletion. The authenticated `GET /api/v1/devices/:id/actions/:action` reads all registration pages and checks the active count against the physical record. The matching `POST` binds confirmation to the Cloudflare account, device, action, and affected registrations. Revoke uses Cloudflare's device-level WARP revoke endpoint and checks each reviewed registration's revoked status. Deletion uses the physical-device endpoint and verifies that Cloudflare reports the device and its registrations as removed. Both confirmations explain that eligible clients can re-enroll.
  - `/devices/posture` lists and edits configured Cloudflare checks. Review collects direct and transitive Access references and Gateway references. Saving revalidates the check and references, preserves untouched provider input in the PUT, and verifies the edited settings by reading the check back. It accepts equivalent durations, retries reads on a mismatch, and identifies any edited settings that still differ. The editor shows one save error and offers to reload the current check when the outcome is uncertain.
  - `/devices/[id]` uses the physical device UUID to load inventory with `last_seen_registration.policy`. The page displays inventory and the most recently observed settings profile. `GET /api/v1/devices/:id/registrations` reads the cursor-paginated registrations with their actual profiles, status, users, and WARP addresses.
  - `GET /api/v1/devices/:id/telemetry` reads the latest Cloudflare DEX sample in a 60-minute window. The browser displays the sample time separately from inventory last seen. A successful empty response shows **No recent telemetry**. Permission and provider failures are shown in Connectivity. Diagnostics loads the 24-hour WARP history and device-filtered HTTP and traceroute summaries independently. These authenticated endpoints read Cloudflare on demand and do not persist telemetry or registration data in SQLite.
- `device-profiles`: `/devices/profiles` manages WARP and Browser Extension settings profiles through authenticated `/api/v1/device-profiles` endpoints. WARP Default uses Cloudflare's dedicated profile endpoint. The profile inventory endpoint returns a single filtered list and can report an unfiltered `total_count`. A successful empty result shows an empty list for that client type. Custom profile forms review the targeting expression and precedence, submit edited fields only, and verify Cloudflare readback. Cloudflare evaluates enabled profiles in precedence order and uses the Default profile as fallback.
  - WARP Split Tunnels and Local Domain Fallback save independently. Split Tunnel updates send only the selected Include or Exclude list. Local Domain Fallback replaces the complete resolver list. Both check a live routing revision before saving and verify the saved settings.
  - The profile detail uses full-width Targeting and Client Settings panels. The two routing panels use equal columns with aligned actions on desktop and stack on smaller screens. Long route and domain lists scroll within their panels.
  - Profile details and save review use the shared Gateway Wirefilter renderer for targeting conditions, with device profile selector labels where applicable. Profile details retain the saved expression for reference.
  - Profile create and edit use a visual builder for supported selectors, including scalar user group selectors and editable email sets. Existing expressions open visually only when they can be reproduced exactly. Advanced Wirefilter accepts other expressions and preserves their source.
  - Custom profile deletion checks active registrations, deployment groups, and direct or legacy DEX test references. The authenticated server rechecks the impact before applying a confirmed deletion and protects Default profiles. Incomplete dependency checks block deletion. Cloudflare remains the source of truth for these profiles.
- `tunnels`, `domains`, `dns`, `policies`, `lists`, `firewall`: authenticated Cloudflare Zero Trust operations, with local application mapping where required.
  - Gateway rule creation at `POST /api/v1/firewall/policies` forwards traffic and identity expressions to Cloudflare. The visual builder uses selector and operator metadata to serialize typed values, reusable lists, and AND conditions within OR groups. Incomplete rows block submission. Advanced Wirefilter keeps a separate draft for each section and submits that text to Cloudflare for validation.
  - The Gateway detail page uses `src/lib/wirefilter-syntax.ts` to display saved traffic and identity expressions. The read-only parser preserves logical precedence, scalar and mapped selectors, `any` and `all` quantifiers, reusable lists, and exact text for unfamiliar clauses. The page always displays the full Cloudflare expression verbatim. Cloudflare validates syntax and selector availability for the account and policy layer.
  - The Gateway detail page fetches `GET /api/v1/firewall/policies/virtual_networks` when a rule matches a virtual network by ID. The management endpoint reads the configured account’s paginated Cloudflare inventory and returns active network IDs and names. The visual breakdown falls back to the saved ID if a name is unavailable.
  - `PATCH /api/v1/firewall/policies/:id` updates a DNS, Network, or HTTP rule after comparing the submitted revision against the live Cloudflare rule. The server sends Cloudflare a full write payload assembled from the live rule and reviewed changes. The same editor supports Create, Edit, and Clone. Edit and Clone load visual rows only when the builder can reproduce the expression safely. Otherwise the editor starts in advanced Wirefilter with the saved source. `POST /api/v1/firewall/policies/:id/clone` always creates a disabled rule with provider-assigned precedence.
  - `POST /api/v1/firewall/policies/reorder/preview` computes a move before or after a rule in the same layer. The server checks precedence across the account and may shift adjacent values to free a slot. `POST /api/v1/firewall/policies/reorder` revalidates the preview, applies writes in collision-free order, and reads back current Cloudflare precedence. Cloudflare accepts individual rule updates. If a write fails partway, earlier numeric shifts can remain and the list reloads the order Cloudflare currently reports.
  - Tunnel reads expose Cloudflare health separately from the connection flag. Application Details checks each saved tunnel ID directly and shows unavailable or removed tunnels independently of origin health. The tunnel list and overview count SQLite application links once per app per tunnel, including imported arrays and legacy single IDs. Counting does not fetch ingress or connector tokens.
  - Tunnels expose `POST /tunnels/:id/hostnames/preview` and `POST /tunnels/:id/hostnames` under the management API. The service revalidates ingress, verified DNS, affected applications, and Access. Deletion previews account and zone Access changes and removes all exact-host tunnel rules and Access destinations, including path rules. Access apps with remaining destinations keep their ID and policies. Apps serving only the deleted host are removed, and SQLite clears their links from retained records as part of reconciliation. Import respects unpublished hostnames until a newer snapshot verifies DNS and ingress. Rollback restores Access before restoring routing. Recreated Access apps can receive a new ID.
- `dashboard`: system, disk, and weather statistics plus dashboard summary.
- `logs` exposes the Cloudflare DNS, Network, and HTTP proxies and authenticated SQLite reads for import status, events, analytics, and checkpoint-based insights. Activity uses a cursor over event time and local ID. The tables and charts use the same IST date range, defaulting to 30 days. The API normalizes decisions for events and charts while the details sidebar shows original values.
  - Action and case-insensitive exact email filters apply across the traffic series, rankings, event tables, and groups. The grouped table orders targets by imported event count and opens the corresponding filtered events. Hostnames are normalized and domains use the Public Suffix List. Network grouping can use the destination IP when SNI is unavailable. Group reads use a query-local function on a read-only connection to the existing SQLite file.
  - `GET /api/v1/logs/import-history` returns saved runs for the configured account and their category windows. Run IDs are shared with live progress. Per-run attempts record state changes before retries can replace current window ownership. The timeline recognizes running, successful, failed, and interrupted runs and records the reasons for retries and skips.
  - Import History shows email and Telegram delivery status and sanitized failure details for each run.
  - `GET /api/v1/logs/analytics` combines DNS, Network, and HTTP counts for the overview, groups category traffic by action, and ranks targets, users, devices, countries, and blocking policies from imported events. Completed import windows mark chart coverage. A verified empty bucket counts as zero.
  - `GET /api/v1/logs/labels` resolves policy and device IDs using an account-scoped, short-lived Cloudflare inventory cache. A missing name falls back to the recorded ID. Column choices are stored in browser session storage by log category.
  - The HTTP table shows scheme, host, and path. Opening any row loads `GET /api/v1/logs/events/:id?category=...`, which requires the verified admin session and the event's configured account. It returns the stored event with a `no-store` response. The sidebar displays the full HTTP URL and query parameters and groups raw sensitive fields in a collapsed section.
  - `GET /api/v1/logs/export` returns a UTF-8 CSV attachment with `no-store` for the verified administrator. It uses the event table projection, selected columns, account, time range, filters, and optional group. It limits exports to 30 days and 50,000 events, formats timestamps in IST, and escapes spreadsheet formula prefixes. HTTP URLs use scheme, host, and path.
- `cron` evaluates the Gateway import schedule in `Asia/Kolkata`. Its precedence is the saved `gateway_log_import_schedule` Configuration entry, then the five-field `CRON_CLOUDFLARE_24HR_LOGS` environment value, then the default `36 16 * * *` (16:36 IST daily). Settings reads or saves it through authenticated `GET/PATCH /api/v1/logs/schedule`. A save validates the expression and replaces the pending timer in the current server process.
  - The Logs page starts an asynchronous run through `POST /api/v1/logs/import-run` and polls its current or latest result through `GET /api/v1/logs/import-run`. One import runs at a time per process. Scheduled runs wait for an in-progress manual import. Manual imports use the normal checkpoint windows up to the current time and leave unfinished windows for the scheduler. Run progress stays in memory. SQLite still records import history and notifications.
  - Each run binds pagination to one Cloudflare account. Windows span at most 24 hours. Repeated pages, incomplete provider responses, or the 200-page limit fail the current window. Pages use a 15-second request timeout.
  - SQLite writes each page in a transaction. It ignores conflicts on the provider event ID and preserves existing rows. Earlier pages and other categories remain available when a page fails. Import history and the in-app notification report inserted and duplicate counts and identify incomplete categories.
  - DNS, Network, and HTTP resume from their own latest successful or skipped boundary. On upgrade the first run can resume from the existing success checkpoint. An account and category without an existing boundary starts 24 hours before the cutoff. Each scheduled run processes up to seven windows per category and reports remaining catch-up.
  - A failed first attempt persists as `PENDING_RETRY` for a later scheduled occurrence. A second failure records `SKIPPED` and releases the category to process newer windows. The last successful checkpoint advances only when a window completes, including successful empty windows. Completing the window and updating the success checkpoint share a transaction. Leases keep overlapping processes from making competing attempts.
  - Run history and the in-app notification include retry and skip outcomes with their category and time range. Notification metadata records exact UTC bounds and attempt counts. The SQLite initializer and Prisma migrations both provision the window and checkpoint tables.
  - A separate midnight IST job prunes Gateway traffic older than 365 days from event time in SQLite batches. Reads exclude expired rows immediately and imports ignore events past the same cutoff.
  - Weekly Gateway insights are scheduled on Mondays at 18:00 IST. The digest reports the preceding Monday–Sunday IST calendar week from imported events and marks incomplete coverage by category.
- `r2`: Cloudflare R2 bucket/object/domain operations.
  - The bucket browser groups exact object keys by their slash-delimited prefixes. A zero-byte object whose key ends in a slash is an explicit folder marker. **Add folder** creates the marker through authenticated `POST /api/v1/r2/:bucket/folders`. Empty-folder deletion verifies the exact marker and checks the entire prefix before deleting it. Implicit folders disappear when their last object is removed.
  - The bucket contents and upload dialog accept directories through the browser's File and Directory Entries API. Directory drops retain relative paths and use markers for empty folders. The folder picker provides the relative paths of selected files. The upload dialog stages the destination and reports each failed item for retry.
  - Object uploads use the existing authenticated API with a binary request and a separate MIME header. Nest forwards the body to Cloudflare and checks the 300 MB per-file limit. Downloads stream the provider's bytes as attachments with the provider MIME type. CloudGate encodes each provider key segment and uses every list cursor.
  - CloudGate serializes object mutations by bucket in the server process and checks Cloudflare for name conflicts before writes. This REST preflight covers CloudGate's own concurrent requests. Cloudflare documents atomic create-if-absent for its S3 API.
  - The delete dialog reads authenticated `GET /api/v1/r2/:bucket/delete-preview` and enables confirmation only after a verified empty listing. The server repeats this check in the same queue as object mutations before calling Cloudflare's empty-bucket delete. Folder markers count as objects. Cloudflare still validates emptiness and other deletion constraints when it commits.
  - The domain endpoint reads both Cloudflare's custom and managed domain settings. It prefers a valid enabled custom hostname with active TLS and ownership, then an enabled managed `r2.dev` domain. An incomplete lookup with no confirmed endpoint produces an unavailable status. The UI renders public links only for a verified domain and preserves the encoded object key.
  - The authenticated preview endpoint caps the streamed input at 5 MiB for PNG, JPEG, WebP, and GIF and 256 KiB for UTF-8 plain text, CSV, and JSON. Images must match the stored MIME type and decode within the pixel budget. Preview images are re-encoded as bounded WebP, with GIFs rendered as a single frame. Text is rendered as escaped text. The dialog explains unsupported content and revokes image URLs when closed.
- `notifications` creates local import notifications and queues Gateway import outcomes and weekly digests for configured SMTP and Telegram destinations. Import completion and its queued deliveries share a SQLite transaction. SMTP uses the local administrator email and saved SMTP sender and instance name.
  - Telegram setup is optional during onboarding and in Settings. The authenticated setup-capable routes at `/api/v1/notifications/telegram` read masked settings, save or remove the encrypted token and chat ID, and test the current draft. The test sends to that chat without saving the draft.
  - The delivery worker checks the configured account and destination, claims pending messages conditionally, and records provider acceptance or a sanitized failure. It keeps interrupted sends unconfirmed and only resumes work that remained pending. A unique account, event, and channel key prevents duplicate queue entries.
  - After verification, Settings can opt into origin and tunnel checks independently via `GET/PATCH /api/v1/notifications/service-alerts`. The existing cron scheduler runs checks every five minutes. Origin checks send a bounded HTTP(S) HEAD request from CloudGate to saved published origins without following redirects. HTTP 2xx–4xx establishes reachability, while transport failures and 5xx count toward an outage. Tunnel checks use Cloudflare's reported `down` or `healthy` status. Inactive or degraded status and unavailable telemetry do not count toward either threshold.
  - Service monitoring requires three consecutive failures for an outage and two consecutive healthy checks for recovery. State is persisted per account and target and groups records by their five-minute check slot. Each transition writes the in-app notification and queued deliveries in the same SQLite transaction. Turning off a check category clears its monitoring state.

Controllers expose `/api/v1/<controller-prefix>`. `HttpExceptionFilter` normalizes errors. The happy-path convention is `RequestResponse<T>` with `success`, `result`, optional `message`, and sometimes `result_info`.

## Data model

Prisma uses SQLite through `@prisma/adapter-better-sqlite3`. `PrismaService` resolves `DATABASE_URL` (default `file:./data/data.db`) relative to the process working directory and creates its parent directory.

| Model | Purpose / key constraints |
| --- | --- |
| `LocalAdmin` | Singleton local login with stable ID, normalized email, bcrypt hash, and session version |
| `User` | Directory users with unique normalized email and nullable unique Cloudflare membership ID |
| `Application` | Independent local ID and metadata with optional unique `accessAppId`, plus publication details |
| `Configuration` | Key/value setup state; values may hold encrypted secrets |
| `CloudflareDNSLog` | Imported DNS logs; unique `query_id` |
| `CloudflareNetworkLog` | Imported network/L4 logs; unique `session_id` |
| `CloudflareHTTPLog` | Imported HTTP logs; unique `request_id` |
| `LogImportHistory` | Gateway import run lifecycle with account, trigger, timestamps, and a running lease |
| `GatewayLogCheckpoint` | Last successful fetch and completed window end keyed by Cloudflare account and log category |
| `GatewayLogImportWindow` | Per-account and category time ranges, attempt counts, recovery state, and error details |
| `GatewayLogImportAttempt` | Durable per-run window outcomes keyed by run ID, category, and window start |
| `GatewayNotificationDelivery` | Email and Telegram queue and per-channel acceptance or failure, keyed by account and event |
| `ServiceMonitorState` | Confirmed outage state, target fingerprint, and consecutive sample count keyed by account, kind, and target |
| `Notification` | Local unread/read user-targetable notifications with JSON metadata |
| `AccessGrantEmail` | Account-scoped Access grant delivery queue and recent status history |

The three log models preserve Cloudflare payloads, including JSON collections. Each new row records the bound account as `sourceAccountId` and the provider event time as UTC `datetime` and integer `eventTimeMs`. The account and time index serves activity and insights. The time index serves retention. The additive migration normalizes legacy event times and copies valid account IDs from Network and HTTP payloads. Legacy DNS ownership remains unknown and those rows age out when their timestamps can be normalized.

## Authentication and secrets

- Browser JWT is stored as `auth_token` in `localStorage` and appended as a Bearer token by Axios. A 401 clears it and redirects to `/`.
- Only the singleton `LocalAdmin` can sign in. The JWT guard checks its current session version and profile. Password changes increment the version and revoke access from every previously issued token. Cloudflare directory records have no login credentials.
- Incomplete setup reports admin existence without exposing profile fields. The wizard uses the existing admin session or asks the admin to sign in before proceeding. Recovery starts at Cloudflare Account after the admin profile.
- Setup completion requires Cloudflare user details matching the configured email and account details matching the configured Account ID, both authenticated with the Global API Key. The server writes a verified completion marker only after both checks. Legacy completion flags require re-verification and existing records are retained.
- JWT secret uses `JWT_SECRET`; the code has a development fallback, but production must set a secure secret.
- Cloudflare credentials, SMTP passwords, and Telegram tokens use `server/backend/utils/crypto.util.ts` for encryption. Maintain `ENCRYPTION_KEY` compatibility.
- Required deployment configuration: `PORT`, `HOST`, `DATABASE_URL`, `UPLOADS_DIR`, `JWT_SECRET`, and `ENCRYPTION_KEY`. Optional cron fallback: `CRON_CLOUDFLARE_24HR_LOGS`. Saving a schedule in Settings takes precedence.

## Platform utility: PowerShell execution

`server/backend/utils/powershell.ts` exports `executePowerShellCommand<T>(command)`, with a default export of the same function. It launches `powershell.exe` on Windows and `pwsh` on other platforms via `child_process.spawn`, using `-NoProfile`, `-NonInteractive`, `-ExecutionPolicy Bypass`, and `-Command`.

The utility captures stdout/stderr, rejects on process launch errors or non-zero exits, and parses trimmed stdout as JSON into `T`. Empty stdout resolves as `null`; non-JSON stdout rejects with a truncated diagnostic. Callers must emit exactly one JSON value (for example, PowerShell `ConvertTo-Json -Compress`) and should treat the supplied `command` as trusted code: it is passed directly to the shell. Never compose it from unvalidated request input. This utility introduces a `pwsh` runtime dependency for non-Windows deployments.

## Build, local run, and deployment

- `npm run dev`: resolves `DATABASE_URL` from the shell, app `.env`, parent `.env`, or default in that order. The initializer and the `server/index.ts` watcher receive the same database URL. Next runs through the custom server. The dev preload clears Node's dependency-reporting flag before Next spawns its workers. The parent still watches the explicit `server/` path.
- `npm run build`: Prisma client generation, Next production build, then `tsc -p tsconfig.server.json` into `dist-server`.
- `npm start`: runs `dist-server/server/index.js`.
- `npm run db:init` applies pending committed migrations and records them together in a SQLite transaction when Prisma migration history exists. Development and packaged startup invoke the same initializer. The initializer provisions core, traffic, history, and notification tables for legacy databases and applies known upgrades in place.
- `npm run prisma:push` pushes schema state; prefer committed migrations for durable changes.
- `npm run release` builds/copies a portable release bundle. Docker uses Node 22, builds the app, persists `./data` to `/app/data`, initializes SQLite, then starts the single-port server.

## Current risks and work-in-progress signals

- The existing `README.md` is still the default Next.js scaffold. This memory bank and `ARCHITECTURE_AND_TDD.md` are more useful technical references.
- Automated tests cover setup resume and verification, administrator account workflows, and the identity migration. There is no package-wide test command. Lint and build have separate npm scripts.
- The standalone initializer covers only the core tables. The committed Prisma migration chain also creates traffic log and import-history tables. `Notification` still needs a migration.
- `executePowerShellCommand` bypasses PowerShell execution policy and accepts raw command text. Restrict future callers to fixed command templates with validated arguments, and do not expose arbitrary command execution through an HTTP API.
- The current working tree has uncommitted changes in application/dashboard/settings/sidebar/setup/API/Cloudflare/cron/schema areas and untracked R2, import, notification, bucket, and utility source. Treat them as active user work, not historical baseline.
- Build outputs (`dist-server`) and local SQLite data are currently tracked/modified, so inspect diffs carefully and avoid manual generated-file edits.

## Development decision guide

Check the [feature backlog](../memory-bank/feature-backlog.md) before implementing requested functionality. Reuse and update the matching item by ID or scope. Add a new unchecked item with a stable ID when needed and then proceed with the requested implementation, subject to any explicit approval or backlog-only instructions. Keep validation evidence with completed items.

1. For a new Cloudflare capability, add types and an adapter method in `cloudflare.service.ts`, expose it via a guarded feature controller/service, add a typed API wrapper, then add a page/component.
2. For local persistence, update Prisma schema and migration together; update `scripts/init-sqlite.js` if its supported fresh-install contract is retained.
3. For a user-visible flow, preserve the envelope and Axios handling, authorize it, show failure states, and document the change.
4. For scheduled import changes, protect against duplicate remote records and record both import history and notifications.
5. Update `CHANGELOG.md`, append `docs/DEVELOPMENT_ACTIVITY_LOG.md`, and revise this file when architecture changes.
