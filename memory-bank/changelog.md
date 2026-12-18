# Zephra CloudGate consolidated changelog

This is the durable feature/change ledger requested for the memory bank. Dates reflect repository history where committed. Items under **Unreleased working tree** describe the checked-out source and may not yet belong to a release commit.

## Unreleased working tree — snapshot 2026-12-07

- Migrate Gateway ingestion to Cloudflare Log Explorer, recover missed scheduled slots, and store bandwidth from completed Network sessions (LOG-16).

- Keep Windows dashboard responses available while adapter details and counters warm up. Preserve recently measured rates during brief collector stalls and retry the collector when needed (`DASH-03`).
- Gate branch and tag builds on a tracked-file check, a secret scan, and native Windows and Linux x64 tests and installer smoke tests (`OPS-05`).
- Publish tagged Windows ZIP and Linux tar.gz releases with SHA-256 checksums and fresh-install scripts (`OPS-06`, `OPS-07`).
- Discover public stable releases in Settings and upgrade a supported native PM2 installation with SQLite backup and rollback (`OPS-08`).
- Use responsive Settings tabs with direct links, in-memory drafts, and on-demand Access grant delivery history (`UX-06`).
- Adapt management screens, sign-in, and setup to phone, tablet, and desktop widths. Use a shared navigation drawer and tablet rail, scrollable dialog bodies, and locally scrolling tables (`UX-07`).
- Select a weather city in Settings and use its saved coordinates for dashboard weather (`DASH-04`).
- Show Gateway log totals and paginated events ahead of charts and rankings (`LOG-13`).
- Add Gateway Logs policy names, amber Bypass, searchable filters, clickable rankings, and per-tab import window times (`LOG-14`).
- Refresh Top blocking DNS policies twice daily on a separate IST schedule. Reuse exact per-hour counts and refresh overdue rankings after restart (`LOG-15`).
- Record server-side API, provider, background job, stream, and update errors in PM2 logs with request or job IDs, original stacks and causes, and credential redaction (`OPS-13`).
- Show the fetched event range in IST and the elapsed import time in Gateway log emails (`NTF-02`).
- Prevent the development worker test from recursively launching Node workers during release validation (`OPS-05`).
- Use the Compact Notice HTML design for new Access grants. Use Server Profile branding, include an optional application logo, and link to a matching private web origin with WARP instructions (`APP-13`).
- Use Compact Notice for SMTP tests, Gateway import results and weekly insights, and application and tunnel outage and recovery emails. Preserve plain-text content and show the app logo in application outage emails when available (`APP-13`, `NTF-02`, `NTF-04`, `NTF-06`).
- Install the public Windows release directly with PowerShell, using either the latest release or a version tag (`OPS-07`).

### Fixed

- Group hosted Gateway log subdomains under the registered parent domain (`LOG-08`).
- Resolve compact Gateway policy UUIDs against hyphenated rule IDs in the Logs screen and CSV export (`LOG-14`).
- Hide Windows console windows during dashboard telemetry and packaged startup under PM2 (`DASH-03`).

- Bound scheduled Cloudflare traffic pagination, make log inserts safe to replay, and provision the SQLite tables used by the importer on fresh and legacy installations (`LOG-02`).
- Verify posture saves against the edited settings, handle normalized durations and delayed readback, and show one error with a reload option when Cloudflare reports different values (`DEV-03`).
- Show decoded, editable conditions on the Device Profile edit screen and preserve complex rules in Advanced Wirefilter (`DEV-03`).
- Display decoded device profile targeting with the same condition layout as Gateway rule details (`DEV-03`).
- Align the Device Profile detail layout and routing actions across desktop and mobile (`DEV-03`).
- Accept empty Browser Extension profile lists and other valid filtered device profile results despite Cloudflare's unfiltered count (`DEV-03`).
- Restore the active-registration filter and deduplicate Devices inventory cards by Cloudflare device ID (`DEV-02`).
- Preserve traffic and identity conditions through Gateway rule creation and readback. Add advanced Wirefilter and validate incomplete visual conditions (`GW-02`).
- Resolve saved Gateway rules with scalar IP matches, excluded port sets, nested logic, and array quantifiers in the visual breakdown. Preserve unfamiliar clauses and the original Cloudflare text (`GW-02`).
- Resolve Virtual Network UUIDs to live Cloudflare names in saved Network and HTTP rules (`GW-02`).
- Manage existing Gateway rules with prefilled editing, a review before saving, status changes, disabled cloning, and a verified precedence preview (`GW-04`).
- Add Manage in Cloudflare shortcuts for Firewall rules, Tunnels, Devices, and Reusable Lists (`UX-05`).
- Include the open Gateway rule’s Cloudflare ID in the Firewall shortcut (`UX-05`).
- Reuse Manage in Cloudflare on Access Policy and R2 bucket details. Centralize the six dashboard routes in a switch keyed by resource type (`UX-05`).
- Validate reusable-list values and duplicates, preview downstream references, and verify confirmed list changes against Cloudflare (`LST-02`).
- Preview live dependencies and block deletion of reusable Access policies or Zero Trust lists until their references are resolved (`POL-05`).
- Expand the reusable and app-only Access policy editors to cover Cloudflare selectors. Preserve provider-created rules and reject incomplete conditions (`POL-04`).
- Show live application DNS ownership and use the application save workflow for DNS changes, including verified record replacement when a hostname moves zones (`DNS-02`).
- Show live Cloudflare tunnel health on Application Details and count saved CloudGate apps per linked tunnel (`TUN-06`).
- Show action results as shared toasts across Settings and the rest of CloudGate (`UX-04`).
- Test SMTP form changes without saving and use the saved Instance Name as the email sender display name (`APP-13`).
- Start development and packaged installations with pending SQLite migrations by upgrading Prisma-managed databases in place (`OPS-02`, `APP-11`).
- Require a verified reusable policy for Protected app publication, show all hostnames in the final review, and confirm Access before publishing across zones (`APP-04`).
- Propagate tunnel hostname deletion to account- and zone-scoped Cloudflare Access apps and show the changes in the deletion preview (`TUN-04`).
- Prevent Add and Edit Application from assigning a public hostname or origin host and port already used by another CloudGate application (`APP-07`).
- Show the Cloudflare status, error code, or network failure when Access app creation fails (`APP-04`).
- Report specific Access validation failures for shared protected hostnames and verify that a rejected create leaves no application record (`APP-07`).
- Prefill existing hostnames in Edit Application using the same subdomain and zone controls as Add Application (`APP-10`).
- Tunnel hostname deletion removes sibling path rules and updates all affected applications. Access records alone cannot restore a removed publication during import (`TUN-04`).
- Repeated imports preserve application names and logos managed in CloudGate, including removed logos, while refreshing Cloudflare routing (`APP-14`).
- Edit Application uses the shared dropdowns and the same IP origin fields as Add Application. URI origins use a single URL field.
- Enforce verified setup on management APIs while preserving first-run and resume access (`ONB-09`). Removed the unused legacy health endpoint.
- Development startup uses the same database target for initialization and the server when `DATABASE_URL` is configured in `.env`.
- An existing local admin can resume interrupted first-run setup without creating a second account.
- Verification blocks setup completion until Cloudflare confirms the email and key and returns the requested account.
- Setup verification shows the failing Cloudflare check, provider response details, or connection error.

### Added

- Send Gateway import outcome emails to the local administrator and show channel delivery status (`NTF-02`).
- Configure and test optional Telegram notifications with an encrypted bot token (`NTF-03`).
- Deliver weekly Gateway insights on Mondays at 18:00 IST using the preceding calendar week (`NTF-04`).
- Download filtered DNS, Network, and HTTP events as CSV using the visible columns and IST timestamps (`NTF-05`).
- Enable outage and recovery alerts in Settings for published HTTP(S) origins and Cloudflare tunnels (`NTF-06`).
- Drop files and folders into an open R2 folder, preserve nested paths and empty directories, and retry failed items. Uploads and downloads preserve the object key, MIME type, and binary content (`R2-03`).
- Recognize existing zero-byte folder markers regardless of MIME type and allow opening and deleting empty folders (`R2-02`, `R2-04`).
- Verify that an R2 bucket is empty before enabling Delete and recheck before removing it. Report duplicate bucket names and Cloudflare deletion conflicts (`R2-04`).
- Verify supported R2 preview formats and size limits, show file-specific explanations with a download option, and restrict public links to enabled Cloudflare domains (`R2-05`).
- Show R2 upload bytes and provider confirmation, cancel transfers, upload files over 300 MB through optional S3 credentials, and stream private files to the browser's native download manager (`R2-07`).

- Apply shared action and email filters and drill into hostname or registrable-domain groups (`LOG-08`).
- View Gateway import status and durable run and window history in IST, including retries and skips (`LOG-09`).

- Redesign Logs with an IST Overview, category charts and tables, session-scoped additional columns, policy and device names, normalized actions, and on-demand event details (`LOG-12`).

- Trigger an immediate Gateway log import from Logs and refresh the views when it finishes (`LOG-10`).
- Save the Gateway import schedule in Settings, apply it immediately, and show the next run in IST (`LOG-11`).

- Retain Gateway traffic for 365 days, exclude expired events from imports and reads, and prune expired events at midnight IST (`LOG-05`).
- Browse configured-account DNS, Network, and HTTP activity from SQLite with cursor pagination, IST timestamps, and approved fields (`LOG-06`).
- Show top DNS names, blocked DNS queries, and unique HTTP hosts per user in the latest checkpoint-based 24-hour periods (`LOG-07`).

- Retry the exact failed Gateway log window on the next scheduled run, record skips, and catch up independently by category (`LOG-04`).
- Schedule Gateway log imports in IST and display the persisted last successful fetch and window end by category (`LOG-03`).
- Revoke a device's WARP access or delete its Cloudflare device record and associated registrations. Preview the affected enrollments and verify the outcome before reporting success (`DEV-03`).
- Edit existing device posture checks with an Access and Gateway impact review, find devices by tag, request an individual profile through Cloudflare targeting, and revoke a selected WARP registration (`DEV-03`).
- Manage Cloudflare WARP and Browser Extension profiles, including the Default WARP settings, routing, and dependency-checked custom profile deletion (`DEV-03`).
- Search Cloudflare physical devices and view their inventory, registration profiles, live WARP telemetry, and available diagnostics on a dedicated detail page (`DEV-02`).
- Send email for new individual Cloudflare Access grants and offer SMTP testing, delivery history, and retries in Settings (`APP-13`).
- Track and retry interrupted application rollbacks from Applications while preserving existing SQLite records and required Access protection (`APP-12`).
- Preview and resume application cleanup for verified Cloudflare resources while preserving shared and externally managed resources (`APP-11`).
- Edit reusable Access policies in place and manage ordered reusable or app-only attachments (`POL-03`).
- Configure account identity providers and Instant Auth for supported Cloudflare Access apps from Add and Edit (`APP-15`).
- Publish or edit WARP applications with effective private route checks, route creation, and optional Access policy protection (`APP-05`).
- Add and Edit Application can borrow an unassigned Cloudflare public hostname on the same tunnel and origin (`APP-07`).
- Edit applications directly from their cards with the shared application editor (`APP-10`).
- Edit or delete tunnel public hostnames from Published Applications. Preview DNS and application impact and optionally delete eligible single-hostname CloudGate records (`TUN-04`).
- Import All discovers DNS-backed public tunnel hostnames without an Access app and groups them by origin. When one matching Access app can represent the group, the import uses its name and retains its link (`APP-14`).
- Edit existing applications from their details page. CloudGate verifies ownership before updating public DNS and tunnel ingress, updates supported Access apps in place, and attempts to restore remote changes if a save fails (`APP-10`).
- Local applications can create private Cloudflare Access apps with optional reusable policies. The wizard loads live Access apps and policies (`APP-02`).
- Independent local application records and optional existing Cloudflare Access links (`APP-02`).
- User deletion now offers a separate membership-only and directory removal option after reviewing affected policies and lists (`USR-03`).
- User deletion impact preview, policy and list cleanup, and Cloudflare administrator protection (`USR-03`).
- Server logo upload, preview, replacement, and removal in setup and Settings (`ONB-08`). The app serves validated images from `UPLOADS_DIR`.
- Current-password-confirmed administrator profile edits, session revocation after password changes, and separate local and Cloudflare identities (`ONB-07`, `ONB-11`, `USR-05`).
- R2 Storage backend module and UI for bucket creation/deletion, bucket detail, object browsing, upload, preview, download, public-domain discovery, and object deletion.
- Local notification model, guarded notification API, dashboard unread-notification display, and cron success/failure notifications.
- Import feature source for manual log ranges and Cloudflare reconciliation; it is not registered in the application module and is not release-ready.
- Reusable cross-platform PowerShell execution utility with JSON output parsing.
- Extended application creation/import behavior for multiple public URLs and multi-resource Cloudflare reconciliation.
- Expanded dashboard behavior including cached Cloudflare counts, platform network sampling, storage caching, weather caching, and PowerShell-assisted host integration.
- Developer governance files: contributor instructions, existing technical memory bank, activity log, root changelog, and this six-document `memory-bank/` set.

### Changed

- Share dashboard CPU, RAM, and network samples across tabs, refresh them together at the shared one-second interval, and pause while hidden (`DASH-03`).
- Stream Windows network counters from a single hidden process during dashboard use and stop it when idle (`DASH-03`).
- Show a dash while dashboard network rates are unavailable and add only measured rates to the chart (`DASH-03`).
- Read fresh Windows adapter counters each interval to fix stale rates during active transfers (`DASH-03`).

- Setup/configuration state is stored in SQLite with legacy `config.json` migration and duplicate-key cleanup.
- Server configuration/profile and Cloudflare settings are surfaced in setup and settings UI.
- Navigation includes R2 Storage and dashboard notifications.
- Shared API/contracts contain R2, notification, expanded setup verification, application, firewall, device, and telemetry shapes.
- Prisma schema includes `Notification`; no matching committed migration exists yet.

### Known incomplete behavior

- Fresh schema setup is not aligned: `db:init` creates only three core tables and migrations do not create `Notification`.
- Logs UI is static sample data even though live log APIs and persisted cron imports exist.
- Application update/delete do not fully synchronize/clean up Cloudflare resources.
- Manual `ImportModule` is inactive and currently has import/provider issues.
- Automated test coverage and test scripts are minimal.

## 2026-06-28 — Cloudflare log import

### Added

- Five-field scheduled cron runner for 24-hour Cloudflare Gateway log imports.
- Broad SQLite models/tables for DNS, network, and HTTP traffic logs.
- `LogImportHistory` lifecycle records.
- Cloudflare Gateway analytics pagination and combined 24-hour log retrieval.
- Portable release-bundle generator with Unix and PowerShell run/start scripts.
- Architecture and TDD reference document.

### Changed

- Application module registers cron processing.
- Package scripts include release generation.

## 2026-06-26 — Single-port application

### Added

- Unified custom server hosting Next.js and NestJS on one HTTP port.
- `/api/v1` API mounting and `/uploads` static serving.
- Dockerfile, Docker Compose, shared environment example, development watcher, and SQLite initializer.
- Unified root package/lockfile, TypeScript build configuration, and Prisma configuration.
- Server-side logs proxy endpoints and frontend audit-log route shell.

### Changed

- Previously separate `frontend/` and `backend/` applications were consolidated into the current `zephra-cloudgate/` source tree.
- Frontend and backend contracts/import paths were adjusted for the combined repository.
- Dashboard host/network behavior and application integration were adapted to the unified runtime.

## 2026-06-07 — Initial product baseline

### Added

- Next.js/React dark administration UI with setup, login, dashboard, users, tunnels, applications, devices, firewall, policies, reusable lists, settings, and route-specific detail/create screens.
- NestJS feature modules for authentication, setup, applications, Cloudflare, dashboard, users, tunnels, devices, DNS/domains, firewall, policies, and lists.
- Prisma/SQLite models for users, applications, and configuration.
- Local administrator creation, bcrypt authentication, JWT guard/strategy, and `/auth/me` validation.
- Cloudflare account member, tunnel, route, DNS, Access app/policy/group, device/posture, Gateway list/rule/metadata, verification, and import integrations.
- Application health checking and detail page.
- Metadata-driven Gateway wirefilter expression builder/parser.
- Tailwind/Base UI/shadcn-style visual primitives, glass-panel theme, charts, modals, pagination, and loading screen.
- Initial repository, lint, TypeScript, and editor configuration.

### Changed (same-day follow-up)

- Removed accidentally tracked database/build helper artifacts through `.gitignore` updates.
- Added the Next application-health route and application detail page.
- Expanded application creation/detail behavior and related shared types.


- Gate U1.5 (ANA-02): add historical service mapping and owner confirmation, reconcile canonical sessions once, publish exact compatible import-window aggregates, expose revision-bound Analytics read contracts, and refine the isolated Graphite Ember prototype. Production UI development remains pending Gate U2.
- Gate U2 (ANA-03): add the production `/analytics` workspace with six dark-only views backed by published Analytics APIs, explicit partial/stale/unavailable states, reporting/member/device filters, ranking drill-downs, and navigation to Logs or managed resources. No production deployment, migration, or backfill was performed.
