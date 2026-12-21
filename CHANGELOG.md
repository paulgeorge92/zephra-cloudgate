# Changelog

All notable, release-relevant changes are recorded here. Dates use `YYYY-MM-DD`; entries are based on committed repository history unless marked **Unreleased**.

## Unreleased

### Changed

- Import selected Log Explorer date ranges one IST day at a time across DNS, Network, HTTP, and sessions after counting the full range. Hourly slices, per-day verification, recovery, and scheduled import behavior remain in place.
- Redesign the Logs Import history tab with a responsive master–detail monitor, selected-run summary, dataset totals table, daily dataset matrix, status filter, and accessible dataset detail drawer. Existing import contracts and behavior are preserved.

### Added

- Add a Windows manual upgrade script for a downloaded release ZIP, with checksum verification, staged dependencies, copied-data migration, PM2 restart, and a retained rollback installation.
- Cancel a running Log Explorer import from Logs. Cancellation stops provider requests, keeps saved records and verified days, marks unfinished work as cancelled in Import history, and prevents an explicitly selected range from resuming automatically.
- Add `npm run release:git -- major|minor|patch` to bump and push a release commit, wait for CI on its exact SHA, then tag and verify the published GitHub release.
- Show live Import history for selected date ranges: Cloudflare source counts for each of the four log types, counted and verified days, the active IST day and phase, scanned time, per-run fetched/saved/duplicate/ignored records, retries, coverage gaps, and daily outcomes. Progress survives refresh and restart.
- Persist every selected log-import day for DNS, Network, HTTP and sessions. Verify each day's Cloudflare count against stored records, resume incomplete work after interruption, and show per-dataset progress and verification counts.
- Choose inclusive IST dates in Logs to import a specific Log Explorer range for all four datasets in the background. The server limits requests to available upstream history and 31 days at a time, records recoverable daily windows, and allows a later refresh of the same dates without changing scheduled checkpoints.

### Fixed

- Run manual-upgrade JavaScript checks from temporary `.cjs` files so Windows PowerShell preserves quotes in Node expressions.
- Show the available PM2 ecosystem app names when the manual upgrade's selected process name does not match.
- Allow a stopped CloudGate PM2 entry to be upgraded without an ecosystem file or a redundant stop request.
- Parse only the PM2 fields needed for manual upgrades so Windows PowerShell accepts process lists containing case-distinct environment keys.
- Identify which CloudGate or PM2 path is invalid during manual upgrade preflight instead of surfacing a generic .NET path exception.
- Keep PM2 process entries separate when Windows PowerShell reads multiple services, so a CloudGate upgrade never combines other services' paths.
- Package the updater's server logging module beside its isolated PM2 worker, so a release update can start and checkpoint progress instead of remaining indefinitely in preparation.
- Resume a selected Log Explorer range at each dataset's first unfinished day. Recovery keeps verified day counts and no longer repeats Cloudflare pre-count queries for completed days.
- Explain an active SQLite lock during `db:init` with the database path and the required stopped-server retry procedure, without altering its journal.
- Keep analytics, import-history, and DNS ranking reads available during log imports and analytics publication by initializing SQLite in WAL mode and allowing a bounded transaction wait.
- Queue selected log ranges in short per-day transactions, retain a visible failed run for recovery if queuing stops, and show inherited verified days as complete during recovery. Return cached policy and device names immediately while refreshing them after expiry, and preserve those names when optional Cloudflare lookups time out. A busy DNS ranking transaction now reports temporary unavailability without starting a raw range scan.
- Start the development analytics worker with the CommonJS TypeScript loader so Linux CI can resolve its local modules and publish analytics partitions.
- Keep the Log Explorer API example from triggering the release secret scan by reading its illustrative bearer token from a local environment variable.
- Keep later selected days recoverable when one dataset day fails, and keep the legacy cutover from truncating historical range recovery. Show the effective date limit from the configured upstream lookback.
- Recheck the full selected day when a date-range log import is retried, so records arriving before an interrupted attempt's saved cursor are imported.
- Attribute Cloud Services using historically verified application origins as well as public hostnames. Verified tunnel ingress and WARP routes now publish origin hostname and endpoint evidence; new HTTP Log Explorer imports retain destination ports so exact IP/port matches can feed analytics. Shared hostname-only matches remain ambiguous, and completed session bandwidth is counted once.
- Correct Analytics download/upload KPIs to use measured session byte totals. Show observed Internet-route transfer separately from verified service attribution, omit all-route Gateway rankings from Internet Activity, and replace misleading or unsupported KPI cards with measured values and explicit unavailable states.
- Recognize Log Explorer Network blocked-by-rule decisions in both the SQL and TypeScript action normalizers.
- Show Log Explorer Network allow actions as Allow instead of Other in log events, filters, and summaries.
- Show the active account-level Log Explorer import in Logs and follow its saved outcome when Fetch now overlaps scheduled recovery, instead of reporting the lease conflict as a failed manual fetch.
- Keep DNS ranking startup recovery from overflowing Next.js' patched promise timer, and launch the analytics worker by its explicit TypeScript or compiled JavaScript path in the shared development server.
- Keep Windows dashboard telemetry responsive during network adapter discovery and preserve recent measured rates through brief collector stalls.
- Roll up Gateway logs from hosted subdomains to their registered parent domain when grouping by Domain.
- Resolve Gateway policy names when stored events use UUIDs without hyphens. Combine both formats in rankings and policy filters.
- Fit management screens, login, and setup to phone, tablet, and desktop widths. Keep navigation, form actions, and wide tables usable on smaller screens.
- Keep Windows dashboard network and storage checks and the startup SQLite initializer from opening console windows under PM2.
- Show a dash while dashboard network rates are unavailable. Chart only measured rates, including measured zeros.
- Read fresh Windows adapter counters each interval so an active transfer appears in the dashboard when netstat's repeating output would otherwise stay unchanged.
- Prevent the development worker test from recursively starting Node processes during CI and release validation.

### Changed

- Rebuild the dark Analytics workspace around the approved prototype's six screen compositions: compact KPI rows, chart axes and legends, exclusive traffic composition, ranking cards and paginated tables, heatmaps, diagnostic panels, detail drawer, and responsive tabs. Published API values remain authoritative; unsupported prototype measures show explicit unavailable states.
- Gate U2: add the production dark-only Analytics workspace with Overview, Internet Activity, Services, Family, Security, and Network Diagnostics views. The workspace consumes published Analytics APIs, preserves attribution and coverage states, supports reporting-period/member/device filters, ranking drill-downs, and links to investigations and managed resources.
- Gate U1.5: add verified historical application mapping and explicit owner review, canonical session reconciliation, exact published 24-hour aggregates, coherent Overview and contextual Analytics APIs, identity labels and revision-bound ranking pagination. Existing UI remains unchanged. Refine the isolated dark Analytics prototype.
- Import daily DNS, Network, HTTP, and Network session logs through Cloudflare Log Explorer. Verify response counts, resume unfinished or missed windows, and show session bandwidth and import coverage in Logs.
- Preserve historical Gateway logs during cutover. New HTTP events store scheme, host, and path with URL credentials, query strings, and fragments removed.
- Refresh Top blocking DNS policies at 01:00 and 13:00 IST independently of log imports. Reuse exact counts for four preset windows and preserve on-demand filtering.
- Show Gateway policy names and amber Bypass actions in Logs. Add searchable identity and policy filters, ranking drill-downs, and the latest successful import window end to each traffic tab.
- Show the first and last fetched event times in IST and the elapsed import time in Gateway log fetch emails.
- Load Gateway log totals and the first page of events before running chart and ranking queries for the selected date range and filters.
- Organize Settings into General, Cloudflare, Notifications, and Updates tabs. Keep unsaved edits when switching tabs and open Access grant delivery history on demand.
- Record migration history for legacy SQLite installations so later committed migrations apply automatically and exactly once.
- Refresh CPU, RAM, and network together every second while the dashboard tab is visible. Reuse each server sample across tabs.
- Stream Windows network counters from one hidden PowerShell process and stop it after 30 seconds without a dashboard request at the default sampling interval.

### Added

- Build durable daily and hourly Gateway analytics from the four locally imported Log Explorer datasets. Rebuild affected days in a leased worker, retain source coverage and measured byte counts, rank filtered aggregates on demand, and show the published summary in Dashboard and Logs. Add bounded rebuild, pause and resume controls, three coverage-gated observations, and exact timestamp rankings that combine published interior days with raw boundary intervals. Logs can show the exact last 24 hours.

- Record server errors in PM2-compatible structured logs with request or job IDs, the failing action, original stacks and causes, and credential redaction.
- Choose the dashboard weather city from a searchable location picker in Settings. CloudGate saves the selected city and shows a timestamped last reading when Open-Meteo rate-limits a refresh.
- Show CloudGate's running version and latest public stable release in Settings. Admins can confirm in-app updates for supported native x64 PM2 installs, with a verified archive, SQLite backup, and rollback on failed startup.
- Send branded HTML Access grant emails with a plain-text alternative, optional application logos, and a mobile-width Open application button. Private web links use a verified origin and include WARP instructions.
- Send Compact Notice HTML for SMTP tests, Gateway import results, weekly insights, and service alerts. Application origin outage emails can include the app logo.
- Validate branch pushes with tracked-file and secret scans. Build and smoke-test Windows and Linux x64 archives on native GitHub Actions runners.
- Publish tested ZIP and tar.gz archives, installers, and SHA-256 checksums from version tags that match the package and lockfile.
- Install CloudGate on Windows with PowerShell directly from a public GitHub release. The installer verifies the archive and provisions fresh SQLite storage and instance secrets before publishing the installation directory.

- Show byte-level R2 upload progress, cancel the active transfer and remaining queue, and support multipart uploads with optional R2 S3 credentials.
- Stream R2 downloads through the browser's native download manager using short-lived single-use grants for private files.
- Verify R2 buckets are empty before enabling deletion, and recheck their contents on confirmation. Show Cloudflare's reason when it blocks deletion.
- Preview supported R2 images and UTF-8 text with size limits, and show why other files require a download.
- Drop files and folders into the current R2 folder and review their relative paths before uploading. Empty dropped folders are preserved and the dialog can retry failed items.
- Export filtered DNS, Network, and HTTP events from Logs as CSV with the displayed columns. Each export allows up to 30 days and 50,000 rows.
- Enable service alerts in Settings for published HTTP(S) application origins and Cloudflare tunnels. Outage and recovery alerts appear in CloudGate and are sent through configured email and Telegram channels.

- Email the local administrator about Gateway import outcomes and show delivery status in Import History.
- Configure optional Telegram notifications in setup or Settings and test the current token and chat before saving.
- Send a weekly Gateway traffic digest through configured channels on Mondays at 18:00 IST, with incomplete import coverage marked.

- Filter Gateway charts, rankings, and events by action and user. Group events by hostname or domain and open the matching rows.
- View a paginated Gateway import timeline with manual and scheduled runs, category windows, retry attempts, skips, and recorded reasons.

- Browse Gateway traffic charts and ranked insights with a shared IST date range, and add table columns for the current browser tab session.
- Open any Gateway event to view its stored details. HTTP URLs show scheme, host, and path in the table. The selected event's sidebar shows the full URL and query parameters.
- Show matched policy names, device names, and normalized Allow and Block labels in Gateway activity.

- Start a Gateway log import from Logs and see progress and the outcome. Activity and insights refresh when it finishes.
- Set the Gateway import schedule in Settings with a daily time or cron expression and see the next run in IST.

- Retain imported Gateway traffic for 365 days from event time and prune expired records daily.
- Browse imported DNS, Network, and HTTP activity for the configured account in paginated tabs with IST timestamps and approved fields.
- View top DNS names, blocked DNS query counts, and distinct HTTP hosts per user for allowed requests.

- Retry failed Gateway log windows on the next scheduled run, report skipped windows after a second failure, and resume collection by category after downtime.
- Schedule Gateway log imports in Indian Standard Time and show the last successful fetch separately for DNS, Network, and HTTP.
- Revoke WARP access for a physical device or delete the device and its registrations from Device Details. Review the affected enrollments before confirming.
- Edit Cloudflare posture checks after reviewing affected Access and Gateway resources. Edit and filter device tags, review a profile assignment for a selected device, and revoke an individual WARP registration.
- Manage Cloudflare WARP and Browser Extension profiles from Devices. Search and view profiles, review targeting and precedence, edit Split Tunnels and Local Domain Fallback, and preview dependencies before deleting custom profiles.
- Search and page through Cloudflare devices and open a detail screen with hardware, tags, profiles, and registrations. View the latest WARP status, connection history, and synthetic test results when Cloudflare provides them.
- Create DNS, Network, and HTTP Gateway rules with both traffic and identity expressions. The wizard supports visual conditions and advanced Wirefilter. Rule details show the saved Cloudflare expressions.
- Show scalar and array conditions, nested logic, and port exclusions in the visual breakdown of saved Gateway rules. Preserve the full Cloudflare expression and display unrecognized clauses inline.
- Show Cloudflare virtual network names in saved Network and HTTP Gateway rules, with the UUID available for reference.
- Edit, review, enable, disable, clone, and reorder DNS, Network, and HTTP Gateway rules. Clones start disabled and order changes show a preview before Cloudflare updates.
- Use a shared Manage in Cloudflare shortcut for Firewall rules, Tunnels, Devices, Reusable Lists, Access Policies, and R2 buckets. Each shortcut includes the selected resource ID or bucket name.
- Validate reusable-list entries and show their impact on linked Cloudflare resources before changing list contents. Require confirmation for referenced lists and warn when a removal will empty the list.
- Preview linked Access applications, policies, groups, Gateway rules, and device posture checks before deleting a reusable Access policy or Zero Trust list. CloudGate blocks deletion while references remain or when it cannot complete the check.
- Configure Cloudflare login methods, identity-provider claims and groups, device posture, service tokens, and other Access selectors in reusable and app-only policies. Policy details resolve available Cloudflare names.
- Show live DNS ownership, tunnel targets, and shared app associations in Application Details.
- Email recipients when CloudGate verifies a new individual Cloudflare Access grant. Settings can send an SMTP test email and show or retry grant email deliveries.
- Retry interrupted application rollbacks from the Applications page. CloudGate records DNS, tunnel, Access, and WARP steps in SQLite and preserves Access protection while routing recovery is unresolved.
- Preview and delete an application’s verified Cloudflare resources and resume cleanup after a failure.
- Edit reusable Cloudflare Access policies and manage ordered reusable or app-only policies from Add and Edit Application.
- Configure Cloudflare Access Login Methods from Add and Edit Application, including Instant Auth for a single identity provider.
- Deploy Private (WARP) applications with IPv4, IPv6, or private hostname routing and an optional Cloudflare Access policy.
- Reuse an unassigned public tunnel hostname in Add or Edit Application when its current tunnel and origin match. Adopted routes keep their existing DNS, ingress, and Access.
- Open Edit Application directly from an application card and refresh the list after saving.
- Edit or delete public hostnames from a remotely managed tunnel. Preview DNS changes and affected applications, and optionally delete CloudGate records that use only the selected hostname.
- Import DNS-backed public tunnel hostnames with or without Cloudflare Access. Group hostnames by origin and use the matching Access app name or the origin as the application name.
- Edit an existing application from its details page. Save changes to its origin, exposure, public hostnames, tunnel, or Access while keeping the CloudGate application ID.
- Create a private Cloudflare Access app from a Local application and optionally attach a reusable policy. The create wizard loads Access apps and policies directly from Cloudflare.
- Create local application records with an optional link to an existing Cloudflare Access application. Imports preserve local records and their metadata.
- The user deletion preview offers a separate **Delete User Only** action that preserves policy and list references.
- Users can preview affected Cloudflare policies and email lists before confirming deletion. CloudGate removes eligible references before deleting membership and protects Cloudflare administrators.
- Preview, upload, replace, or remove the server logo in setup and Settings. Uploaded logos accept PNG, JPEG, or WebP files up to 2 MiB.
- Edit the local administrator email and password in Settings after confirming the current password. Password changes sign out all sessions.
- Separate local administrator credentials from the Cloudflare directory. The same email can be used in both, and imports track renamed members by Cloudflare member ID.

### Fixed

- Show and copy R2 public URLs only for confirmed enabled Cloudflare domains. Show the bucket's private or unverified state when applicable.
- Open and delete empty R2 folders using their exact zero-byte marker keys. Keep ordinary binary objects visible as files, preserve exact upload and download keys and bytes, and follow Cloudflare's object pagination.
- Save scheduled Gateway traffic logs a page at a time, skip events already stored, and report incomplete windows. Initialize traffic logs, import history, and notifications on new and upgraded SQLite databases.
- Verify edited posture settings after Cloudflare normalizes values or briefly returns an older version. Show a single save error with the affected settings and a reload action if verification still fails.
- Edit device profile targeting as visual conditions and individual values, with Advanced Wirefilter available for complex expressions.
- Decode device profile targeting rules into readable conditions and individual values in profile details and save review.
- Align the Device Profile detail panels and keep routing actions visible when a profile has long Split Tunnel or Local Domain Fallback lists.
- Show valid filtered device profile results, including an empty Browser Extension list, when Cloudflare reports an unfiltered count.
- Keep inactive and repeated Cloudflare device records out of the Devices inventory. Show each device ID so records with the same name can be distinguished.
- Show Cloudflare health for each linked tunnel separately from origin health. Tunnel application counts use saved CloudGate application links.
- Show save, import, and other action results as dismissible toasts that stay visible while scrolling and across navigation.
- Use the current SMTP form values for test emails without saving them. Outgoing email uses the saved Instance Name as the sender display name.
- Apply pending SQLite migrations on startup for databases with Prisma migration history. Preserve existing rows and roll back the schema and migration history together on failure.
- Require an explicit reusable Access policy for Protected application deployment. Review all hostnames in the wizard and verify Cloudflare Access before publishing tunnel ingress or DNS.
- Deleting a tunnel hostname previews its Cloudflare Access changes, deletes Access apps serving only that hostname, and removes it from Access apps with other destinations.
- Reject public hostnames and origin host and port combinations assigned to another application when adding or editing an application. The error names the application using the value.
- Display the sanitized Cloudflare response when Access application creation fails.
- Explain why a shared hostname cannot be saved as Protected, including missing Access coverage or a policy mismatch.
- Use the same subdomain inputs and Cloudflare zone dropdowns in Add and Edit Application.
- Prevent Node's development watcher from sending incompatible dependency messages to Next.js workers.
- Deleting a tunnel hostname removes all its exact-host ingress rules and application links. Import All respects the removal until it verifies that the hostname was republished.
- Preserve application names and logos edited in CloudGate during Cloudflare imports, including intentionally cleared logos.
- Use shared dropdown controls in Edit Application and show the same protocol, IP address, and port fields as Add Application for IP origins.
- Management APIs now require verified setup as well as local-admin authentication. The setup wizard remains available until verification completes.
- Use the same SQLite database for development initialization and the running server when `DATABASE_URL` is set in `.env`.
- Resume interrupted first-run setup with the existing local administrator and continue to Cloudflare configuration.
- Require Cloudflare to authenticate the email and Global API Key and return the matching account before first-run setup can complete.
- Show Cloudflare verification error details and connection failures on the setup screen.

### Documentation

- Added a developer memory bank, repository instructions, and an activity log to make architecture and maintenance context durable.
- Added a structured `memory-bank/` covering architecture, UI/backend design, data model, release operations, consolidated feature history, and development guardrails.

## 2026-06-28

### Added

- Cloudflare 24-hour log import scheduling, persistent import history, and notification support.
- SQLite models and migrations for Cloudflare DNS, network, HTTP logs, and import history.
- Release-bundle generation and an architecture/TDD reference document.

## 2026-06-26

### Changed

- Consolidated the frontend and NestJS API into a single-port custom Node server.

## 2026-06-07

### Added

- Initial Zephra CloudGate application and repository configuration.

### Changed

- Refined ignored development and generated files.
