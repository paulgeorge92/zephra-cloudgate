# Development activity log

This is an append-only operational record for meaningful repository work. It complements `CHANGELOG.md`: the changelog describes release-relevant outcomes, while this log records implementation and maintenance activity. Do not record secrets, tokens, personal data, or raw production log content.

## Entry format

```md
## YYYY-MM-DD â€” short activity title

- Scope: files/features touched
- Work: factual summary of what changed or was investigated
- Validation: commands/tests run and outcome, or `not run` with reason
- Follow-up: known risk or next action, if any
```

## 2026-10-13 â€” Repository knowledge baseline

- Scope: developer documentation only (`AGENTS.md`, `CHANGELOG.md`, `docs/MEMORY_BANK.md`, this file).
- Work: inspected runtime wiring, UI routes, API modules, Prisma schema/migrations, scripts, Docker configuration, git history, and current worktree state; created durable onboarding and maintenance context.
- Validation: documentation cross-checked against source and commits `c2f6c7d`, `97b3625`, `d916e4c`, and `be648c1`; no runtime behavior changed.
- Follow-up: keep the memory bank aligned with the actively evolving R2, notification, import, and log-ingestion work.

## 2026-10-13 â€” PowerShell execution utility documented

- Scope: `server/backend/utils/powershell.ts`, developer documentation.
- Work: recorded the utility's platform executable selection, non-interactive process options, JSON-only output contract, error behavior, and command-injection considerations in the memory bank.
- Validation: reviewed the source implementation; no runtime behavior changed.
- Follow-up: use fixed PowerShell command templates with validated arguments and add direct unit tests when the first feature adopts this utility.

## 2026-11-28 â€” Full repository architecture memory bank

- Scope: documentation (`memory-bank/*.md`, `CHANGELOG.md`, this activity log).
- Work: reviewed the current `src`, `server`, `prisma`, configuration, scripts, Docker/release tooling, existing documentation, Git history, and active working-tree state; documented runtime architecture, UI/backend design, complete Prisma ownership model, build/release process, consolidated feature history, development guardrails, and current schema/import/log/R2/testing risks.
- Validation: cross-checked controller routes, API client calls, Nest module composition, Cloudflare adapter paths, Prisma schema/migrations, package scripts, and historical commits; no runtime source or generated artifact changed.
- Follow-up: align migrations and `db:init` with `Notification`, activate or remove the incomplete import module, make log ingestion idempotent, and replace the static logs screen with an intentional data source.

## 2026-06-28 â€” Cloudflare log import cron job

- Scope: cron module, Cloudflare log persistence, migrations, release tooling.
- Work: added the committed log-import scheduling feature and its database support (commit `be648c1`).
- Validation: not reconstructed from historical commit metadata.

## 2026-06-26 â€” Single-port deployment

- Scope: custom server deployment model.
- Work: changed the committed runtime to serve Next.js and NestJS through one port (commit `d916e4c`).
- Validation: not reconstructed from historical commit metadata.

## 2026-11-28 â€” Codebase gap and coverage audit

- Scope: [gap inventory](../memory-bank/gaps.md) and this activity log.
- Work: audited security boundaries, setup, resource workflows, persistence, scheduled imports, UI behavior, build and release tooling, and automated coverage.
- Validation: both no-emit TypeScript checks passed. Lint reported 16 errors. In-memory SQL confirmed the missing notification table. The installed SQLite addon failed to load under the active Node runtime due to an ABI mismatch.
- Follow-up: the gap inventory records code evidence, release priorities, and areas that still need runtime or provider verification.

## 2026-11-28 â€” Project discovery questions

- Scope: [open questions](../memory-bank/open-questions.md) and this activity log.
- Work: recorded outstanding product, permissions, deployment, resource ownership, data lifecycle, UX, compatibility, and release decisions as a numbered questionnaire.
- Validation: checked question identifiers and local references. Documentation-only change.

## 2026-11-28 â€” Resume interrupted first-run setup

- Scope: setup status, local admin session handling, and first-run wizard.
- Work: exposed only admin existence on public setup status, reused the existing admin session or sign-in, and preserved the existing account. Authentication responses now select public user fields explicitly.
- Validation: two regression tests passed. The production frontend build and backend no-emit check passed. The running preview reported an existing admin and incomplete setup. Scoped lint had no errors. Repository lint still reports the 16 existing errors.
- Follow-up: full browser interaction was not exercised in the dev preview.

## 2026-11-28 â€” Enforce Cloudflare verification during setup

- Scope: Cloudflare credential verification, setup completion, and the first-run wizard.
- Work: verified the authenticated email and exact account through Cloudflare user and account lookups. Setup now writes its completion marker only for successfully verified credentials that stayed unchanged during verification. Legacy completion markers require re-verification.
- Validation: ten mocked regression tests passed, including wrong key, mismatched email or account, timeout, and stale credentials. Production frontend build and backend no-emit checks passed. The dev server reported incomplete setup and rejected unauthenticated completion. Repository lint reports 15 pre-existing errors.
- Follow-up: live Cloudflare and browser scenarios were not exercised.

## 2026-11-28 â€” Cloudflare setup error details

- Scope: setup verification diagnostics and local preview.
- Work: included the failing lookup, HTTP status, sanitized provider messages and codes, and connection errors. Restarted the loopback preview with outbound HTTPS after a credential-free check showed the restricted runtime could not reach the provider.
- Validation: 11 regression tests and the production frontend build with backend no-emit check passed. Local preview returned HTTP 200. Repository lint still reports 15 unrelated errors.

## 2026-11-29 â€” Feature backlog baseline

- Scope: the feature backlog and contributor guidance.
- Work: mapped current application and deployment capabilities to the owner's requirements. Recorded implemented, partial, planned, deferred, and undecided work with stable identifiers.
- Validation: checked backlog source references and item IDs. The previous dev preview was unavailable during the read-only check. Statuses reflect source and existing verification evidence.

## 2026-11-29 â€” Administrator profile, sessions, and directory identities

- Implemented ONB-07, ONB-11, and USR-05. Settings verifies the current password for account edits. Password changes revoke issued sessions, JWTs expire after seven days, and concurrent bootstrap permits one administrator.
- Added a SQLite migration that preserves the administrator ID and credential hash and separates Cloudflare directory membership. Imports match provider member IDs before normalized email and prune linked members only after a complete snapshot.
- Validation passed for 12 regression tests, the production frontend build, backend TypeScript checking, and repeated initialization of a disposable SQLite database. SQLite migration SQL and the Nest API passed against disposable databases. Prisma CLI migration deployment returned an empty schema-engine error. Repository lint reports 15 existing errors. Browser and live-provider flows were outside the executed checks.

## 2026-11-29 â€” Windows dev startup with Node 24

- Reinstalled the local `better-sqlite3` native addon for Node 24.22.1, ABI 137. The previous addon was built for ABI 127. npm 12 skipped its lifecycle script during a plain rebuild, so the SQLite package's install script was invoked directly.
- Verified an in-memory SQLite query, `npm run dev` startup on a disposable database, HTTP 200 from the setup status endpoint, and all 12 regression tests on Node 24. Recorded the targeted reinstall command in the release notes.

## 2026-11-29 â€” Upgrade the existing Prisma-managed dev database

- Tested the pending administrator identity migration on a SQLite backup of the existing dev database. The Prisma CLI applied the migration and retained the administrator ID and password hash and the existing application, configuration, log, and notification row counts.
- Made a separate pre-upgrade backup and applied the migration to the working database. Verified SQLite integrity, the applied migration record, and an HTTP 200 setup status response from `npm run dev` against the upgraded database. No application source changes were needed.

## 2026-11-29 â€” Use one database target throughout dev startup

- Loaded the app and parent `.env` before launching either subprocess, preserving shell precedence. Passed the same `DATABASE_URL` to SQLite initialization and the watched server. Added explicit subprocess launch errors and preserved nonzero startup exit statuses.
- Added launcher regression coverage for default, parent, app, and shell database selection and initializer failure. The test and scoped lint passed. `npm run db:init` passed on a disposable database. An isolated `npm run dev` returned HTTP 200 using the database selected by `.env` and did not create a default database.

## 2026-11-29 â€” Server branding and logo management

- Implemented ONB-08 in setup and Settings. Logo changes preview locally and save with the profile. Login and the sidebar use the default icon for absent or unreadable logos.
- Aligned upload and public serving with `UPLOADS_DIR`. The server validates PNG, JPEG, and WebP input up to 2 MiB, re-encodes it as WebP, and cleans up superseded managed files after saving. Legacy raster paths remain readable.
- Verified the logo lifecycle in an isolated Chromium session using the custom production server, a disposable SQLite database, and a custom upload directory. Exercised first-run upload, Settings replacement and removal, and branding refresh on the sidebar and sign-in screen. Added HTTP regression coverage for invalid files, authorization, a failed profile save, and concurrent uploads.
- All 14 regression tests and the production build passed. Repository lint still reports 13 existing errors outside the changed files.

## 2026-11-30 â€” Enforce setup completion on management APIs

- Implemented ONB-09 through the global JWT guard. Management handlers check for both a valid local-admin session and the verified setup marker. Public bootstrap and branding routes and authenticated setup handlers keep the wizard resumable. Removed the unused Next health handler.
- All 15 regression tests and the production build passed. The single-port smoke test used disposable SQLite and confirmed HTTP 401 for missing sessions, HTTP 403 for management before verification, HTTP 200 after verification, and HTTP 404 for the retired health route. Repository lint still reports 13 existing errors.

## 2026-11-30 â€” Preview and clean up Cloudflare user deletion

- Implemented USR-03. The Users dialog shows direct policy references, matching email lists, and Access or Gateway policies linked through those lists. The deletion API requires a current preview and protects locally identified and remotely verified Cloudflare administrators.
- The server cleans supported Access policy references and email lists before deleting Cloudflare membership and the SQLite directory record. It preserves the local record on remote failure and surfaces the remaining work on a fresh preview. Direct Gateway expressions and Access changes that would invalidate or broaden a policy require manual resolution.
- The production build and 20 regression tests passed with no live Cloudflare writes. A Chromium smoke test with mocked responses verified the preview, linked policies, cancel, stale-preview refresh, confirmation, and protected admin UI. Repository lint still reports 13 existing errors.

## 2026-11-30 â€” Review user deletion options after discovery

- Updated the Users dialog to show policies and lists before explaining deletion. Both actions stay disabled during discovery. Added **Delete User Only** to remove the Cloudflare membership when present and the local directory record while preserving existing references. Cloudflare administrator protection and preview validation apply to both actions.
- All 21 regression tests and the production build passed. A Chromium smoke test verified loading locks, results before action descriptions, and the user-only choice when cleanup was blocked. Validation used mocked responses. Repository lint still reports 13 existing errors.

## 2026-11-30 â€” Create independent local applications

- Implemented APP-02. The Add Application wizard offers Local mode with an optional link to an existing Cloudflare Access app. Local metadata is saved in SQLite, and the details page reads linked policy details by the provider ID.
- Added the unique nullable `Application.accessAppId` with a migration and initializer support. Legacy IDs and application routes are retained. Imports reconcile paginated Access records by provider ID and preserve local records even when a link is missing remotely.
- The production build, 23 regression tests, repeated standalone initialization, and Prisma migration deployment to disposable SQLite passed. A Chromium smoke test verified unlinked creation, optional Access selection, and linked policy display with mocked responses. Repository lint still reports 13 existing errors.

## 2026-11-30 â€” Apply the application identity upgrade to the dev database

- Backed up the configured SQLite database and applied the pending APP-02 migration through Prisma. Checked database integrity, confirmed the existing application records and IDs were preserved, and verified Prisma can read the new `accessAppId` column.
- The import regression passed with mocked Cloudflare responses against disposable SQLite. The live Import action was left for the operator to retry.

## 2026-11-30 â€” Create Cloudflare Access from Local applications

- Added private Access app provisioning for Local records with optional reusable policy assignment. Existing Access links remain a separate choice, and a new remote app is removed if local persistence fails.
- App and policy pickers now query Cloudflare directly with pagination. Already-linked Access apps remain visible with their link status. A read-only check of the configured account retrieved six apps and four reusable policies.
- The production build, 23 regression tests, and a Chromium smoke test passed. Browser and backend creation tests used mocked provider responses. Repository lint still reports 13 existing errors.

## 2026-11-30 â€” Clarify the existing application edit backlog

- Expanded APP-10 to cover a prefilled edit form from the application details page, editable settings, and synchronization with Cloudflare while preserving application identity.

## 2026-11-30 â€” Edit existing applications

- Implemented APP-10. The application details page now has a prefilled editor for metadata, origin, exposure, public hostnames, tunnel, and Cloudflare Access. Save keeps the CloudGate application ID and uses the existing Access ID for supported updates.
- The edit service checks local version and Cloudflare ownership before changing public DNS and ingress. It confirms removals and changes to publication or protection, saves SQLite after provider writes, and attempts to undo provider writes when an edit fails. Private WARP edits use existing routes.
- All 31 regression tests, the production build, scoped lint, and a Chromium smoke test passed. The smoke test verified prefilled fields, confirmation before hostname changes, retry after a failed save, and refreshed details after saving. Cloudflare mutations were tested with mocks. Repository-wide lint reports the same 13 existing errors.

## 2026-11-30 â€” Import public tunnel apps by origin

- Implemented APP-14. Import All uses paginated account-scoped zones, DNS CNAMEs, and managed tunnel ingress to discover public hostnames with or without Access. Routes that share the configured origin are grouped unless they belong to distinct Access apps. The name comes from the matching Access app or the configured origin.
- Application reconciliation runs in one SQLite transaction after provider reads. It uses verified hostnames and Access IDs to reuse local records and preserves Local applications. Application cards show one hostname and the number of additional hostnames. The details view lists each hostname.
- All 32 regression tests, the production build, scoped lint, and a Chromium smoke test passed. Import verification used mocked Cloudflare responses and disposable SQLite. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Align Edit Application controls with Add Application

- Switched Edit Application to the shared dropdowns. The menus open above the dialog, and changing exposure clears Access choices that no longer apply.
- Add and Edit share the protocol, IP address, and port controls. Edit shows a single URL field for URI origins and preloads the parts of a saved IP origin. Metadata-only edits preserve the stored origin exactly.
- Production build and scoped lint passed. A Chromium smoke test with mocked APIs verified keyboard and pointer selection, the URI and IP layouts, IPv6 serialization, metadata-only edits, and the shared Add controls. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Check the backlog before implementing requests

- Updated the contributor instructions and feature backlog to require checking existing items by ID or scope, updating the matching item or creating a new unchecked entry before implementation, and recording verification afterward.
- Cross-checked the documentation for consistent workflow and handling of explicit approval and backlog-only requests.

## 2026-11-30 â€” Plan public hostname management in tunnel details

- Updated TUN-04 with editable and removable public hostnames. Reviewed Cloudflare's tunnel configuration and DNS APIs and the disabled controls in the tunnel details page. Implementation is pending approval.
- Added an impact preview for applications using the hostname, per-app choices for single-hostname applications, and hostname reconciliation for multi-hostname applications.

## 2026-11-30 â€” Implement tunnel public hostname management

- Implemented TUN-04 for exact hostnames on remotely managed tunnels. Published Apps now offers Edit and Delete with a fresh impact preview, optional removal of eligible CloudGate application records, and automatic reconciliation of retained apps.
- Hostname edits preserve ingress order and settings. Renames replace DNS and verify Access at account and zone level. Origin-only edits retain DNS. Deletes preserve DNS and app links when a sibling path rule still uses the hostname. The service attempts to restore Cloudflare changes when reconciliation fails.
- The production build, 38 regression tests, scoped lint, and a Chromium smoke test passed. Cloudflare mutation tests used mocked responses. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Preserve application names and logos during import

- Updated APP-14 after Import All was found to overwrite saved application names and logos. Added separate ownership flags for each field. Verified routing and provider-managed display values still refresh, and a deliberately cleared logo stays cleared.
- Validated initialization and Prisma migrations against disposable SQLite. Backed up and migrated the configured development database. Verified its integrity and confirmed that existing application IDs, names, and logos matched the pre-migration backup.
- The production build and all 39 regression tests passed, including repeated imports with mocked Cloudflare responses. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Edit from the application list

- Added APP-10's Edit action to each application card. It opens the shared prefilled editor and refreshes the list after saving. Card navigation, outbound links, and action buttons use separate controls.
- Production build and scoped lint passed. A Chromium smoke test with mocked API responses verified keyboard and pointer editing, prefilled fields, save and refresh, cancellation, the delete dialog, and navigation to details. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Correct tunnel hostname deletion and import reconciliation

- Updated TUN-04 so deleting a hostname removes all exact-host ingress rules, including sibling paths, and shows the rule count in the impact dialog. Confirmed single-host app deletion and multi-host unlinking through the guarded API.
- Added an unpublished-hostname record so retained Cloudflare Access settings cannot recreate a deleted application or attach the hostname during import. Import clears the record when a newer snapshot verifies that the hostname is published again.
- The production build, 40 regression tests, scoped lint, a Chromium smoke test, and both disposable SQLite initialization paths passed. Cloudflare calls were mocked. Backed up and migrated the configured development database, then verified SQLite integrity and existing application records. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Reuse matching public hostnames in Add and Edit Application

- Implemented the hostname reuse portion of APP-07. Add and Edit use the same public route planner. It reuses an exact, verified ingress rule and matching DNS when the selected tunnel and origin match. Protected references use existing Access protection.
- Persisted explicitly reused hostnames so detaching one application preserves the underlying route. Import preserves separately saved references, and tunnel hostname changes reconcile their saved aliases.
- The production build, all 46 regression tests, and both disposable SQLite initialization paths passed. Cloudflare calls were mocked. Backed up and migrated the configured development database and verified its integrity and existing application records. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Stop development watcher messages reaching Next.js workers

- Reproduced the terminal exception by running Next.js's installed worker with Node's watch dependency-reporting flag enabled. The same worker completed without the exception when the flag was removed.
- Added an OPS-02 development preload that clears the flag in the server process and its workers. Node continues to watch the explicit server directory.
- All 47 regression tests and scoped lint passed. An isolated launcher smoke check verified that editing a watched file restarted the process and that the Next.js worker completed on both runs.

## 2026-11-30 â€” Share hostname fields across application forms

- Updated APP-10 so Add and Edit Application use the same subdomain and Cloudflare zone controls, with add and remove actions. Edit prefills existing hostnames with the most specific available zone and preserves the saved hostname until its fields are changed.
- Production build and scoped lint passed. A Chromium smoke test with mocked API responses verified zone selection and submission in both forms, nested-zone prefilling, and the existing removal confirmation. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Investigate a rejected Protected application create

- Read the configured SQLite database and identified the matching row as a Public import projection, grouped by origin. The shared-host Access check runs before application persistence.
- Updated APP-07 error messages to distinguish missing Access coverage, overlapping Access apps, missing policies, and policy mismatches. Added an API regression test with mocked Cloudflare responses that verifies zero inserts and zero routing writes on rejection.
- The production build and 22 targeted tests passed. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Surface Access application creation failures

- Updated APP-04 so Access app creation shows Cloudflare's response status and sanitized error code and reason. Transport failures show a connection error. Application creation preserves the provider diagnostic.
- The production build and all 49 regression tests passed. Mocked Cloudflare errors verified credential redaction and zero publication writes when Access creation fails. Repository-wide lint still reports 13 existing errors.

## 2026-11-30 â€” Prevent duplicate application assignments

- Updated APP-07 to enforce public hostname and origin host/port uniqueness for new assignments across Add and Edit. Validate before contacting Cloudflare and recheck in the SQLite transaction. Keep legacy assignments editable and retain verified Cloudflare routes with no existing CloudGate assignment.
- The production build and all 53 regression tests passed. Lint reported no errors in the changed files. Repository-wide lint still reports 13 existing errors. Provider coverage used mocks.

## 2026-11-30 â€” Synchronize Access on tunnel hostname deletion

- Updated TUN-04 to preview and apply Cloudflare Access deletions and destination updates across account and zone endpoints. Match exact hostnames, including path destinations. Keep wildcard scopes, unrelated destinations, and policies. Clear links to deleted Access apps during local reconciliation.
- Added regression coverage for account and zone routing, stale previews, DNS ownership, Access failures, and rollback before republishing. The production build, lint for the changed files, and 58 regression tests passed with mocked Cloudflare. Repository-wide lint reports 13 existing errors.

## 2026-11-30 â€” Complete Protected application publication

- Completed APP-04 after approval. Require a reusable policy in the Protected wizard and show the policy and every hostname at review. Verify Cloudflare Access before publishing ingress and DNS across zones. Keep protection in place when rollback cannot remove published routing.
- The production build, 66 regression tests, and a Chromium wizard test passed. Cloudflare and browser API responses were mocked. Lint reported no errors in the changed files and 13 existing errors across the repository.
- Recorded the required plan and approval step for backlog implementation in the contributor instructions and memory bank.

## 2026-12-01 â€” Publish private WARP applications

- Completed APP-05 after approval. Add and Edit create or reuse single-address IP and private hostname routes, detect conflicting tunnels, and optionally verify and apply a reusable Access policy. Deployment review displays the origin, tunnel, policy option, and Cloudflare One Client routing requirements.
- Preserve previous private routes and Access coverage on edits. Roll back newly created resources on failed saves and retain Access when a route may still be reachable. Import retains the configured WARP origin and tunnel.
- The production build, 78 regression tests, and Chromium tests of both deployment modes passed with mocked Cloudflare and browser APIs. Changed files passed lint. Repository-wide lint reports 13 existing errors.
- Updated the backlog approval workflow to include existing and pending functionality for partial features.

## 2026-12-01 â€” Configure Cloudflare Access Login Methods

- Added and completed APP-15 after approval. Add and Edit load Cloudflare identity providers, support all or selected methods, and offer Instant Auth for a single selection. Existing links display current settings and require an explicit edit to change them.
- The production build, 83 regression tests, and Chromium checks passed with mocked Cloudflare and browser APIs. Lint found no errors in the changed files. Repository-wide lint reports 13 existing errors.

## 2026-12-03 â€” Edit and order Cloudflare Access policies

- Completed POL-03 after approval. Reusable policy edits preserve provider settings and show linked applications. Add and Edit stage ordered reusable or app-only policies and require confirmation before replacing one type with the other.
- The production build, 88 regression tests, and Chromium checks passed with mocked Cloudflare and browser APIs. Repository-wide lint reports 13 existing errors.

## 2026-12-03 â€” Preview and resume application cleanup

- Began APP-11 after approval. POL-03 was already committed as `04222af`. Recorded the requirement to commit completed feature work before starting a different feature.
- Added live deletion previews, verified Cloudflare resource ownership, and resumable SQLite cleanup progress. Preserve shared resources and Access protection for reachable destinations. Dedicated tunnel deletion requires an explicit choice and live connector, route, ingress, and DNS checks.
- The production build, 96 regression tests, Chromium checks with mocked APIs, Prisma schema validation, and `npm run db:init` on a fresh SQLite database passed. Scoped lint reported no errors. Repository-wide lint reports 13 existing errors. The separate Windows Prisma `migrate deploy` command returned a generic schema-engine error on disposable databases.

## 2026-12-03 â€” Upgrade existing SQLite databases at startup

- Fixed the APP-11 startup failure under OPS-02. Startup applies committed migrations to Prisma-managed databases in place and commits schema changes and migration history together. A read-only check confirmed the configured database had only the two-column APP-11 migration pending.
- The production build, 99 regression tests, and two successive initializations of a fresh disposable database passed. The upgrade tests verified record preservation, concurrent startup, and rollback after a failed migration. Scoped lint passed. Repository-wide lint reports 10 remaining errors outside the changed scripts.

## 2026-12-03 â€” Recover interrupted application changes

- Committed APP-11 and its in-place SQLite upgrade before completing APP-12. APP-12 adds an encrypted SQLite rollback record for application changes, guarded retries on the Applications page, and live checks before undoing DNS, ingress, Access, and WARP writes.
- The production build, 103 regression tests, a repeated disposable SQLite initialization, and a Chromium check with mocked responses passed. The tests cover write timeouts, interrupted recovery, SQLite save failure, and preserving Access when routing changes. Scoped lint passed. Repository-wide lint reports 10 errors outside the changed files. Cloudflare mutations were tested with mocks.

## 2026-12-03 â€” Email verified application access grants

- Completed APP-13. Application saves and reusable policy edits compare Cloudflare Access rules and queue verified new individual grants. The SQLite worker checks current access before dispatch, and Settings supports an SMTP test to the signed-in administrator, paginated history, and retries for failed or unconfirmed delivery.
- The production build, 107 regression tests, repeated disposable SQLite initialization, and a Chromium Settings check passed. SMTP was tested with a local server and Cloudflare operations used mocks. Changed files passed lint. Repository-wide lint reports 10 existing errors outside the changed files.

## 2026-12-03 â€” Test draft SMTP settings and use instance branding

- Updated APP-13 so Settings sends the current form values to the test endpoint without persisting them. A blank password can reuse the saved credential only with the same connection settings. Outgoing test and grant emails use the saved Instance Name as the From display name.
- The production build, 107 regression tests, and a Chromium form check passed. A local SMTP server verified both the envelope sender and the From header. Changed files passed lint. Repository-wide lint reports 10 existing errors outside the changed files.

## 2026-12-03 â€” Show action results as toasts throughout CloudGate

- Committed APP-13 as `e3aaf68` before starting UX-04. Added a fixed, dismissible toast viewport at the root layout and routed action results from Settings and management screens through it.
- The production build and 107 regression tests passed. Chromium verified scrolled Settings messages, import success and failure, keyboard and mouse dismissal over dialogs, navigation persistence, and narrow-screen placement with mocked APIs. Repository-wide lint reports 10 existing errors.

## 2026-12-04 â€” Show tunnel health and count saved application links

- Committed UX-04 as `3bce237` before starting TUN-06. Application Details shows live Cloudflare health for each linked tunnel, including failures and removed tunnels, separately from origin health. The tunnel list and overview count saved SQLite application associations, including imported arrays and legacy IDs. The list no longer fetches ingress for app counts.
- The production build and 110 regression tests passed. Chromium verified independent tunnel states, zero and unavailable counts, direct tunnel links, and Local apps with mocked APIs. Repository-wide lint reports 10 existing errors.

## 2026-12-04 â€” Verify ownership before changing application DNS

- Committed TUN-06 as `22693de` before implementing DNS-02. Added live ownership and zone details to Application Details. The authenticated DNS API checks the application revision and selected Cloudflare record and delegates mutations to the application save workflow.
- A tunnel move patches the existing owned CNAME. A hostname replacement verifies the new record before deleting the old one. Existing application rollback restores DNS, Access, and ingress when Cloudflare fails to confirm the change.
- The production build, lint for changed code, and 115 regression tests passed. Chromium verified the ownership badges, zone and record details, shared associations, Edit Application, and failed lookups with mocked APIs. Repository-wide lint reports 10 existing errors. No live Cloudflare records were changed during verification.

## 2026-12-04 â€” Expand Access policy selector coverage

- Committed DNS-02 as `f35e276` before implementing POL-04. Reusable policies and app-only policies share the documented Cloudflare selector definitions. The editor and details show configured providers, posture checks, groups, lists, and service tokens by name when available.
- Both policy save flows validate changed conditions and preserve Cloudflare-only fields. Partial metadata failures leave other selectors usable and keep saved references visible. The service token picker exposes IDs and names.
- The production build and 117 regression tests passed. Chromium verified reusable creation and editing, policy details, incomplete rule validation, partial metadata failures, and app-only policy staging with mocked Cloudflare responses. Repository-wide lint reports 10 existing errors.

## 2026-12-04 â€” Restore the local application recovery lookup

- Reproduced the Applications warning against the local SQLite database. Prisma returned `P2021` because the `ApplicationRollback` table was missing.
- Backed up the database, verified both pending additive migrations on a copy, and applied them to the configured database. The SQLite integrity check passed, existing applications, configuration, administrator, and user data matched their pre-upgrade values, and the recovery lookup returned no pending rollback.

## 2026-12-05 â€” Block deletion of referenced policies and lists

- Committed POL-04 as `3e4694b` before starting POL-05. The policy and list pages share a deletion dialog that checks live Cloudflare dependencies. Confirming deletion requires a clear preview and triggers a fresh scan on the server.
- The scan covers account and zone Access attachments, nested groups, approval lists, Gateway expressions, and serial-number and device-ID posture checks. Remaining references, incomplete Cloudflare reads, and stale confirmations block deletion.
- The production build, lint for changed code, and 125 regression tests passed. Chromium verified all four deletion entry points, loading and failure states, the dependency recheck, a new reference added after preview, and confirmed deletion using mocked Cloudflare responses. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Preserve Gateway rule conditions through creation and readback

- Committed POL-05 as `a6afb87` before starting GW-02. The create API forwards traffic and identity expressions and returns Cloudflareâ€™s saved rule. Cloudflare validation messages appear in the wizard toast.
- The Gateway wizard shares the visual editor between traffic and identity. It serializes typed values, reusable lists, and logical groups, validates every configured row, and preserves separate advanced Wirefilter drafts. After successful creation, the wizard opens the rule detail page. The detail page shows the stored Wirefilter when a visual breakdown would be inaccurate.
- The production build, lint for changed code, 127 backend and launcher regressions, and four Wirefilter tests passed. Chromium verified DNS, Network, and HTTP creation, incomplete rows, provider rejection, list filtering, advanced drafts, and saved readback with mocked Cloudflare responses. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Resolve compound Wirefilter in saved Gateway rules

- Updated the GW-02 detail view after reviewing Cloudflareâ€™s Gateway examples and the Wirefilter grammar. The view groups AND, XOR, and OR by precedence and shows scalar and mapped conditions, memberships and exclusions, `any` and `all`, and explicit negation. The reported Network rule displays both IP addresses with their respective excluded ports.
- Retained the saved traffic and identity expressions verbatim and kept unfamiliar clauses readable alongside the visual groups. Explicit negation around equality remains visible because Wirefilter can give inequality different behavior when a field is missing.
- The production build, lint for changed code, nine Wirefilter tests, and 127 backend and launcher regressions passed. Chromium verified the reported rule, nested logic, and raw fallback with mocked Cloudflare responses. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Show virtual network names in Gateway rules

- Added an authenticated virtual network lookup to the GW-02 detail view. It reads the configured Cloudflare account and resolves `net.vnet_id` and `http.conn.vnet_id` conditions to current names. The saved UUID remains in the original expression and appears in the visual breakdown if the network is missing or the lookup fails.
- The production build, lint for changed files, nine Wirefilter tests, and 129 backend and launcher tests passed. Chromium verified both selectors, grouped conditions, mixed known and missing IDs, and lookup failures using mocked Cloudflare data. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Manage existing Gateway rules

- Committed GW-02 as `44fb9db` before GW-04. The Gateway list and details now offer Edit, Clone, and Enable or Disable. Edit and Clone reuse the Gateway builder, with a visual round-trip check for saved expressions and an advanced editor for other expressions. Saving requires review. The server checks the live rule revision and preserves Cloudflare settings outside the submitted changes. Clones start disabled at Cloudflare-assigned precedence.
- Added a move preview and confirmation for rules within the same Gateway layer. The server checks the account-wide precedence inventory, adjusts adjacent values when needed, verifies the provider result, and rejects a changed preview. The list refreshes after an interrupted or conflicting move.
- The production build, lint for changed code, 10 Wirefilter tests, and 131 backend and launcher tests passed. Chromium verified editing, review, enable and disable, cloning, moving, and stale-order refresh with mocked Cloudflare responses. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Add Cloudflare dashboard shortcuts

- Committed GW-04 as `cb2ae96` before UX-05. Added Manage in Cloudflare on Firewall rule details, Tunnel details, each device card, and Reusable List details. The authenticated account lookup returns only the ID needed to construct account-scoped dashboard URLs. Tunnel links use the Cloudflare tunnel ID. List links follow Cloudflareâ€™s published Terraform example.
- Firewall and Devices open their management sections. A signed-in dashboard was unavailable to verify individual rule and device URLs, so direct links to those records remain tracked in the backlog.
- The production build, lint for changed files, two URL tests, and 19 admin API tests passed. Chromium verified link targets, new-tab attributes, and behavior without a configured account using mocked APIs. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Include the Gateway rule ID in its Cloudflare shortcut

- The Firewall detail page now builds its Cloudflare link from the loaded rule ID using `/traffic-policies/policies/{id}/edit`. Chromium verified that two separate rule pages generate different ID-specific links. The production build and URL tests passed. Repository-wide lint reports six existing errors. Signed-in Cloudflare navigation remains unverified.

## 2026-12-05 â€” Record the shared Cloudflare routes for Policy and R2

- Recorded the working-tree changes that adopt `ManageInCloudflare` on Access Policy and R2 bucket details and select all six Cloudflare dashboard paths with a switch in `cloudflare-dashboard.ts`.
- Ran the two dashboard URL tests. Both still assert earlier route formats and fail against the current implementation. The backlog tracks updating these expectations and verifying the destinations in a signed-in Cloudflare session.
- Updated the two dashboard URL tests to cover the six current routes. Signed-in dashboard verification remains pending.

## 2026-12-05 â€” Validate and review reusable-list changes

- Committed UX-05 as `73a8e6e` before LST-02. Added shared entry validation and duplicate detection on list creation and append. CloudGate reads all pages of a list before checking an edit and keeps metadata updates limited to name and description.
- Reused the POL-05 scan for list change previews, including Access policies and apps, nested groups, Gateway rules, posture checks, and organization Access MFA for AAGUID lists. The server rechecks list and dependency snapshots before writing, requires acknowledgment for referenced lists, and reads back the applied changes. The dialog warns when a removal will leave the list empty.
- The production build, lint for changed code, 136 backend and launcher tests, and 12 frontend utility tests passed. Chromium verified valid and invalid creation inputs, duplicate rejection, linked and unlinked entry changes, the empty-list warning, and a stale confirmation using mocked APIs. Repository-wide lint reports six existing errors.

## 2026-12-05 â€” Search devices and inspect Cloudflare device details

- Committed LST-02 as `ba2ed21` before DEV-02. The inventory uses Cloudflare search and cursor pagination and preserves unknown last-seen timestamps. The detail page shows hardware, identity, tags, the last observed device profile, and actual active or revoked registrations with their profiles and tunnel addresses.
- Added Cloudflare DEX reads for the latest WARP telemetry, hourly connection history, and device-scoped HTTP and traceroute summaries. The page distinguishes a successful empty telemetry response from explicit provider denial. Inventory, WARP telemetry, registrations, and diagnostics use read-only authenticated APIs.
- The production build, lint for changed files, 141 backend and launcher tests, and 12 frontend utility tests passed. Chromium verified desktop and mobile layouts, keyboard tabs, inventory pagination, empty and denied WARP responses, registration details, diagnostics retry, and missing device handling with mocked APIs. Live account coverage remains unverified. Repository-wide lint reports six existing errors. The separate legacy Nest controller spec requires `@nestjs/testing`, which is absent from the current dependencies.

## 2026-12-05 â€” Fix repeated devices in inventory

- Restored Cloudflare's filter for devices with active registrations and sorted inventory by enrollment time so a new last-seen timestamp cannot move a device across page boundaries. Deduplicated the response by Cloudflare device ID and exposed that ID on each card. A regression test covers repeated IDs, inactive and deleted entries, and distinct active devices with identical names.
- The production build, lint for changed code, five device tests, and desktop and mobile Chromium checks with mocked data passed. Repository-wide lint still reports six existing errors.

## 2026-12-05 â€” Manage Cloudflare device profiles

- Committed DEV-02 as `2afa97f` before DEV-03. Added searchable WARP and Browser Extension profile views, links from device details, and dedicated create and edit pages. Creation starts disabled. Save review shows the changes, match expression, and profile precedence. The Default WARP settings use Cloudflare's separate endpoint.
- Split Tunnels and Local Domain Fallback use independent saves with a live revision check. Custom profile deletion previews active registrations and deployment or DEX references, protects Default profiles, and rechecks the preview before deletion. CloudGate verifies applied changes with Cloudflare readback.
- The production build, lint for changed files, 147 backend and launcher tests, and 12 frontend utility tests passed. Chromium verified desktop profile navigation, search, edit and precedence review, routing changes, dependency blocking, confirmed deletion, Default protection, and mobile Browser Extension creation using mocked APIs. The configured Cloudflare account remains unverified. Repository-wide lint still reports six existing errors, and the legacy Nest controller spec requires the missing `@nestjs/testing` dependency.

## 2026-12-05 â€” Fix the Browser Extension profile inventory warning

- Removed the comparison between the filtered profile list and Cloudflare's unfiltered total. Accepted an empty or omitted result in successful single-page responses and kept explicit provider failures and invalid profile records visible.
- The production build, lint for changed files, and 148 backend and launcher tests passed, including a regression test for empty and populated results with an unfiltered count. Repository-wide lint still reports six existing errors.

## 2026-12-05 â€” Align the Device Profile detail layout

- Made Targeting and Client Settings full width, with responsive setting columns. Split Tunnels and Local Domain Fallback now share equal desktop columns and aligned edit actions. Long lists scroll within their cards.
- The production build and lint for changed files passed. Chromium checked a dense profile at desktop and mobile widths, including matching card edges, edit-button alignment, scrolling, and existing profile actions with mocked data. Repository-wide lint still reports six existing errors.

## 2026-12-05 â€” Decode targeting in Device Profiles

- Reused Gateway's Wirefilter condition renderer for device profile details and save review. Email sets render as individual values, logical operators stay grouped, and the saved expression is available from the details panel.
- The production build, changed-file lint, and 13 frontend utility tests passed. Chromium confirmed the email values, the decoded save review, the exact submitted expression, and Gateway virtual network name resolution using mocked data. Repository-wide lint still reports six existing errors.

## 2026-12-05 â€” Edit device profile targeting visually

- Added the visual builder to the profile form. Supported saved expressions open as editable selectors, operators, and values. The builder preserves the original Wirefilter until targeting changes and leaves expressions requiring advanced syntax in Advanced Wirefilter.
- The production build, lint for changed files, and 15 frontend utility tests passed. Chromium verified editing and removing email values, adding an AND condition, validation of incomplete values, the exact save payload, and the advanced fallback with mocked Cloudflare responses. Repository-wide lint still reports six existing errors.

## 2026-12-06 â€” Complete device management (DEV-03)

- Added tag editing and account-wide tag filtering for the device fleet. Changes merge with live tags and verify the saved provider record.
- Added per-device profile requests for enabled custom profiles. The review shows the targeting change and precedence. CloudGate verifies the expression before updating its reserved tag and displays the requested profile separately from the last observed profile.
- Added reviewed WARP registration revocation and a device posture editor. Revocation verifies device ownership and the provider's recorded status. Posture editing previews direct and inherited Access dependencies and Gateway rule references and rechecks the reviewed Cloudflare state before saving.
- The production build, lint for the device changes, 154 backend and launcher tests, and 15 frontend utility tests passed. Chromium exercised inventory filtering, tag editing, profile assignment, scoped revocation, posture impact review and saving on desktop, and the tag dialog and posture editor on mobile with mocked APIs. Live Cloudflare writes remain unverified. Repository-wide lint still reports six existing errors, and the legacy Nest controller spec requires the missing `@nestjs/testing` dependency.

## 2026-12-06 â€” Fix posture save verification (DEV-03)

- Verify the edited settings against Cloudflare's current response. Normalize equivalent durations and platform order, retry reads after a mismatch, and identify settings that still differ. The update continues to send the existing unchanged input alongside reviewed edits.
- Show a single toast for save failures. Offer to reload the current check when a write may have succeeded or the revision changed.
- The production build, lint for changed files, and 156 backend and launcher tests passed. Chromium verified the saved state and the single-toast and reload behavior using mocked responses. Live Cloudflare writes remain unverified. Repository-wide lint reports six existing errors.

## 2026-12-06 â€” Add device-wide revocation and deletion (DEV-03)

- Added Device Details actions to revoke all WARP registrations on the selected device or delete the physical device and its registrations. The review lists affected users and registrations and requires a new confirmation when the scope changes. Revocation reloads the registrations tab. Verified deletion returns to the device inventory.
- Verified the production build, lint for the device changes, 160 backend and launcher tests, and desktop and mobile Chromium workflows with mocked Cloudflare responses. The tests cover pagination, stale or incomplete reviews, scoped provider writes, and unverified outcomes. Repository-wide lint still reports six existing errors. Live Cloudflare writes remain unverified.

## 2026-12-06 â€” Make scheduled traffic imports bounded and repeatable (LOG-02)

- Committed DEV-03 as `affc63a` before starting LOG-02.
- Scheduled Gateway log imports use one rolling 24-hour interval and process DNS, Network, and HTTP pages with bounded pagination and request timeouts. SQLite keeps existing events, reports duplicate IDs separately, and rolls back a failing page while preserving earlier commits.
- The SQLite initializer provisions traffic and history tables using the existing migration definitions. An additive notification migration covers fresh, legacy, and Prisma-managed databases.
- Validated the production build, changed-file lint, and 167 backend and launcher tests. A disposable SQLite database initialized through `db:init` and another initialized through `prisma migrate deploy` both matched the Prisma schema. Cloudflare traffic responses were mocked. Repository-wide lint reports six existing errors.

## 2026-12-06 â€” Schedule and display Gateway log imports in IST (LOG-03)

- Committed LOG-02 as `ea941a7` before starting LOG-03. Gateway imports now evaluate the configured schedule in `Asia/Kolkata`. The scheduler reports invalid expressions without blocking startup and clears pending timers on shutdown.
- Added an additive SQLite migration for per-account and per-category checkpoints. A category advances after a fully successful fetch, including empty windows. Failed and older windows preserve the current checkpoint. The authenticated Logs status endpoint returns UTC timestamps, which the Logs page displays in IST.
- Verified the production build, changed-file lint, and 173 backend and launcher tests. A disposable database initialized with `db:init` matched the Prisma schema, and upgrade tests preserved existing records. Chromium verified IST formatting in different browser time zones and the mobile layout with mocked API data. Repository-wide lint reports six existing errors.

## 2026-12-06 â€” Retry and skip Gateway log windows (LOG-04)

- Committed LOG-03 as `a4b9bd4` before starting LOG-04. Added an additive SQLite migration to persist exact windows and attempt state by account and log category.
- Retry a failed window on a later scheduled occurrence. A second failure marks the window skipped and advances collection past it. A skipped window preserves the last-success checkpoint. Catch-up processes up to seven windows of at most 24 hours per category per run. In-app notifications identify failed and skipped windows in IST.
- Verified the production build, changed-file lint, 177 backend and launcher tests, and desktop and mobile Chromium rendering of the import-status panel. SQLite checks included restart recovery, overlapping claims, upgrade preservation, and schema alignment after both `db:init` and `prisma migrate deploy`. Cloudflare responses were mocked. Repository-wide lint still reports six existing errors.

## 2026-12-06 â€” Add Gateway log retention, browsing, and insights (LOG-05, LOG-06, LOG-07)

- Committed LOG-04 as `fca3a4c` before starting this work. Added normalized event times and account ownership indexes with a data-preserving SQLite migration. The importer skips events older than 365 days, and a separate midnight IST job prunes them in indexed batches.
- Replaced fixtures with authenticated DNS, Network, and HTTP activity from the configured account. The APIs page through SQLite events and expose an approved field projection. Older DNS rows stay outside the account view because their source account is unknown.
- Added top DNS names, blocked DNS query counts, and distinct HTTP hosts per user for allowed requests. DNS and HTTP display their own checkpoint-based 24-hour ranges in IST.
- Verified the production build, lint for changed files, 181 backend and launcher tests, and desktop and mobile Chromium with mocked traffic. Disposable databases created through `db:init` and `prisma migrate deploy` matched the Prisma schema. Upgrade tests preserved legacy records. Repository-wide lint reports six existing errors, and the legacy scaffold controller spec requires `@nestjs/testing`.

## 2026-12-06 â€” Add manual Gateway fetch and schedule settings (LOG-10, LOG-11)

- Committed the previous Gateway Logs work as `9b1abab`. Added Fetch now, import progress and outcome toasts, and automatic refresh of the Logs screen on completion. Manual imports use existing checkpoints and defer pending retries to the scheduler.
- Added Gateway Logs in Settings with a daily time, an optional cron expression, and the next occurrence in IST. Schedule updates persist in Configuration and replace the pending timer. The environment schedule remains the fallback.
- Verified the production build, lint for changed files, 183 backend and launcher tests, and desktop and mobile Chromium with mocked Cloudflare data. Repository-wide lint reports six existing errors.

## 2026-12-06 â€” Redesign Gateway log analytics and event details (LOG-12)

- Committed Fetch now and schedule settings as `fca3d08` before starting this work. Added the requested DNS, Network, and HTTP table columns and a per-tab column picker stored in browser session storage.
- Added a shared IST date selector, Gateway totals and block rate, an overview traffic trend, per-category action charts, and rankings calculated from retained SQLite events. Completed import windows distinguish verified zero counts from incomplete coverage.
- Added account-scoped policy and device names and normalized Cloudflare decision labels in the charts and tables. The authenticated event sidebar reads a single selected event, displays raw actions and the full HTTP URL and query parameters, and keeps sensitive fields in a collapsed section.
- The production build, lint for changed files, 185 backend and launcher tests, and desktop and mobile Chromium checks with mocked Cloudflare data passed. Repository-wide lint reports six existing errors.
- Give the analytics, import status, and event table siblings distinct React keys while preserving their shared date and refresh inputs.

## 2026-12-06 â€” Filter Gateway traffic and show import history (LOG-08, LOG-09)

- Committed LOG-12 with the duplicate-key fix as `b1ea886`. Added shared action and email filters, hostname and registrable-domain grouping, counts, and drill-down to matching events.
- Added a paginated account timeline with manual and scheduled runs, IST timestamps, category windows, retry and skip reasons, and interrupted status. An additive migration preserves existing records and backfills ownership only where a retained window identifies the account.
- Verified the production build, 187 backend and launcher tests, and fresh and upgraded disposable SQLite databases after both startup initialization and Prisma deployment. Desktop and mobile Chromium exercised the workflows in an isolated Next.js development build with mocked data and checked the console for duplicate React keys. Repository-wide lint reports six existing errors.

## 2026-12-06 â€” Send Gateway import notifications and weekly insights (NTF-02, NTF-03, NTF-04)

- Committed LOG-08 and LOG-09 as `21d1d22`. Added a durable, account-scoped notification queue and per-channel results in Import History. Local administrator emails use the saved SMTP sender and instance name. Pending work resumes after restart and interrupted sends stay unconfirmed.
- Added optional Telegram setup during onboarding and in Settings. Encrypt the token at rest, mask it on reads, and test the currently entered chat and token without saving. Settings uses compact mobile navigation so the Telegram controls fit narrow screens.
- Schedule a digest every Monday at 18:00 IST for the prior Mondayâ€“Sunday IST calendar week. It reports DNS queries, Network sessions, HTTP requests, blocks, top destinations, and coverage gaps from local Gateway data.
- Verified the production build, 192 backend and launcher tests, changed-file lint, and fresh and legacy SQLite initializer and Prisma migration checks. Desktop and mobile Chromium verified Telegram settings, draft testing, and delivery status with mocked responses. Onboarding was verified in Chromium. Repository-wide lint reports six existing errors.

## 2026-12-07 â€” Export Gateway activity and monitor service outages (NTF-05, NTF-06)

- Committed NTF-02 through NTF-04 as `244bfee`. Added authenticated CSV downloads for the DNS, Network, and HTTP tabs using the current filters, group, and columns. Downloads use IST and share the event table's URL projection. They allow up to 30 days and 50,000 rows.
- Added independent opt-in settings for checking published HTTP(S) origins and Cloudflare tunnels every five minutes. Persisted outage and recovery thresholds across restarts and queued in-app, email, and optional Telegram alerts in the same transaction as the state transition.
- Verified the production build, 195 backend and launcher tests, changed-file lint, and fresh and upgraded disposable SQLite initialization with no Prisma schema difference. Desktop and mobile Chromium verified the CSV download and saved settings with mocked APIs. Origin checks used a local test server. Repository-wide lint reports six existing errors.

## 2026-12-07 â€” Upload R2 files and folders and repair folder markers (R2-03)

- Committed NTF-05 and NTF-06 as `5c12cee`. Added drop targets to the bucket browser and upload dialog. The dialog stages exact relative paths, preserves empty dropped folders, refreshes the object list, and can retry failed entries.
- Replaced MIME-based folder recognition with zero-byte markers ending in a slash. Add folder and empty-folder deletion use exact marker keys. The server checks for existing names before creating an item and verifies that a marker's prefix is empty before deleting it.
- Forwarded original upload bytes and MIME type through the authenticated API, preserved exact provider key encoding, followed list cursors, and returned downloads as streamed attachments.
- Verified the production build, 196 backend and launcher tests, and changed-file lint. The authenticated R2 API tests used a local HTTP provider. Desktop and mobile Chromium verified folder navigation and deletion, file download, nested drops, empty folders, and selective retry with mocked API responses. Repository-wide lint reports six existing errors.

## 2026-12-07 â€” Safeguard R2 deletion and verify previews and public links (R2-04, R2-05)

- Committed R2-03 as `69b8394`. Added a live empty-bucket check to the delete dialog and the server mutation. Folder markers count as objects. CloudGate reports duplicate bucket names and handles Cloudflare conflicts when a reviewed bucket changes.
- Added a separate authenticated preview route with byte caps, image signature and decode checks, WebP output, and strict UTF-8 decoding. The dialog shows the reason a preview is unavailable, offers the original download, and revokes image URLs when it closes.
- Fixed managed-domain lookup and restricted public links to enabled domains with confirmed status from Cloudflare. The UI distinguishes private buckets from unavailable domain checks.
- Verified the production build and 196 backend and launcher tests. The authenticated R2 regression used a local HTTP provider. Desktop and mobile Chromium verified delete confirmation, provider-conflict retry, private and public link states, clipboard output, and image and text previews with mocked responses. Repository-wide lint reports six existing errors.

## 2026-12-07 â€” Add R2 transfer controls and native downloads (R2-07)

- Committed R2-04 and R2-05 as `6c68035`. Added byte progress, confirmation status, and cancellation to the upload queue. The bucket refreshes after the batch to show saved objects.
- Added optional server-side R2 S3 credentials, sequential 16 MiB multipart requests, a bounded transient-part retry, and signed create-only completion. The server cleans up canceled and expired sessions. The standard Cloudflare REST path serves files up to 300 MB.
- Added browser-native attachment downloads using a short-lived, single-use grant bound to the verified administrator session, account, bucket, and key. The grant's secret travels in a path-scoped HttpOnly cookie.
- Verified the production build, 196 tests, and changed-file lint. The authenticated tests covered multipart completion and cancellation, exact bytes, and grant replay rejection with local fixtures. A local HTTP check verified the S3 SDK signed the create-only header and encoded the object key. Desktop and mobile Chromium verified progress, cancellation, part retry, and a native HTTP download. Repository-wide lint reports six existing errors.

## 2026-12-07 â€” Add portable release automation and installers (OPS-05, OPS-06, OPS-07)

- Committed R2-07 as `f054e4d` before starting release automation. Added branch validation, native x64 Windows and Linux builds, and tag-based publishing that waits for both archives to pass.
- Added tracked-file checks and Gitleaks scans. Removed `backend/data.db` from the Git index and confirmed that the working file remains. OPS-10 covers historical copies.
- Added SHA-256 verification, staged PowerShell and Bash installers for private GitHub Releases, and a fresh SQLite provisioning and startup smoke test. Added version-pinned npm install-script approvals for the native dependencies.
- Passed the 196 maintained tests, workflow validation, production build, and archive integrity checks. Both scan checks detected synthetic fixtures introduced and removed in one push range. Git Bash verified checksum rejection and existing-directory protection. Repository-wide lint reports three pre-existing errors in the Tunnels page and Dashboard charts.
- The Windows installer passed the complete local smoke test on Node 22.23.5 and Node 24.22.1, including checksum rejection, fresh SQLite, existing-install protection, the setup endpoint, and the delivered home page. Verified recovery from a Windows directory sharing violation using a disposable file handle.
- Native Linux installation and hosted GitHub publication await the first corresponding workflow run.

## 2026-12-08 â€” Install Windows releases with public PowerShell downloads (OPS-07)

- Updated the Windows installer to download public GitHub Release files over HTTPS. The installer uses the selected version or resolves the latest published version from its checksum manifest. Direct PowerShell invocation defaults to a new `CloudGate` folder under the caller's working directory.
- Verified public access to the repository script and published v1.0.0 release. Installed the actual release in a disposable folder using the script piped into PowerShell. Passed the Windows smoke test for checksum rejection, existing-install protection, fresh SQLite, and packaged startup. Changed-file lint and a Gitleaks scan of the installer changes passed.

## 2026-12-08 â€” Hide Windows dashboard and startup console windows (DASH-03)

- Opened the dashboard's recurring network counter command directly as hidden `netstat.exe`. Hid the consoles for the PowerShell storage query and the packaged startup initializer while retaining their output streams.
- Verified the subprocess options with two regression tests and read live Windows network counters and disk telemetry. The production build, all 198 tests, and the Windows archive install and startup smoke test passed. Repository-wide lint reports three pre-existing errors.

## 2026-12-08 â€” Share three-second dashboard telemetry samples (DASH-03)

- Sample CPU, RAM, and network together on demand. Share in-flight collections and cache the latest sample for three seconds. Calculate network speeds from the actual elapsed time between counter reads.
- Refresh immediately when the dashboard opens or its tab becomes visible. Pause metrics while hidden and append each sample once to the chart.
- Passed the production build and all 200 tests. Headless Chromium with mocked API responses verified polling cadence, cached sample handling, hidden-tab pause, immediate resume, and slow requests without overlap. Repository-wide lint reports three pre-existing errors.

## 2026-12-08 â€” Stream Windows network counters on demand (DASH-03)

- Replaced one-shot Windows network probes with one hidden `netstat.exe -e 3` stream. Calculate rates from the latest two counter readings. Stop the stream after 15 seconds without a request or six seconds without a valid row, and close it on application shutdown. The chart uses the network counter timestamp to avoid duplicate points.
- Verified the production build and all 202 tests. An isolated Windows PM2 run of CloudGate verified one PID across requests, consecutive samples, recovery after a terminated child, idle cleanup, and cleanup on stop and restart. Headless Chromium with mocked responses verified that a new CPU and RAM sample reusing network counters adds no chart point. Repository-wide lint reports three pre-existing errors.

## 2026-12-08 â€” Distinguish pending network rates from measured zero (DASH-03)

- Return nullable rates when the network collector lacks a pair of readings. Show a dash in the dashboard and plot only measured rates. Retain the one-second interval configured for dashboard polling and counter collection.
- Passed the production build and all 203 tests. Headless Chromium with mocked responses verified the waiting and unavailable states, a measured zero, chart points, and one-second polling. Repository-wide lint reports three pre-existing errors.

## 2026-12-08 â€” Correct stale Windows network readings during downloads (DASH-03)

- Reproduced a repeating netstat command reporting unchanged counters while fresh reads gained about 200 MB in six seconds. Replaced it with one hidden PowerShell process that reads 64-bit Windows adapter counters each interval. Start a new baseline if the adapters change or counters drop.
- Verified four consecutive live dashboard rates of roughly 4 to 6 MB/s on Windows, shared process reuse, and shutdown cleanup. Passed the production build and all 204 tests. Repository-wide lint reports three pre-existing errors.

## 2026-12-08 â€” Stop recursive Node workers in release validation (OPS-05)

- Investigated the `v1.0.4` Linux release job. Build, installer smoke test, and artifact upload passed. One attempt received a runner shutdown signal during cleanup, and the next reported a checkout cleanup failure. The successful branch CI run for the same commit logged 1,649 orphaned Node processes.
- Confirmed with a mocked fork that Next passed the regression test's inline Node program to its child worker. Switched the test to a temporary script and closed the worker on both success and failure. All 204 tests and lint on the changed script passed locally. Hosted validation of the fix is pending.
- Downloaded the existing Windows and Linux CI archives for `v1.0.4` and verified both SHA-256 sidecars, manifest versions, and commit IDs against the tag.

## 2026-12-08 â€” Document the release checklist

- Added a [release checklist](../memory-bank/release-checklist.md) for working on `main`, validating the release commit, pushing a version tag, and verifying the published assets. Linked it from the build and release runbook.

## 2026-12-08 â€” Preview branded Access grant emails (APP-13)

- Created three [Access grant design previews](<Email Template/Access Granted Previews.html>) using CloudGateâ€™s orange accent, logo, and sample sign-in details. The gallery supports wide and mobile layouts, public or private access, and hidden logos.
- Verified the preview layouts and controls in Chromium, including a 320-pixel viewport. HTML delivery and email-client testing await design approval.
- Revised all three previews to use sample Server Profile branding with independent name and logo fallbacks, display an optional application logo, and show a private web application button with WARP instructions. Verified the new variants, including blocked images and narrow layouts, in Chromium.
- Redrew Signature as a single-column layout with a separate app and sign-in section and a full-width action. Verified its public and private previews in Chromium, including at 375 and 320 pixels.

## 2026-12-08 â€” Send Compact Notice Access grant emails (APP-13)

- Implemented the approved HTML and plain-text email. Resolve the Instance Name and Logo from Server Profile, show the application logo when available, and use a saved private web origin after matching it to the live Access destination. Private emails include WARP connection instructions.
- Verified inline PNG and HTML and plain-text MIME parts with a local SMTP fixture. Chromium verified the 280 px cap at 768 and 1024 px and full available width at 320, 375, and 480 px. The production build, all 207 tests, and lint on the changed TypeScript files passed. Repository-wide lint reports three pre-existing errors. Testing in actual mail clients remains pending.

## 2026-12-08 â€” Preview Compact Notice operational emails

- Created eight [notification email previews](<Email Template/Notification Email Previews.html>) for SMTP confirmation, Gateway import success and failure, weekly insights, and application-origin and tunnel outages and recoveries. The designs use Server Profile branding with a default option and show the operational data already available to each email path.
- Verified desktop and 375 px previews, all eight layouts at 320 px, default branding, and the images-blocked state in Chromium. Email delivery changes await design approval.
- Added the optional app logo beside the application name in the origin outage preview. Verified rendering at 320 px and that the name remains visible with images blocked.

## 2026-12-08 â€” Send Compact Notice operational emails (APP-13, NTF-02, NTF-04, NTF-06)

- Committed the previously approved Access Granted template as `b17a074`. Implemented the eight approved operational email variants using the same branded layout, inline image handling, and a plain-text alternative. Application-origin outages include the saved application logo where available.
- Added a nullable queue field for email template data. Delivery retains the pre-existing text for SMTP and Telegram, and older pending rows render using their saved text. Verified fresh, legacy, and Prisma-managed SQLite databases with the CloudGate initializer, including preservation of a pending message and idempotent startup. The standalone Prisma deploy command returned a schema-engine error without diagnostic detail on this Windows machine.
- Passed the production build, all 211 tests, and lint on changed source and test files. Chromium rendered all eight production templates at desktop and mobile widths. Repository-wide lint reports three pre-existing errors. Rendering in actual Outlook, Gmail, and Proton Mail inboxes remains pending.

## 2026-12-08 â€” Show and install application updates (OPS-08)

- Added authenticated release discovery in Settings and a confirmed native PM2 update flow. The worker uses public release assets, stages verified files and dependencies, migrates a SQLite copy, and restores the previous database and release if startup verification fails.
- Adopted Prisma migration history after legacy SQLite schema repair so subsequent committed migrations run on portable installations. Verified a new column and table were added once with existing records preserved.
- Verified authorized release discovery and unsupported-install rejection. In Chromium, exercised the mobile confirmation, cancellation, temporary outage, and update completion. An isolated packaged Windows installation verified a complete upgrade with npm dependencies, Prisma generation, and the production Next.js and NestJS startup check. A separate PM2 fixture verified checksum rejection before downtime and failed-start rollback while an unrelated PM2 process kept its PID.
- Passed the production build, disposable SQLite initialization, all 215 tests, and lint on changed files. Repository-wide lint still reports three existing errors in Tunnels and the dashboard chart. Native Linux PM2 acceptance and an update between published releases remain open.

## 2026-12-08 â€” Redesign Settings with tabs (UX-06)

- Committed the previous release update feature as `03b6e99`. Replaced the Settings scroll navigation with General, Cloudflare, Notifications, and Updates tabs. Added direct tab links, first-visit loading, in-memory drafts, and an on-demand Access grant email history.
- Verified the card layout and keyboard navigation in Chromium on desktop and at 320 px and 375 px. Exercised tab URLs and browser history, draft preservation including a logo upload, and the save, test, import, and update flows with API fixtures.
- Added automated URL tests for supported tabs, invalid links, and query and fragment preservation. The production build, maintained tests, and lint on changed files passed. Repository-wide lint reports three existing errors in Tunnels and the dashboard chart.

## 2026-12-08 â€” Configure dashboard weather by city (DASH-04)

- Committed the Settings redesign as `6e838dd`. Added a searchable city picker under Settings â†’ General, verified the selected ID against Open-Meteo, and persisted one instance-wide Configuration row. Weather forecasts use the saved coordinates. A throttled refresh can show the timestamped last reading for the selected city.
- Verified live Open-Meteo search, lookup, and forecast responses. Exercised keyboard and 320 px mobile selection, same-name cities, out-of-order search results, authenticated settings, app restart, location changes, and simulated throttling in Chromium and automated tests. Enabled the existing compact Dashboard navigation so the weather card fits on narrow screens.
- Passed the production build, all 220 tests, and lint on changed files. Repository-wide lint reports the three existing Tunnels and dashboard chart errors.

## 2026-12-09 â€” Show Gateway log totals and records earlier (LOG-13)

- Added a SQL endpoint for total and blocked counts per traffic category. The Overview loads these counts before chart buckets and rankings. DNS, Network, and HTTP tabs load their paginated event results before analytics. All requests use the same filters and date window.
- A read-only 30-day comparison on approximately 114,000 local events returned KPI counts in 0.5â€“0.7 seconds and the previous combined result in 3.3 seconds. The separated chart and ranking results matched the combined response.
- The production build, all 220 tests, and lint on changed files passed. Chromium verified request order, cursor pagination, filters, independent chart failure, and mobile layout. Repository-wide lint still reports three existing errors in Tunnels and dashboard charts.

## 2026-12-09 â€” Adapt the console to phone, tablet, and desktop (UX-07)

- Committed the previous Gateway log optimization as `a639ddb`. Replaced per-page navigation variants with a shared phone drawer, tablet icon rail, and desktop sidebar.
- Contained table scrolling, made row actions visible to touch users, and adapted forms, cards, and dialog actions to narrower widths. Login and setup use document scrolling. The dashboard charts resize with their cards.
- Added a browser regression suite with sample records and a disposable SQLite database. Chrome and Edge verified all 30 management routes at 320, 390, 768, 1024, and 1440 px. The interaction checks covered sign-in, all eight setup steps, touch navigation, keyboard dismissal, Settings tabs, tunnel details, Gateway log detail drawers, and the application wizard in short landscape.
- The production build and all 220 tests passed. Repository lint passed with 13 existing warnings.

## 2026-12-09 â€” Report fetched event times in Gateway import emails (NTF-02)

- Committed the responsive layout work as `8303ee9`. Updated HTML and plain-text import emails to show the earliest and latest fetched DNS, Network, and HTTP event timestamps in IST and the elapsed import time.
- Tracked timestamps while processing fetched pages, including duplicates and pages received before an error. Added distinct messages for empty responses and unavailable timestamps. Preserved rendering for previously queued email payloads.
- Verified the event range with SQLite and mocked provider responses. Tests cover paginated and out-of-order events, duplicate boundary events, partial imports, empty fetches, and email rendering. The production build and all 222 tests passed. Repository lint passed with 13 existing warnings.

## 2026-12-09 â€” Extend Gateway Logs filters and drill-downs (LOG-14)

- Committed the prior log email update as `8ec76e7`. Added policy names for account and documented global Gateway rules, amber Bypass, and each traffic category's last successful import window end in IST.
- Added searchable User, Device, and Policy filters plus multi-select Actions. Ranking rows open the appropriate traffic tab and filter the events and CSV export. Blocking policy and user rankings constrain results to Block.
- Verified filters and account isolation with SQLite, including exact target matching, pagination, and CSV. Chromium checked the ranking clicks, filter controls, policy labels, amber marker, and window timestamps at 320 px. All 223 tests and the production build passed. Repository lint passed with 13 existing warnings.

## 2026-12-09 â€” Resolve compact Gateway policy UUIDs (LOG-14)

- Reproduced the three unresolved DNS policy rows in the local SQLite data and confirmed all three match live Gateway rules when UUID separators are normalized.
- Applied the same UUID handling to policy labels, links, rankings, filters, and exports. Both forms work for existing events without rewriting rows. SQLite tests cover mixed-format aggregation, pagination, and CSV resolution. The production build and all 223 tests passed, and lint passed with 13 existing warnings.
- The focused Chrome run verified policy names and links for compact IDs, as well as ranking filters and CSV request parity. The cross-app browser sweep timed out on unrelated routes.

## 2026-12-09 â€” Group hosted Gateway traffic by registered domain (LOG-08)

- Domain grouping now uses the ICANN section of the Public Suffix List. The existing shared grouping function applies the same result when opening a group or exporting its events.
- A read-only query found 1,340 stored DNS entries for `spot-pa.googleapis.com` in the `googleapis.com` group. SQLite regression coverage includes DNS, Network, and HTTP grouping, multi-part suffixes, hostname grouping, drill-down counts, and CSV. The production build and all 223 tests passed. Lint passed with 13 existing warnings.

## 2026-12-09 â€” Precompute DNS blocking policy rankings (LOG-15)

- Committed the prior Logs filters, labels, and domain grouping work as `45c7f2b`. Added an independent 01:00 and 13:00 IST ranking job, four preset snapshots, and resumable account-scoped hourly counts. DNS imports and retention invalidate affected hours in the same transaction as the raw events. Existing filtered and 90-day ranks continue to use the raw query.
- Verified separate scheduling, an eight-day import gap, exact rolling ranges, duplicate and late events, rollback on invalidation failure, and job recovery on disposable SQLite databases. Verified a fresh migration and a record-preserving upgrade with a readable pre-upgrade backup. Prisma reported no schema drift. The production build and all 228 tests passed. Lint passed with 13 existing warnings.
- Added the disposable benchmark command, an exact query-plan check, and the [upgrade and recovery runbook](SQLite-DNS-Rankings.md).
- Benchmarked 160,000, 1.2 million, and 16,972,500 synthetic DNS rows. At full volume all saved and shifted results matched raw SQL. The 365-day raw, saved, and shifted warm medians were 112.17 seconds, 1.40 ms, and 92.44 ms. The initial summary build took 126.3 seconds and used 4.09 MB of additional SQLite space.

## 2026-12-09 â€” Record structured production server errors (OPS-13)

- Added JSON stderr diagnostics and `X-Request-ID` correlation to the shared Next and Nest server. Log records carry the failing function, API route or job, the original stack and cause, and allowlisted upstream metadata. Expected HTTP rejections use warning severity. Fatal exceptions still exit with a failing process status.
- Preserved original causes and recorded handled failures across Cloudflare and R2, SMTP and Telegram, Gateway imports, other scheduled jobs, streams, and update recovery. Removed the Cloudflare import endpointâ€™s process-wide console override so unrelated server diagnostics stay off the browser response.
- Verified 232 tests, the production build, and the disposable Windows release installation and smoke test. The packaged runtime logged an HTTP error with the matching response ID and logged an updater failure with its stack. Lint reported 13 existing warnings. [PM2 diagnostics guide](../memory-bank/release.md#production-server-errors)

## 2026-12-09 â€” Keep Windows dashboard telemetry responsive (DASH-03)

- Moved Windows adapter discovery to a bounded asynchronous route lookup with a 30-second metadata cache. System telemetry returns while the route lookup and counter sampler initialize.
- Extended the sampler startup, stall, and idle timeouts. The last measured rate keeps its timestamp for up to 12 seconds at the default interval. A reset or adapter change invalidates that rate and sets a fresh baseline.
- Verified all 235 tests and the production build. In an isolated local Windows HTTP smoke test with the compiled controller, the cold response took 126 ms while rates warmed up. The response after a 7.2-second gap took 9.5 ms with fresh rates and the same sampler process. Production hardware and load have yet to be verified.

## 2026-12-11 â€” Migrate Gateway ingestion to Log Explorer (LOG-16)

- Replaced the legacy Gateway Analytics import and proxy call sites with account-bound Log Explorer queries. Added all four dataset projections, fenced slice checkpoints, startup catch-up, replay, a source cutover boundary, and session analytics.
- Reconciled timestamp-only and date-partitioned Cloudflare counts for 922 live rows across four datasets. Stored and replayed the rows on disposable SQLite with zero duplicate inserts. Verified the session primary timestamp and cross-dataset session linkage from the same real window.
- Rehearsed the migration on a local database copy and 17 million synthetic historical DNS rows. The scaled case kept the historical row count and samples and imported 62,100 new records in 6.01 seconds with simulated Cloudflare responses. Fresh schema comparison reported no differences. [Upgrade, fields, and verification](Log-Explorer-Upgrade.md)
- All 237 tests and the production build passed. Lint reported 13 existing warnings. Tests covered dense-second cursor safety, startup and partial recovery, account ownership, late replay, exact bytes, cross-dataset attribution, migration and account-scoped APIs.

## 2026-12-17 â€” Build the Background Analytics Engine (ANA-01, in progress)

- Added additive analytics tables, an account-scoped lease and retry queue, initial retained-history backfill, atomic daily publication, UTC-hour activity, user/device and hashed-email dimensions, local service matching, conservative session attribution, measured diagnostics, and two coverage-gated observations. Connected committed Log Explorer inserts, completed windows, retention and application mapping changes to dirty-date rebuilds. Added authenticated analytics/status/rebuild/pause/resume/observation APIs and compact Dashboard and Logs summaries.
- Preserved the checksum of the already applied core migration and put observations in a second migration. A fresh disposable SQLite database matched `schema.prisma`; a backed-up local database copy applied the new migration with all 163,427 DNS rows retained. The production build passed. Lint passed with 13 existing warnings and the full suite passed 242 tests after the worker, coverage, and lease changes.
- A disposable 17,000,000-row synthetic DNS run reconciled every raw event, published 360 dates, and passed SQLite `quick_check`. Build time was 671.057 seconds total, daily p95 3.294 seconds. The 365-day query took 1,021.43 ms cold and 367â€“393 ms warm. SQLite grew from 7.17 GB of raw fixture data to 11.40 GB with aggregates/indexes. Hardware was Intel Core Ultra 5 125H, 16 GiB RAM, Node 24.22.1 and SQLite 3.53.2. See [benchmark methodology and limits](Background-Analytics-Benchmark.md).
- Scope still open: exact partial-day aggregate rankings, observation rules needing verified category or effective-policy history, and performance validation on the N150 production host. The backlog remains unchecked until these are addressed or explicitly deferred.

## 2026-12-17 â€” Complete exact-range analytics and confirmed service observation (ANA-01 continuation)

- Added an authenticated exact timestamp query that combines published complete local days with raw first/last partial dates. The worker shares the daily builder's normalization and session attribution. Boundary ranking candidates are looked up across the interior days before sorting. Logs can request the exact last 24 hours; the endpoint accepts up to 365 retained days and marks a result partial if source revisions change during calculation.
- Added a coverage-gated observation for the highest confidently matched local service. Recalculation removes it when evidence disappears. Threat taxonomy, effective policy history, and device eligibility dependent rules remain unavailable until source semantics are verified.
- A disposable 120,000-row dense DNS fixture reconciled all 120,000 exact 24-hour rows in 1,848.64 ms for the worker calculation. A 120,000-row sparse fixture reconciled 119,775 raw records in a long non-midnight range; two exact API samples took 800.03 and 692.04 ms. These timings are development-host only and include no concurrent import. Regression tests cover half-open bounds, filters, boundary-plus-interior rankings, and observation withdrawal.
- Final verification passed 243 tests, the production Next/server build, and lint with 13 pre-existing warnings. A disposable database smoke test loaded the compiled production worker and reconciled one raw DNS event to one exact aggregate event. `git diff --check` reported no whitespace errors. No production database or Cloudflare account was modified.

## 2026-12-17 â€” Repair development startup recovery errors (LOG-15 and ANA-01)

- Reproduced the reported `RangeError: Maximum call stack size exceeded` by loading Next.js' fast `setImmediate` patch twice and invoking the promise timer. Changed DNS ranking's bounded batch yield to `setTimeout(0)`. An isolated test loads the patch twice and completes a real ranking refresh on disposable SQLite.
- Resolved the analytics worker by an explicit `.ts` source path with a TypeScript worker loader in development and an explicit `.js` sibling in compiled production. An isolated test loads Next.js' require hook before launching the source worker; existing analytics tests exercise its calculations.
- Verified all 245 tests, the production build, server TypeScript compilation, and lint with 13 existing warnings. The compiled worker path resolves to `dist-server/server/backend/analytics/analytics-worker.js`; `git diff --check` found no whitespace errors. No database schema or stored application data changed for this fix.

## 2026-12-17 â€” Show an active Log Explorer import when Fetch now overlaps recovery (LOG-16)

- Confirmed through a read-only SQLite check that the account lease was held by a scheduled Log Explorer recovery with an unexpired lease and a `STARTED` history record. The observed message represented a real concurrent import; no lease or stored log records were cleared.
- Fetch now now detects an active account lease before starting another run. The status endpoint reads the persisted active run and its terminal result so the Logs button can show progress across process restarts. A disposable SQLite regression test covers the active lease, refusal to start a second run, expiry, and saved completion.
- All 246 tests passed. Lint passed with 13 existing warnings and the production build passed. The fix changes no schema or imported log records.
## 2026-12-17 â€” Verify rendered Log Explorer activity

- Checked the local SQLite import history and recent records without modifying stored data. The latest import completed successfully and all four datasets contain records.
- Corrected the two observed Log Explorer Network allow action values in both TypeScript and SQL action normalization; added a regression test.

## 2026-12-18 â€” Gate U1.6 Analytics performance and storage validation

- Performed a read-only SQLite storage inventory of the local database (`quick_check=ok`, 504 MB, no free-list pages) and added `scripts/u16-storage-report.js` for reproducible table/index/page accounting.
- Ran disposable post-optimization benchmarks: a 1.5M four-dataset corpus with exact raw/derived parity and a 5M DNS scaling corpus with exact parity. Both temporary databases were migrated, checked, and removed; no production database, schema, API, or background job was changed.
- Recorded development-host storage, publication, query, memory, concurrency, and correctness evidence in `docs/Analytics UI/U1.6-Performance-Storage-Validation.md` and machine-readable `U1.6-benchmark-evidence.json`. N150 validation remains a Gate U2 prerequisite; no performance claim was made for production hardware.

## 2026-12-18 â€” Gate U2 production Analytics UI (ANA-03)

- Added the authenticated dark-only `/analytics` workspace with Overview, Internet Activity, Services, Family, Security, and Network Diagnostics views. The page consumes published analytics contracts, preserves explicit coverage and attribution states, supports member/device/reporting-period filters, ranking detail drawers, and Logs/resource navigation.
- Added typed browser API adapters, Analytics navigation, scoped Graphite Ember responsive materials, and synthetic fixtures for the existing responsive harness. No analytics backend, schema, ingestion logic, migration, backfill, mapping confirmation, or production deployment changed.
- `npm test` passed 251/251, lint passed with 13 existing warnings, and `npm run build` passed. Browser screenshots/keyboard verification remain not verified because `playwright-core` is unavailable in the checkout.

## 2026-12-18 â€” Gate U1.5 Analytics Engine readiness (ANA-02)

- Preserved the active ANA-01/Log Explorer checkout, existing raw tables, worker lease and publication infrastructure. Added additive historical application mapping with provider evidence, explicit owner interval preview/confirmation, duplicate-safe session accounting and five exclusive service buckets. Added version-2 date publications, precomputed recent compatible 24-hour slots, identity labels, revision-bound ranked reads, consolidated Overview, Internet, entities/details, diagnostics and security endpoints. Existing Logs events support exact range and native user filtering. No production database was migrated, backfilled or deployed.
- Updated the isolated Zephra dark prototype for compact rankings, secondary Diagnostics discovery, readable source labels and mobile chart scrolling; verified the browser interactions at 36 screen/theme/viewport combinations. The user's production dark-only theme decision is recorded. Gate U2 still requires approval.
- Verified 251 tests, server TypeScript compile, lint (0 errors, 13 existing warnings), successful production build, disposable migration/backup tests and two four-source benchmarks. The 657K-row dense classification fixture exceeded the 365-day ranking target (1.424s p95) and showed material aggregate storage growth; full-scale host validation remains outstanding. The read-only local candidate inventory requires owner confirmation of historical intervals. See [U1.5 completion report](Analytics%20UI/U1.5-Completion-Report.md).

## 2026-12-18 — Gate U3 Analytics acceptance

- Diagnosed unavailable development Analytics as failed publication caused by the missing additive `AnalyticsApplicationMapping` migration; verified migration and worker recovery only on a disposable database. Corrected unavailable KPI rendering and status communication, improved mobile Analytics sizing, validated the production bundle with Playwright/Chrome at five viewport sizes, captured U3 screenshots, and recorded Network Briefing/percentiles as deferred. No production migration, backfill, mapping confirmation or deployment was performed. See [U3 completion report](Analytics%20UI/U3-Completion-Report.md).
- With Gate U3 approval, backed up the development SQLite database, applied the additive migration, allowed the existing worker to process dirty partitions, and verified populated seven-day Analytics responses and six actual-data views. Intel N150 benchmarking was waived for this release and recorded as a known limitation; production remains untouched.

## 2026-12-18 — ANA-05 incremental analytics controls

- Added an authenticated, non-blocking Run Analytics endpoint that queues dirty and retryable failed partitions through the existing worker lease; exposed running/queued/failed/published status and last publication in the Analytics UI. Added explicit Rebuild Range confirmation, published-only Refresh, and Pause/Resume controls. No competing worker or schema change was introduced. Verified lint, production build and all 251 tests.

## 2026-12-19 — ANA-06 Analytics KPI correctness

- Corrected Overview transfer to use published session byte sums instead of measured-session counts. Added observed INTERNET-route transfer to the existing Internet API and UI while retaining exclusive service attribution separately. Removed all-route Gateway rankings from Internet Activity and replaced misleading Family, Services, and Diagnostics cards with measured values and explicit attribution wording.
- Read-only inspection of the development database for 11–17 December found 1,458,332,508 download and 467,909,565 upload bytes across sessions, including 262,628,143 download and 65,678,621 upload bytes on the INTERNET route. All 28,745 sessions currently have `unknown:service` classification for that period; no historical mapping was confirmed or changed.
- `npm test` passed 251/251, lint passed with 0 errors and 13 existing warnings, and both frontend and server TypeScript checks passed. `npm run build` stopped while Next.js attempted to fetch Geist fonts from Google in the network-restricted environment. No database data, schema, or production installation was modified.

## 2026-12-19 — ANA-03 prototype fidelity follow-up

- Compared all six production Analytics views with the approved dark prototype and rebuilt the view layouts with scoped Graphite Ember cards, KPI rows, chart axes/legends, exclusive composition, ranking tables, heatmaps, and detail drawers. Preserved live API integration, published revision, coverage, and manual worker controls. Fixed narrow-phone horizontal overflow and service-card lookup beyond the first five ranking rows.
- Browser-checked all six production React views at 1440, 768, and 390 pixels using isolated fixture responses: no runtime errors or horizontal overflow. Saved eight visual review screenshots under `docs/Analytics UI/Prototype-Fidelity-Review`. TypeScript and targeted ESLint passed; `npm test` passed 251/251. Full lint passed with 13 existing warnings after removing the isolated browser preview. `npm run build` stopped when Next.js could not fetch Geist fonts from Google in the restricted environment; no application compile error was reported.
- Prototype features requiring unavailable published analytics are documented in the fidelity review. No synthetic values were added to production, and no new backend schema, ingestion, worker, or production deployment change was made.

## 2026-12-19 — ANA-03 origin attribution follow-up

- Extended verified Cloud Services mappings beyond public hostnames to exact configured origin endpoints from matching tunnel ingress and private WARP routes. Hostname origins also provide portless DNS evidence. Added the optional HTTP Log Explorer `DestinationPort` to future imports and passed stored HTTP ports into correlated session evidence. Exact endpoint evidence resolves a hostname shared by different applications when the destination port is verified; contradictory unique evidence stays ambiguous.
- Added disposable four-dataset aggregation and importer tests. DNS, Network, HTTP and completed session events matched the same verified origin while session bytes remained 100 upload / 900 download exactly once. Full suite passed 253/253; frontend and server TypeScript passed; lint passed with 13 pre-existing warnings. `npm run build` stopped during Next.js Geist font download in the restricted environment. No database migration, historical owner confirmation, production backfill or deployment occurred.

## 2026-12-19 — LOG-17 selected Log Explorer import range

- Added a Logs date-range fetch control with inclusive IST dates and server-provided availability limits. The existing import endpoint accepts a validated range, uses the account lease and background importer, partitions selected dates into durable daily manual windows, and permits re-fetching completed dates for late provider records. Explicit historical imports bypass the legacy cutover; deduplication, analytics invalidation, status polling and scheduled checkpoints continue through the existing paths. No database schema change or production import was performed.
- Targeted importer, scheduling, range-validation and authenticated API suites passed 64/64, including late-record refresh and restart recovery of a historical range before the legacy cutover. Frontend and server TypeScript checks passed. Lint passed with 13 existing warnings. The production build stopped while fetching Geist fonts from Google in the network-restricted environment; Prisma generation succeeded and no source compilation error was reported.

## 2026-12-20 — LOG-17 interrupted range refresh

- Investigated the date-range import recovery path. An explicit retry of a selected day reused a cursor from an interrupted attempt, so provider rows arriving in an earlier completed slice could be missed. Changed explicit range refreshes to start at the day's available beginning; automatic recovery continues from the saved cursor. Added a disposable SQLite regression test for a late record before the interrupted cursor. No schema or production data was changed.
- The targeted importer suite passed 11/11. `npm run lint` passed with 13 existing warnings, and frontend and server TypeScript checks passed. `npm run build` stopped while Next.js fetched Geist fonts from Google in the network-restricted environment; Prisma generation succeeded.

## 2026-12-20 — LOG-17 durable month-range verification

- Audited date-range Log Explorer imports against Cloudflare's documented 10,000-row query cap and current source-count, cursor, retention, and restart paths. Added a migration for saved range bounds and per-day source/stored verification counts. A selected run queues every day/category before fetching, continues other days after a failure, and checks stable source counts against account-scoped local Log Explorer rows before success. Incomplete days reset their cursors on count mismatch; startup and bounded in-process retries resume the saved range. Historical recovery bypasses the legacy cutover. The Logs control and import history expose verified progress and counts, and the date-limit API reports the effective lookback cap. Dense seconds beyond safe Log Explorer paging report the Logpush requirement.
- Added disposable SQLite coverage for 31 days across four datasets, one failed day followed by recovery, changed source counts, an unretrievable dense second, configured 31-day selection, and the additive migration on an existing database. Fresh `npm run db:init` applied 24 migrations and verified the new columns. The final full suite passed 264/264. Lint passed with 13 existing warnings; frontend and server TypeScript checks passed. `npm run build` stopped at the existing Geist Google Fonts fetch in the network-restricted environment after Prisma generation. No production import or database modification was performed.

## 2026-12-20 — LOG-17 live Import history progress

- Added a pre-count pass for every available selected day and dataset before fetching. Saved each run's phase, source and stored counts, scan cursor, last activity, and fetched/inserted/duplicate/ignored totals on its attempt rows; slice progress commits with the imported rows. Import history now groups four dataset outcomes by IST day and shows category totals, counted and verified days, active phase/day, retries and coverage gaps. Unknown source counts and older attempts without counters remain explicitly unavailable.
- Added a live first-fetch history test and an existing-database migration test that checks old attempts survive. The full suite passed 266/266; frontend and server TypeScript checks passed; lint passed with 13 existing warnings. Fresh `npm run db:init` succeeded against a disposable database. The production build stopped at the existing Google Fonts network fetch after Prisma generation. No live database was changed.

## 2026-12-20 — Apply pending LOG-17 progress migration to configured database

- Investigated runtime `P2022` errors from `GatewayLogImportAttempt.upsert`. A read-only check of the configured `data/data.db` found that `20261220010000_log_import_progress` was the only pending migration and all ten progress columns were missing. Ran `npm run db:init` against that configured database; a follow-up read confirmed the migration record and all ten columns. A subsequent automatic range-recovery run created 120 tracked day/dataset attempts and advanced into source counting with an active account lease. Earlier failed attempts remain in import history as interrupted runs.

## 2026-12-20 — Remove a false positive from the release secret scan (OPS-05)

- Reproduced the CI failure with Gitleaks 8.30.1 against a clean tracked-tree snapshot. Its sole `curl-auth-header` finding was the literal `API_TOKEN` placeholder in the Log Explorer migration document, not a committed credential. Changed the example to read a token from a local environment variable. Re-scanned the updated tracked-tree snapshot and the CI push range from `4b1c21c15f779f3f90f4626822bc8c75f9634769` through HEAD; both reported zero leaks.

## 2026-12-20 — Fix Linux analytics worker startup in CI (OPS-05)

- Read the attached Ubuntu validation log: 263 of 266 tests passed, while the worker startup test and two dependent analytics tests failed because the source `analytics-worker.ts` could not resolve its extensionless `analytics-dirty` import under the ESM loader. Switched only source worker startup to the project's CommonJS `ts-node` loader and asserted that loader in the worker regression test. The full local suite passed 266/266; frontend and server TypeScript passed; lint passed with 13 existing warnings. The local production build stopped at the existing Google Fonts network fetch after Prisma generation. The hosted Linux rerun is pending.

## 2026-12-20 — Automate the Git release checklist (OPS-06)

- Added a cross-platform `release:git` command for stable major, minor, and patch bumps. It checks the Git checkout and origin, updates both package versions, creates and pushes a release commit, waits for the exact-SHA CI run, pushes an annotated tag only after success, then verifies tagged publication and assets. GitHub command errors, failed workflows, ref changes and timeouts stop the command. Added simulated command tests for the successful path and failures without touching the real remote; updated the release checklist and architecture notes.
- Ten release-path tests passed. The safe CLI check rejected the current dirty worktree before any GitHub action or version change. The isolated full suite passed 276/276; lint passed with 13 existing warnings. `npm run build` completed Prisma generation but stopped at the existing Google Fonts network fetch. No real commit, push, or tag was made.

## 2026-12-20 — Reduce SQLite reader contention during log import and analytics publication (ANA-01)

- Investigated `P2028` errors on background analytics and import history. Both routes timed out acquiring Prisma read transactions. The configured local database was in rollback journal mode and a separate read-only connection returned `SQLITE_BUSY`; the exact lock holder was not identified. Updated startup initialization to enable persistent WAL mode after migration commit, and gave those two reads bounded transaction acquisition waits. Added disposable fresh and upgraded database coverage proving a reader can query during an exclusive writer transaction. The running database still requires an initializer run after stopping the server to change its journal mode.
- Validation: 277/277 tests passed, including simultaneous startup migration coverage; lint passed with 13 pre-existing warnings; server TypeScript passed using the supported `ignoreDeprecations` override. The production build completed Prisma generation but stopped at the existing Google Fonts network fetch before server compilation. No live database journal conversion was attempted.
- A follow-up log at 09:55 UTC showed the DNS policy ranking read transaction also hit `P2028`. Gave its existing 30-second transaction a bounded 10-second acquisition wait. The same log contains a separate 15-second Cloudflare label request timeout and an 8-second Windows network sampler warning; neither establishes a SQLite lock cause.
- Revalidated after the ranking change: 277/277 tests passed, lint passed with 13 existing warnings, and server TypeScript passed using the supported `ignoreDeprecations` override.

## 2026-12-20 — Harden Logs under month-range and optional provider load (LOG-17)

- Reviewed selected-range queueing, imported slice writes, analytics publication, DNS ranking fallback, optional Cloudflare labels, and the Windows sampler warning. The selected-range queue held one SQLite transaction across up to 124 day/dataset items, and an acquisition failure before import fetching could leave a STARTED history row without a terminal result. Queueing now commits four items per day; a partial queue failure records a failed run and retains recovery work. Tests cover a month-range import and queue interruption followed by recovery.
- Optional label lookup failures now preserve earlier policy and device names in the same account cache. Those label requests are logged as warnings, while required Cloudflare requests retain error severity. A DNS ranking `P2028` no longer triggers a potentially expensive raw range query; the API reports temporary unavailability instead. Focused tests cover label fallback, cache refresh, and ranking contention. The separate Windows network sampler warning does not establish a Logs failure and was not changed.
- Recovery now marks previously verified days as complete or gap in the new run's attempt rows instead of leaving skipped days queued. A disposable SQLite test held an exclusive writer transaction open and confirmed that both actual Logs history and background analytics Prisma reads still returned committed data in WAL mode.
- Validation after these changes: 282/282 tests passed, server TypeScript passed with the repository's supported `ignoreDeprecations` override, lint passed with 13 existing warnings, and `git diff --check` found no whitespace errors. The production build generated Prisma Client but stopped on the existing Google Fonts network fetch before server compilation. The running 1.3 GB local database was not converted or benchmarked; deployment requires an orderly stop, backup, initializer run, and restart.
- Expired label cache entries now return the last resolved names immediately and refresh in the background; a stalled Cloudflare refresh no longer delays the Logs response. A test holds the provider response pending and confirms the cached result returns before it is released.

## 2026-12-20 — Diagnose locked SQLite initialization (OPS-03)

- The configured 1.3 GB `data/data.db` still returned `SQLITE_BUSY` from a separate read-only connection, and the old CloudGate Node PID 12532 was still running. `db:init` failed at `BEGIN IMMEDIATE`, before its migrations or WAL conversion. The exact lock owner could not be confirmed because Windows process command-line inventory was denied. Updated the initializer to explain that CloudGate and any other database users must stop before retrying, while retaining the SQLite journal for normal recovery. A disposable exclusive-lock test confirmed the message and unchanged rollback journal mode.
- The database header still reports SQLite rollback journal format (read and write version bytes 1). Full validation passed 283/283 tests and lint with 13 existing warnings. The production build generated Prisma Client but stopped at the pre-existing Google Fonts network fetch. No live database change or process stop was attempted.

## 2026-12-20 — LOG-18 cancel an active Log Explorer import

- Added authenticated cancellation by active run ID, persisted CANCELLING/CANCELLED states, a Logs confirmation control, and cancellation badges in import history. The importer checks the persisted request at query boundaries, aborts the local Cloudflare request, preserves already saved rows and completed windows, and marks unfinished work cancelled. Cancelled selected ranges are excluded from automatic recovery; the scheduled job remains configured. No schema migration or production database operation was performed.
- Targeted importer, cron and authenticated API suites passed 72/72, including mid-range cancellation, saved-row preservation, no selected-range restart, stale cancellation finalization and scheduled retry. Frontend/server TypeScript and lint passed; lint reported 13 existing warnings. `npm run build` generated Prisma Client but stopped on the existing Google Fonts network fetch in this environment.

## 2026-12-20 — OPS-08 isolated update worker startup fix

- Investigated a production v1.2.1 to v1.2.5 update stuck in `preparing`. The PM2 worker was copied to a sibling job directory without its relative `server-logging` dependency, so it could exit before recording any progress or failure. The user confirmed the missing-module error. The worker package now preserves the compiled module's relative layout and includes the logger. A regression test loads the packaged worker from a disposable isolated directory and passed 4/4 update tests. Updated the recovery runbook for the new path and the affected older release. Both TypeScript checks passed. Lint passed with 13 pre-existing warnings. The production build generated Prisma Client but stopped at the existing Google Fonts network fetch. No production process or database was changed.

## 2026-12-20 — OPS-08 Windows manual upgrade script

- Added `scripts/manual-upgrade.ps1` for an operator-run upgrade from a downloaded Windows release ZIP and `SHA256SUMS`. It verifies checksum and manifest, requires Node 22 or newer and PM2, stages production dependencies and loads the staged native SQLite addon, optionally recovers the confirmed stopped preparation job, copies the stopped local SQLite data and `.env`, migrates and checks the copied database, retains the original installation, switches sibling folders, and restarts only the named PM2 app. Newer Node majors are allowed but remain outside Node 22 release CI coverage. External SQLite databases are rejected for a separate coordinated procedure. The script is included in future release ZIPs and has built-in PowerShell help. No production files, PM2 processes, or databases were touched.
- Validation: PowerShell parsed the script successfully; the disposable checksum-rejection test passed without creating a stage or touching the installation. Full suite passed 289/289, lint passed with 13 existing warnings, and `git diff --check` found no whitespace errors. `npm run build` generated Prisma Client but stopped on the existing Google Fonts network fetch; a full released-archive upgrade and PM2 restart remain untested in this environment.
- Production PowerShell 5.1 removed quotes from the inline `node -e` version check, causing a JavaScript syntax error before any app changes. Replaced every inline JavaScript check in the manual upgrade script with a temporary `.cjs` file, including release/config parsing, updater state inspection, native SQLite checks, and runtime path comparison. A disposable Windows PowerShell test now passes the version check with a valid checksum and confirms the next safe preflight failure; both targeted script tests pass. No production operation was performed.
- A subsequent operator run reached the PM2 ecosystem preflight, whose exact-name check returned exit code 2 without naming the mismatch. It now returns the app names found in the supplied ecosystem file and explains `-ProcessName` when zero or multiple entries match. A disposable Windows PowerShell fixture with a differently named app verifies the actionable message before staging or stopping CloudGate. Three targeted script tests pass; no production operation was performed.
- Clarified the already-stopped PM2 path: the script now reads PM2 before deciding whether the ecosystem file is required, accepts a stopped entry without validating an unrelated supplied ecosystem file, and skips `pm2 stop` when the entry has no running PID. A disposable stopped-entry fixture reaches release staging, and all four targeted Windows PowerShell tests pass. No production operation was performed.
- A production PM2 process list contained both `username` and `USERNAME`, which Windows PowerShell 5.1 rejects as duplicate JSON keys. The manual upgrade now passes PM2's JSON through a temporary Node helper that projects only process identity, status, configured runtime paths, and the four relevant CloudGate environment settings. The stopped-entry fixture includes both casing variants and reaches staging; all four targeted Windows PowerShell tests pass. No production operation was performed.
- Another production preflight reported an unlabeled `.NET Path.GetFullPath` format error. Wrapped path normalization with field-specific errors for installation data, uploads, and PM2 cwd/script paths, without changing the destructive upgrade path. A disposable malformed PM2 path fixture now verifies an actionable failure before staging. All five targeted Windows PowerShell tests pass. The actual production path value remains to be confirmed from PM2's safe describe fields; no production operation was performed.
- The production path value revealed the real fault: Windows PowerShell grouped the PM2 JSON array as one object, so a three-service PM2 list produced one concatenated `pm_cwd`. Changed PM2 projection to one JSON object per line and parsed each line separately. A disposable test with wallet, CloudGate, and salary services now selects only CloudGate. An additional full disposable script run verified checksum, staging, confirmation, copied-data migration, sibling folder switch, PM2 restart, HTTP probe, retained original database and uploads, and no stop request for the other services. Six targeted Windows PowerShell tests pass. No production operation was performed.

## 2026-12-20 — LOG-17 selected-range recovery follow-up

- Found that recovery retained completed manual windows but the pre-count phase still queried every completed day, making a restarted range appear to begin at day 1. Recovery now loads the already verified dataset/day windows after queueing and skips both pre-count and import work for those exact windows. A saved window with a different start boundary is not inherited as verified. Fresh explicit refreshes still recheck all selected days.
- A disposable 30-day fixture with 25 verified DNS days and five unfinished DNS days confirmed that recovery made no DNS provider queries for days 1–25 and began DNS queries at day 26. Other unfinished datasets still process their own earlier days. Importer and cron suites passed 48/48; server TypeScript and lint passed (13 existing warnings). `npm run build` stopped at the existing Google Fonts download in this network-restricted environment. No production data or schema was changed.

## 2026-12-21 — LOG-17 day-first selected-range import

- Changed only the selected-range fetch order: after all four dataset/day source counts are gathered, import the four datasets for one IST day before advancing to the next day. The existing hourly slicing, SQLite writes, per-window verification, recovery cursors and scheduled catch-up path are unchanged. Added ordered two-day/four-dataset regression assertions and recorded bounded parallel fetching as LOG-19 PoC. No schema or production database change.
- Validation: targeted Log Explorer importer and cron suites passed 48/48 tests; frontend and server TypeScript checks passed; lint passed with 13 existing warnings; `git diff --check` passed. Production build generated Prisma Client but stopped at the existing Google Fonts network fetch before server compilation. No production data or schema was changed.

## 2026-12-21 — LOG-20 Import history master–detail monitor

- Replaced the nested Import history accordions with a responsive master–detail workspace. The run list retains polling and cursor pagination; the selected run shows summary metrics, dataset totals, and a daily date-by-dataset matrix. Selecting a cell opens an IST-aware dataset detail drawer with counts, stage, cursor, attempts, timestamps and recorded reasons. Added mobile run-list/detail navigation, status filtering, stable run selection, accessible focus restoration and keyboard Escape handling. No API, schema, import worker or database behavior changed.
- Validation: frontend TypeScript passed; lint passed with 13 existing repository warnings; `git diff --check` passed. `npm run build` generated Prisma Client but stopped at the existing network-restricted Google Fonts fetch before application compilation. Browser screenshots and runtime accessibility checks remain to be completed.

## 2026-12-21 — Documentation README

- Replaced the create-next-app placeholder README with application documentation covering CloudGate's purpose, architecture, feature areas, screenshots, prerequisites, development quick start, configuration, production build/PM2 startup, contribution workflow, security guidance and operational runbooks. No application code, schema or runtime behavior changed.
- Expanded the README with a compact core-workspace tour covering application, Access policy, device and firewall reference captures. The R2 section explicitly records that no approved R2 screenshot or GIF is currently present, rather than inventing product imagery.
- Made the workspace tour visible instead of hiding it in a collapsed details block, with explicit Dashboard, Applications, Access policies, Firewall, Devices and R2 headings.
- Reordered the README tour into the user journey: Dashboard, Applications, Tunnels, Access policies, Firewall, Reusable lists, Devices, R2, Logs and Analytics last. This keeps Analytics positioned as the historical insight module rather than the primary entry point.
- Replaced the previous screenshot-heavy README with a module-by-module product guide, a Windows development and published-release quick start, and direct links to the changelog, architecture, data model, design and feature backlog. Captured actual CloudGate pages in a browser using the existing disposable database and anonymous API fixture harness. Added a reproducible 14-frame GIF covering Dashboard, Users, Tunnels, Applications and its Add form, Access Policy creation, Firewall and Gateway Policy creation, Lists, Devices, R2, Logs and Analytics. No application behavior or schema changed.
- Adjusted the README slideshow to hold each of its 14 screens for 3.2 seconds. Verified the generated GIF contains 14 frames and every frame has a 3,200 ms delay.

