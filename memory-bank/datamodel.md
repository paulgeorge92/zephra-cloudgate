# Zephra CloudGate data model

> The Prisma schema defines the ORM shape. Traffic log initialization and ingestion were updated on 2026-12-06.

## 1. Persistence architecture

The application uses one SQLite database through Prisma Client 7 and `PrismaBetterSqlite3`. `PrismaService` resolves `DATABASE_URL` (default `file:./data/data.db`) relative to the process working directory, creates the parent directory, constructs the adapter, and connects/disconnects with the Nest module lifecycle.

There are no Prisma relations or foreign keys in the current schema. Connections to Cloudflare resources and users are represented by plain string fields. This makes remote reconciliation simple but moves integrity enforcement into services.

## 2. Ownership model

| Data | Authority | Local representation |
| --- | --- | --- |
| Local administrator | SQLite | Singleton `LocalAdmin` with password hash and session version |
| Cloudflare members | Cloudflare | Directory `User` projection keyed by `cloudflareId` |
| Applications | Mixed | Cloudflare Access/DNS/tunnel resources plus local `Application` projection |
| Setup and secrets | SQLite | `Configuration` key/value rows |
| Tunnels, DNS, policies, lists, devices, firewall, R2 | Cloudflare | Fetched on demand; mostly not persisted |
| Traffic logs | Cloudflare, then imported | Three local immutable log tables |
| Import runs, category checkpoints, and window attempts | SQLite | `LogImportHistory`, `GatewayLogCheckpoint`, `GatewayLogImportWindow`, `GatewayLogImportAttempt` |
| UI notifications | SQLite | `Notification` |
| Access grant email delivery | SQLite | `AccessGrantEmail` |

## 3. Model inventory

### `LocalAdmin`

The application creates the administrator in primary-key slot `1`. The stable UUID remains the JWT subject. The row stores the normalized email, name, bcrypt hash, timestamps, and session version. Password changes increment the version atomically. Authenticated reads use the current SQLite profile, and directory rows cannot authenticate.

### `User`

| Field | Type/constraint | Meaning |
| --- | --- | --- |
| `id` | UUID primary key | Local identity |
| `email` | unique normalized text | Directory contact and initial matching key |
| `name` | text | Display name |
| `role` | text | `MEMBER`, `GUEST`, or `CLOUDFLARE ADMIN` |
| `cloudflareId` | nullable unique text | Stable Cloudflare account-member ID for linked rows |
| `createdAt`, `updatedAt` | timestamps | Prisma-managed audit timestamps |

The local admin can share an email with a directory row. Member import reconciles by Cloudflare member ID first and only links a row by email when it is unlinked. Member create/update/delete still attempts corresponding Cloudflare operations on a best-effort basis.

### `Application`

| Field | Type/constraint | Meaning |
| --- | --- | --- |
| `id` | UUID by default, primary key | Stable CloudGate identity. Existing records retain their IDs. |
| `accessAppId` | nullable unique text | Optional Cloudflare Access application reference |
| `name`, `logoUrl` | text / nullable text | Presentation |
| `publicUrl` | nullable text | JSON-encoded string array despite singular column name |
| `destinationType` | text | UI uses `URI` or `IP`; import can write `CIDR` |
| `destinationUrl` | text | Origin URL or imported private destination |
| `exposureType` | text | `LOCAL`, `PUBLIC`, `PUBLIC_WITH_ACCESS`, or `WARP` |
| `tunnelId` | nullable text | Usually a single ID; import may store a JSON array string |
| `dnsRecordId` | nullable text | Usually one ID; import may store a JSON array string |
| `createdAt`, `updatedAt` | timestamps | Local timestamps |

The table stores local-only records and published or imported projections. Local records own their metadata even when linked to Access. Application responses normalize legacy host and tunnel fields. Reads of published and imported records perform destination health checks. Local origins are saved as metadata.

### `Configuration`

| Field | Type/constraint | Meaning |
| --- | --- | --- |
| `id` | Text primary key with UUID default | Row identity |
| `name` | text, not unique | Logical key |
| `value` | text | Plain, JSON, or encrypted value |

Known keys include `cf_account_id`, `cf_email`, `cf_global_api_key`, `cf_api_token`, `cf_team_name`, `setup_complete`, `smtp_host`, `smtp_port`, `smtp_user`, `smtp_pass`, `smtp_enc`, `server_profile`, and `gateway_log_import_schedule`. The schedule key stores a five-field cron expression evaluated in IST.

Global API key, API token, and SMTP password are AES-256-GCM strings formatted `iv:authTag:ciphertext`. `server_profile` is JSON. Services keep the earliest row, update it, and delete duplicates, compensating for the lack of a unique index.

Dashboard weather uses a single row with `id` and `name` set to `weather_location`. The JSON value holds provider `open-meteo`, the numeric place ID, city name, latitude, longitude, and optional region, country, ISO country code, and timezone. Saves verify the place ID before an upsert. The dashboard forecast cache lives in memory.

### `CloudflareDNSLog`

Persists Gateway DNS activity. `query_id` is the remote unique key. Core dimensions include query/type, policy/location, source/destination, protocol/time, decision/block state, user/device, geographic/colo data, DNS response/resolver fields, categories, resolved IPs/countries/continents, CNAMEs, application IDs, tunnel type, and response time. Collection-shaped fields use Prisma `Json` but importer code currently passes JSON strings.

### `CloudflareNetworkLog`

Persists L4/network sessions. `session_id` is unique. It includes account/user/device/network/rule IDs, action, source/destination/override addresses and ports, transport/SNI, authentication time, geography, proxy/protocol, Access audiences, colo/metal, application/category IDs, redirect URI, and registration ID.

### `CloudflareHTTPLog`

Persists HTTP Gateway activity. `request_id` is unique; `session_id` is not. It includes identity/rule/action data, host/method/version/status/URL, source/destination, uploads/downloads and DLP matches, file/block metadata, headers, AV/quarantine state, geography, Access app, application/category IDs, certificate/isolation/forensic fields, redirect/registration, generative-AI fields, app control/status, and DLP data classes/tags/sensitivity levels.

Each traffic table has nullable `sourceAccountId` and `eventTimeMs` columns. Imports fill them from the account-bound reader and the provider event timestamp. Legacy Network and HTTP events use a valid recorded account ID. Legacy DNS ownership stays unset. A normalized integer timestamp allows reliable comparison across legacy SQLite date formats. The indexes on `(sourceAccountId, eventTimeMs, id)` and `(eventTimeMs, id)` support scoped reads and bounded pruning.

### `LogImportHistory`

| Field | Meaning |
| --- | --- |
| `id` | UUID primary key |
| `job_name` | Scheduled/manual job identifier |
| `started_at`, `completed_at` | Lifecycle timestamps |
| `status` | `STARTED`, `SUCCESS`, or `FAILED` by convention |
| `message` | Human-readable outcome |
| `accountId`, `trigger` | Configured account and manual or scheduled origin. Older values can be unknown |
| `leaseUntil` | Expected liveness for an in-progress run. Expired leases allow the timeline to identify interrupted runs |

### `GatewayLogCheckpoint`

The composite primary key is `accountId` and `category`. The category is DNS, Network, or HTTP. `windowEnd` records the end of the last completed window and `lastSuccessfulFetchAt` records its completion time. Both are stored in UTC. The first fully successful fetch creates a checkpoint for that category, including when Cloudflare returns an empty window.

### `GatewayLogImportWindow`

The composite key is `accountId`, `category`, and `windowStart`. It stores the exact UTC start and end, attempts, retry state, scheduled occurrence, owning run, lease expiration, and last error. A successful or skipped window advances the collection boundary. A successful window updates `GatewayLogCheckpoint` in the same transaction.

### `GatewayLogImportAttempt`

The composite key is `runId`, `category`, and `windowStart`. The row records the window end, attempt number, outcome, available attempt timestamps, and reason. Window transitions and saved attempt outcomes share a transaction. Overwriting a window's active run during a retry preserves the preceding run's outcome.

### `GatewayNotificationDelivery`

Each row records a queued message and delivery outcome for an account, event, and channel. Import outcomes carry their run ID, while weekly digests are keyed by the IST week boundary. The queue stores the destination and transient message text. The additive `20261208000000_add_notification_email_details` migration adds nullable `emailDetails` for the SMTP template’s structured counts, coverage, or service state. Rows created before that migration still send using their saved plain text. Terminal records retain the subject, status, and sanitized failure reason and clear the body and email details. Telegram tokens use the existing encryption utility and are stored under `telegram_notifications` in Configuration.

### ServiceMonitorState

Monitoring preferences are stored in Configuration for the verified Cloudflare account and default to disabled. The additive `20261207000000_track_service_monitor_state` migration adds one row per account, target kind, and target ID. Each row retains the last five-minute slot, consecutive check count, and confirmed outage state. An origin fingerprint detects destination changes without storing the URL in monitoring state. Each outage or recovery writes an in-app Notification and any configured GatewayNotificationDelivery rows in the same transaction, keyed to that transition's slot.

### `Notification`

| Field | Meaning |
| --- | --- |
| `id` | UUID primary key |
| `title`, `message` | User-facing notification content |
| `type` | Optional category, currently cron uses `cron` |
| `userId` | Optional target string; not a relation and not currently filtered on reads |
| `read` | Boolean, default false |
| `metadata` | Optional JSON payload |
| `createdAt` | Creation timestamp |

Unread reads return all unread notifications, regardless of authenticated user.

## 4. Database communication paths

```text
Controller/service
  -> injected PrismaService
  -> generated Prisma model API
  -> better-sqlite3 adapter
  -> SQLite file from DATABASE_URL
```

Normal operations use Prisma CRUD/count/upsert/createMany. Two exceptions use raw SQL:

- Setup reset queries `sqlite_master`, disables foreign keys, and deletes every non-system table using escaped table names.
- The standalone initializer uses `better-sqlite3` to bootstrap the core tables and applies the committed identity migration to databases without Prisma migration history.

## 5. Important data flows

### Setup configuration

Setup writes one row per configuration key. Secret fields are encrypted before write and decrypted only in backend services. Reads intentionally omit SMTP password and API token, but `getCloudflareConfig` currently returns the decrypted global API key to an authenticated browser.

The `server_profile` JSON stores the logo URL, while uploaded image files live in `UPLOADS_DIR`. A new file is written before saving the profile. A failed profile save cleans up the new file. A successful replacement or removal cleans up the previous managed file after the database commit.

### Cloudflare reconciliation

`CloudflareService.importData()` fetches members, DNS records, tunnel ingress, and Access applications. Member reconciliation matches Cloudflare member IDs first and uses normalized email to link previously unlinked directory records. It prunes linked directory rows only after receiving a complete provider snapshot. Local administrator credentials and unlinked directory users stay outside that reconciliation.

Application import uses matching DNS CNAMEs and exact public ingress rules in remotely managed tunnels. It groups routes by their configured origin and writes hostname, DNS ID, and tunnel ID lists. Import prefers the Access app name and uses the origin as a fallback. Distinct Access app IDs remain separate. Reconciliation uses the Access ID or a verified hostname to reuse the local ID. It can remove superseded duplicate rows and published rows whose linked Access app is missing and that have no matching route. Linked and unlinked `LOCAL` records retain their metadata.

`Application.nameManagedLocally` and `Application.logoManagedLocally` track which display fields CloudGate owns. Import seeds new projections with provider-managed fields and preserves fields the user later changes, including a null logo. The migration marks existing presentation as CloudGate-owned. When import consolidates duplicate projections, it preserves local presentation and retains a separate record when collapsing it would discard a conflicting local value.

`UnpublishedTunnelHostname` stores exact hostnames removed or renamed through tunnel management and the time each was removed. Import omits those names from Access projections until a snapshot started after the removal verifies matching tunnel DNS and ingress.

`Application.sharedPublicHostnames` records public hostnames adopted from existing tunnel routes. Add and Edit reject new assignments of a public hostname or origin host and port that another CloudGate record already uses. Existing duplicate assignments from imports or earlier releases can be left in place during an edit or removed. App edits keep DNS and ingress for adopted hostnames and for hostnames still used by another CloudGate application. Import preserves separately saved application references.

WARP application records store the configured origin and tunnel and can optionally store a Cloudflare Access application ID. Cloudflare owns private route IDs and routing. Import retains route-only records and preserves the configured origin and tunnel on reconciled WARP records.

`Application.managedResources` records Cloudflare Access app and private route IDs created by CloudGate. Older records start without inferred Access or private route ownership. Public DNS ownership is verified using the stored record ID and matching CloudGate application comment. `Application.deletionProgress` records completed cleanup and unpublished hostname candidates until the application row is deleted in the final transaction.

`ApplicationRollback` stores one in-progress Add or Edit operation independently of the application row, so a failed creation leaves no application entry. The row records the application name, optional existing application ID, Cloudflare account ID, encrypted rollback steps, and a short recovery error. Successful saves clear it in the SQLite application transaction. Rollback updates any recreated DNS references and clears the row after recovery completes.

`AccessGrantEmail` stores the Cloudflare account and Access app IDs, application name, recipient, delivery status, a sanitized failure reason, and timestamps. It persists independently of application records. The worker checks the current grant before sending and uses a conditional SQLite update when claiming an email. SMTP credentials are read from encrypted configuration, and the queue stores neither credentials nor email contents.

### Scheduled log import

The scheduled importer creates a history record and works from each category's latest completed or skipped boundary to the scheduled cutoff. It reads windows of up to 24 hours, with up to seven per category per run. Each page is transactional. Inserts skip conflicts on `query_id`, `session_id`, or `request_id`. A failed first attempt is retried on a later scheduled run for the same UTC range. A second failure marks the window skipped and leaves the previous successful checkpoint in place. Earlier saved pages remain available.

Traffic retention uses event time. The importer and scoped read APIs exclude events older than 365 days. A midnight IST job deletes expired rows in batches of 1,000. Rows with an unparseable legacy timestamp stay outside time-based reads and deletion. Date-filtered tables and analytics query the account and event time index. Analytics uses completed import windows to mark coverage. Table payloads project category-specific fields and strip HTTP query strings. The admin details endpoint reads a single retained account event when opened.

## 6. Schema/migration/initializer state

Committed migrations currently contain:

1. `20260628074909_add_cloudflare_logs_tables`: creates the three original tables plus all three log tables and unique indexes.
2. `20260628082618_add_log_import_history`: creates import history.
3. `20261129000000_separate_local_admin_and_directory`: moves the administrator into `LocalAdmin`, separates its Cloudflare membership if present, and enforces unique directory emails and provider membership IDs.
4. `20261130000000_separate_application_access_identity` adds the optional `accessAppId` and backfills legacy records from their existing IDs.

`20261206000000_provision_notifications` creates the `Notification` table. `20261206010000_track_gateway_log_checkpoints` adds per-account category checkpoints. `20261206020000_track_gateway_log_windows` adds import window history and retry state. The standalone initializer applies these additive migrations on fresh and legacy databases. Prisma-managed databases apply pending committed migrations transactionally through the initializer.

`20261206030000_index_gateway_log_activity` adds the activity columns and indexes and backfills available timestamps and account IDs without deleting rows during initialization.

`20261206040000_track_gateway_import_history` adds run ownership, trigger, lease, and a timeline index, then creates the attempt table. It backfills older run ownership when retained windows identify exactly one account. Historical trigger and account information with insufficient evidence stays unset.

`20261206050000_queue_gateway_notifications` adds the delivery queue and its account, event, and channel uniqueness constraint.

Validate each schema change against a disposable empty SQLite file and an existing database. Check both the startup initializer and the Prisma migration schema.

## 7. Data integrity and evolution guardrails

- Add a committed migration with every persistent schema change.
- Validate migrations from empty and upgrade databases; do not validate only with `prisma db push`.
- Add database uniqueness for `Configuration.name` before assuming one row per key.
- Normalize `Application.publicUrl`, `tunnelId`, and `dnsRecordId` to consistent array/scalar semantics before building more logic on them.
- Use real Prisma JSON values rather than pre-stringifying unless the adapter requires and tests confirm it.
- Add idempotent log ingestion (`skipDuplicates`, upsert, or explicit time/ID reconciliation) before repeated imports.
- Wrap multi-table local operations in Prisma transactions where partial writes are invalid.
- Never commit database files, WAL/SHM files, production exports, or configuration secrets.

