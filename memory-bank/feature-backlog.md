# Zephra CloudGate feature backlog

Baseline reviewed on 2026-11-29. CloudGate serves one local administrator, one Cloudflare account and Zero Trust team, and the Cloudflare Free plan. It runs as a single instance with an internal API and SQLite. Target deployments are Windows 10/11, Linux, and Docker Compose on x64/amd64 with Node 22 or later. Access is through a Cloudflare Access-protected hostname, WARP, or localhost.

A checked item means the stated capability is wired in the current checkout. It may have separate hardening or release work. **Partial** means a screen, endpoint, or local path exists and the item describes what remains. Unchecked items without a label are planned work. **Needs decision** means scope or behavior still needs approval. The owner performs live Cloudflare mutation testing and approves product behavior and releases.

Check this checklist before implementing requested functionality. Use the existing item when it covers the request and update its scope when needed. If the request is new, add an unchecked item with a stable ID in the relevant section, then begin the requested implementation. Follow explicit approval or backlog-only instructions and clarify material ambiguity before implementing.

Retain completed items and record validation or link to the relevant change before checking off a feature. Put outstanding follow-up on an unchecked item. The [changelog](changelog.md) records changes, the [gap audit](gaps.md) describes technical defects, and the [discovery answers](open-questions.md) provide requirement context.

## Console and first run

[Wizard](../src/components/setup/SetupWizard.tsx), [shell](../src/components/layout/AppLayout.tsx), [auth](../server/backend/auth), [setup](../server/backend/setup), [settings](../src/app/settings/page.tsx).

- [x] **ONB-01** Create the first local administrator with a bcrypt password and issue a session. An existing administrator prevents ordinary second-account creation.
- [x] **ONB-02** Resume incomplete setup with a valid saved session or existing admin sign-in. Show the authenticated profile before continuing to Cloudflare Account.
- [x] **ONB-03** Collect Account ID, Cloudflare email, Global API Key, Zero Trust team name, server branding, and optional SMTP configuration.
- [x] **ONB-04** Verify the authenticated Cloudflare email and fetch the matching account before saving setup completion. Surface the failing check, provider error details, or connection error. Setup regression tests cover valid and invalid responses.
- [x] **ONB-05** Provide login/logout, a profile endpoint, seven-day bearer tokens, first-run routing, and a signed-in management shell.
- [x] **ONB-06** Show configured server name and logo in the app shell and sign-in flow, with fallback branding.
- [x] **ONB-07** Edit the signed-in administrator's email and password in Settings after confirming the current password. The profile reads current SQLite data. [API regression coverage](../server/backend/auth/admin-account.spec.ts).
- [x] **ONB-08** Upload, replace, and remove the server logo from setup and Settings. Preview changes before saving. Serve same-origin logo URLs from `UPLOADS_DIR` and validate PNG, JPEG, or WebP files up to 2 MiB. [API regression coverage](../server/backend/setup/server-logo.spec.ts).
- [x] **ONB-09** Require the singleton local administrator and verified setup for management APIs. Public login, bootstrap, status, and branding remain available. The authenticated wizard can resume and complete setup. [API regression coverage](../server/backend/auth/admin-account.spec.ts).
- [ ] **ONB-10** **Needs decision.** Specify which Zero Trust team or capability checks should gate setup and which should disable individual features. Account verification already works independently.
- [x] **ONB-11** Revoke all sessions on password change and enforce seven-day expiry. Reject stale tokens and prevent competing first-admin inserts. [API regression coverage](../server/backend/auth/admin-account.spec.ts).
- [ ] **ONB-12** Add an explicit restart for unfinished setup that clears only incomplete local setup state when chosen. Resume remains available.
- [ ] **ONB-13** Add forgot-password recovery for the local administrator as future work.
- [ ] **ONB-14** **Partial.** A low-level reset endpoint exists. Deliver a supported, confirmed local factory reset with backup and restore. Scope the wipe and preserve migration bookkeeping and Cloudflare resources.
- [ ] **ONB-15** Evaluate and migrate eligible integrations to scoped Cloudflare credentials. The Global API Key remains the active method.

## Cloudflare users and import

[Users](../src/app/users/page.tsx), [user service](../server/backend/users/users.service.ts), [import action](../src/app/settings/page.tsx), [Cloudflare adapter](../server/backend/cloudflare/cloudflare.service.ts).

- [x] **USR-01** List and paginate local Cloudflare user and guest projections. Hide the local admin from the Users page.
- [ ] **USR-02** **Partial.** Add and edit users. Local mutations and best-effort member sync exist. Verify Cloudflare role mapping, editable fields, and local-only guest behavior without granting console access.
- [x] **USR-03** Preview direct Access policy references, email lists, and policies linked through those lists. Protect Cloudflare administrators. After the preview, choose between deleting with cleanup or deleting the user while preserving references. Retain the directory record when Cloudflare membership removal fails. [Regression tests](../server/backend/users/user-deletion.spec.ts).
- [ ] **USR-04** **Partial.** Import users and apps from Settings. The sync pages through account members, Access apps, zones, tunnel records, and DNS. It preserves the local admin and Local apps. Add a warning and confirmation before reconciliation removes local projections.
- [x] **USR-05** Keep the local admin separate from directory users sharing its email. Normalize directory email and reconcile imported memberships by Cloudflare member ID. [Migration and API regression coverage](../server/backend/auth/admin-account.spec.ts).

## Applications and publication

[App list](../src/app/applications/page.tsx), [app detail](../src/app/applications/%5Bid%5D/page.tsx), [create wizard](../src/components/applications/AddApplicationModal.tsx), [orchestration](../server/backend/applications/applications.service.ts).

- [x] **APP-01** Browse application cards and details showing the local app, origin, public URLs, exposure, and available provider policy or tunnel data.
- [x] **APP-02** Save a Local application independently, link an existing Access app, or create a private Access app with an optional reusable policy. App and policy pickers read live Cloudflare data. Imports preserve Local records and their metadata.
- [ ] **APP-03** **Partial.** Publish public apps using DNS and tunnel ingress. Make the launcher bookmark selectable and off by default. The current public path creates it automatically.
- [x] **APP-04** Publish protected apps with DNS, ingress, and an explicit reusable Cloudflare Access policy. Newly published hostnames across zones share one Access app. Adopted hostnames retain their verified Access apps.
  - [x] Show Cloudflare's sanitized response status, error code, and reason when Access application creation fails. [API client regression coverage](../server/backend/cloudflare/cloudflare-access.spec.ts).
  - [x] Show the policy and all hostnames at review, verify the policy and full-host Access coverage before publishing, and roll back failed deployments. [Publication and rollback regression coverage](../server/backend/applications/application-edit.spec.ts).
- [x] **APP-05** Publish private WARP apps using an IPv4, IPv6, or private hostname route, with an optional reusable Access policy for the origin and port.
  - [x] Create or reuse effective routes on Add and Edit. Reject routes on another tunnel, verify optional Access before publishing, show deployment settings for review, and roll back resources created by a failed save. [Routing regression coverage](../server/backend/applications/application-edit.spec.ts) and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).
- [ ] **APP-06** **Partial.** Publish several hostnames across zones for one app. The UI collects multiple hosts. Persist the correct zone, DNS record, and ingress mapping for each.
- [ ] **APP-07** **Partial.** Validate each wizard step and check hostname ownership before advancing. Continue when the app already owns the hostname. Otherwise require a new hostname or explicit confirmation before removing the old hostname/DNS and reassigning it.
  - [x] Let Add and Edit Application reuse an unassigned Cloudflare public hostname on the same tunnel and origin. Preserve DNS, ingress, and Access when an adopted or previously shared hostname is detached. [Routing regression coverage](../server/backend/applications/application-edit.spec.ts).
  - [x] Distinguish missing Access coverage from a policy mismatch when sharing a Protected hostname. [API regression coverage](../server/backend/auth/admin-account.spec.ts) verifies a rejected create makes no application insert.
  - [x] Reject new public hostname or origin host/port assignments already used by another CloudGate application on Add and Edit. The conflict identifies the existing app. [Routing and rollback tests](../server/backend/applications/application-edit.spec.ts) and [API tests](../server/backend/auth/admin-account.spec.ts) cover new conflicts, legacy assignments, and the final SQLite save.
- [ ] **APP-08** **Partial.** Support provider-compatible origin protocols and address formats, including IPv6 and private routes. The current form accepts URI/IP input and the health check supports HTTP and HTTPS.
- [ ] **APP-09** **Partial.** Show origin reachability, external availability, and tunnel status separately. Distinguish unavailable, unsupported, protected, and failed checks. Restrict server-side probes to permitted destinations.
- [x] **APP-10** Edit existing applications from the details page. The prefilled editor supports name, logo, origin, exposure, public hostnames, tunnel, and Cloudflare Access app or policy. Saving preserves the CloudGate ID, updates supported Access apps in place, and synchronizes verified app-owned DNS and ingress. Private WARP edits check or provision routes under APP-05. Conflicting hostname takeover (APP-07) and app deletion (APP-11) are separate tasks.
  - [x] Use the same subdomain fields and Cloudflare zone dropdowns in Add and Edit Application. Verified in Chromium with mocked API responses.
  - [x] Open the same editor directly from an application card and refresh the list after saving. Verified in Chromium with mocked API responses.
- [x] **APP-11** Preview and delete verified app-owned DNS, ingress, private routes, Access apps, and their app-only policies. Preserve shared or unverified resources and protect reachable destinations. Delete a tunnel only after explicit dedication and live dependency checks.
  - [x] Require a current confirmation, record cleanup progress, and delete the local record last. [Cleanup regression coverage](../server/backend/applications/application-delete.spec.ts) and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).
- [x] **APP-12** Roll back verified DNS, ingress, Access and policy settings, login methods, and WARP changes when Add or Edit fails. Keep encrypted progress and show which steps need retry or Cloudflare review.
  - [x] Resume interrupted compensation and repair recreated DNS references. [Rollback regression coverage](../server/backend/applications/application-edit.spec.ts) and [authenticated retry coverage](../server/backend/auth/admin-account.spec.ts).
- [x] **APP-13** Email users when CloudGate verifies a new individual Cloudflare Access grant and SMTP is configured. Support direct emails, verified email lists, and resolvable Access groups in Add, Edit, and reusable policy updates.
  - [x] Send the approved Compact Notice design with Server Profile branding and independent fallbacks, optional app logos, and matching private web origins with WARP instructions. Include plain text. Verify the 280 px button cap and full-width mobile layout in Chromium and MIME delivery using a local SMTP fixture. [Template and queue tests](../server/backend/mail/access-grant-email.spec.ts) · [SMTP tests](../server/backend/mail/smtp.service.spec.ts).
  - [ ] Verify the delivered HTML in classic Outlook, new Outlook, Outlook web and mobile, Gmail, and Proton Mail.
  - [x] Test the SMTP values currently in Settings without saving and use the saved Server Profile instance name in the From header. [SMTP regression coverage](../server/backend/mail/smtp.service.spec.ts).
  - [x] Send the SMTP test in the Compact Notice design with the tested settings and a plain-text alternative. Verified with [SMTP tests](../server/backend/mail/smtp.service.spec.ts) and desktop and mobile Chromium.
  - [x] Queue delivery in SQLite and offer delivery history, retries, and a test email in Settings. [Recipient evaluation](../server/backend/mail/access-grant-rules.spec.ts), [SMTP transport](../server/backend/mail/smtp.service.spec.ts), and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).
- [x] **APP-14** Discover published tunnel hostnames during Import All, including routes without Access. Group verified routes by configured origin. Use the matching Access app name when available, or the origin when it is missing. Preserve distinct Access app links and reuse existing CloudGate application IDs when routes and Access links reconcile.
  - [x] Preserve CloudGate-edited application names and logos during repeated imports, including deliberately removed logos. Continue refreshing verified Cloudflare routing and provider-managed display values. [API and migration regression coverage](../server/backend/auth/admin-account.spec.ts).

- [x] **APP-15** Configure Login Methods for self-hosted and browser SSH, VNC, and RDP Cloudflare Access apps from Add and Edit. Offer all or selected account identity providers and Instant Auth for a single selection. Load current settings for an existing link and require an explicit edit before updating Cloudflare. [Application regression coverage](../server/backend/applications/application-edit.spec.ts) and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).

## Tunnels zones and DNS

[Tunnel UI](../src/app/tunnels), [tunnel service](../server/backend/tunnels/tunnels.service.ts), [domains API](../server/backend/domains), [DNS API](../server/backend/dns).

- [x] **TUN-01** List, create, rename, and delete tunnels. Show overview, connection status, ingress, and private routes.
- [x] **TUN-02** Retrieve and copy connector tokens and show cloudflared setup guidance.
- [x] **TUN-03** List, add, and remove private network routes.
- [x] **TUN-04** Edit or delete exact public hostnames in Tunnel details → Published Applications on remotely managed tunnels. Replace the selected ingress rule on edit. Recreate verified tunnel DNS when the hostname changes and retain it for an origin-only change. Preserve unrelated settings, rule order, and the catch-all. Verify DNS ownership and Access coverage, reject stale previews, and attempt rollback on failure. [Regression coverage](../server/backend/tunnels/tunnel-hostnames.spec.ts).
  - [x] Delete all ingress rules for the selected exact hostname and reconcile every affected application. Prevent Import All from restoring a removed hostname from Cloudflare Access alone. [API regression coverage](../server/backend/auth/admin-account.spec.ts).
  - Preview every affected CloudGate app. When the last route for a hostname is renamed or removed, allow optional deletion of each app that uses only that hostname. Retained apps follow the replacement on rename or become Local when their last hostname is removed.
  - [x] Preview and apply account- and zone-scoped Cloudflare Access changes when a public hostname is deleted. Delete Access apps serving only that hostname, and remove it from apps with other destinations. Clear deleted Access links in SQLite and restore Access before restoring routing on failure. [Service regression coverage](../server/backend/tunnels/tunnel-hostnames.spec.ts) and [API regression coverage](../server/backend/auth/admin-account.spec.ts).
  - Keep multi-hostname apps and their other hostnames. Remove the selected hostname on deletion or replace the link on rename. Origin-only edits keep hostname links and preserve sibling ingress rules.
- [ ] **TUN-05** Rotate tunnel tokens and explain the impact on connectors.
- [x] **TUN-06** Show each linked tunnel’s Cloudflare health on Application Details, separate from origin health. Count saved CloudGate apps once per associated tunnel. [Service coverage](../server/backend/tunnels/tunnels.service.spec.ts). Chromium verified multiple links, unavailable status, and zero counts with mocked APIs.
- [x] **DNS-01** List Cloudflare zones for application hostname selection.
- [x] **DNS-02** Manage application DNS records. Application Details shows live ownership, related apps, zone, record ID, and target. Typed, authenticated DNS operations use the application edit workflow. CloudGate patches an owned CNAME for a tunnel move and verifies replacement DNS before removing an old hostname or zone record. Verification covers ownership conflicts, app-scoped API requests, Cloudflare readback, and rollback on failure.
- [ ] **DNS-03** Build zone management for supported create and update operations. Require two explicit confirmations for zone deletion.

## Access policies Gateway rules and lists

[Access policies](../src/app/policies), [Gateway rules](../src/app/firewall), [Gateway service](../server/backend/firewall/firewall.service.ts), [Wirefilter](../src/lib/wirefilter.util.ts), [lists](../src/app/lists).

- [x] **POL-01** List, create, view, and delete reusable Access policies. Display associated applications and resolve available group, list, and posture metadata.
- [x] **POL-02** Build Access policies with the currently implemented Include, Require, and Exclude selectors, decisions, session duration, and approval or justification controls.
- [x] **POL-03** Edit reusable Access policies independently and manage ordered reusable or app-only policies in Add and Edit Application.
  - [x] Show linked apps before modifying a reusable policy. Create or edit app-only policies, attach or detach policies, and require confirmation before switching policy types. Preserve unedited rules and associations. [Application regression coverage](../server/backend/applications/application-edit.spec.ts) and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).
- [x] **POL-04** Cover the documented Cloudflare Access rule selectors in reusable and app-only editors, with account-backed options for identity providers, device posture, groups, lists, and service tokens. Preserve Cloudflare-only fields and reject incomplete rules. Verified via authenticated API and application edit regressions plus Chromium create, edit, details, and app-only form checks.
- [x] **POL-05** Preview dependencies before deleting a reusable Access policy or Zero Trust list. Block deletion until the references are resolved. Recheck the live dependency inventory when the admin confirms deletion. Coverage includes account and zone Access apps, nested groups, approval lists, Gateway rules, device posture checks, and stale or unavailable previews. [Dependency regression coverage](../server/backend/cloudflare/reference-deletion.spec.ts).
- [x] **GW-01** Browse Gateway rules by DNS, network, and HTTP layer, inspect statements and settings, and delete rules.
- [x] **GW-02** Create DNS, Network, and HTTP Gateway rules with metadata-backed traffic and identity conditions or advanced Wirefilter. Validate every configured visual row and preserve both Cloudflare expressions through creation and detail readback. [Wirefilter regression coverage](../src/lib/wirefilter.util.spec.ts) and [authenticated API coverage](../server/backend/auth/admin-account.spec.ts).
  - [x] Expand the saved-rule breakdown for scalar and array selectors, nested logic, quantifiers, and advanced Wirefilter clauses. Preserve exact Cloudflare text, including clauses without a visual breakdown. Verified with [Wirefilter regressions](../src/lib/wirefilter.util.spec.ts) and Chromium readback using the reported Network expression.
  - [x] Resolve saved Network and HTTP Virtual Network conditions to Cloudflare names. Fall back to the saved ID when a name is unavailable. Verified with [authenticated API coverage](../server/backend/auth/admin-account.spec.ts), [Cloudflare pagination coverage](../server/backend/cloudflare/cloudflare-access.spec.ts), and Chromium.
- [ ] **GW-03** Require explicit traffic and identity conditions. Offer All identities wherever Cloudflare supports it.
- [x] **GW-04** Edit, reorder, enable or disable, clone, and review DNS, Network, and HTTP Gateway rules. Preserve existing conditions and provider settings, create disabled clones, and verify the current order before and after moving rules. Verified with [authenticated API coverage](../server/backend/auth/admin-account.spec.ts), [Wirefilter regression coverage](../src/lib/wirefilter.util.spec.ts), and Chromium with mocked Cloudflare responses.
- [x] **LST-01** List, search, and filter reusable lists. Create typed lists, edit metadata, add or remove entries, and delete lists.
- [x] **LST-02** Validate reusable-list entries by type in CloudGate and the API. Check duplicates across the live paginated list, preview linked policies and resources, require review for referenced lists, warn before emptying a list, and reject stale or incomplete checks before writing. Verified with [entry validation](../server/backend/shared/reusable-list-entry.spec.ts), [authenticated API coverage](../server/backend/auth/admin-account.spec.ts), and Chromium with mocked responses.
- [ ] **LST-03** Add CSV-only bulk list import if prioritized later.

## Devices and posture

[Device inventory](../src/app/devices/page.tsx), [device details](../src/app/devices/%5Bid%5D/page.tsx), [device service](../server/backend/devices/devices.service.ts), [device API](../server/backend/devices/devices.controller.ts).

- [x] **DEV-01** Display device name, OS, model, assigned user, and last-seen information. Retrieve posture metadata for policy selection.
- [x] **DEV-02** Search and page through physical devices with active registrations. Show one inventory card per Cloudflare device ID and report inventory recency separately from WARP connectivity. Open a device detail page with hardware, tags, the last observed profile, registrations, live telemetry, connection history, and available synthetic test results. Verified through [provider response tests](../server/backend/devices/devices.service.spec.ts), [authenticated API coverage](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium using mocked Cloudflare data.
- [x] **DEV-03** Manage device profiles, edit existing posture checks, assign profiles to individual devices through tag targeting, group devices by tags, and revoke selected WARP registrations.
  - [x] View, create, edit, and delete Cloudflare WARP and Browser Extension profiles. Edit and review decoded targeting conditions and precedence, manage WARP Split Tunnels and Local Domain Fallback, and check registrations and references before deletion. Verified through [provider response tests including empty filtered lists](../server/backend/device-profiles/device-profiles.service.spec.ts), [visual targeting and expression tests](../src/lib/wirefilter.util.spec.ts), [management API coverage](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium with mocked data.
  - [x] Edit posture checks after reviewing direct and inherited Access links and Gateway rule references. Save only after rechecking the reviewed live state. Edit device tags and filter the Cloudflare inventory by a shared tag.
  - [x] Review and request an enabled custom profile for a physical device and its selected client type. Show earlier or equal precedence and the last observed profile, verify Cloudflare saved targeting before adding its tag, and allow clearing the request.
  - [x] Review the selected WARP registration and enrolled user, revoke with confirmation, and verify revocation before reporting success.
  - [x] Validate DEV-03 through [provider response and failure-path tests](../server/backend/devices/device-control.spec.ts), [management API coverage](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium with mocked Cloudflare responses. Live Cloudflare writes and whether the client applies tag targeting remain unverified.
  - [x] Verify edited posture settings when Cloudflare normalizes durations or briefly delays readback. Show one save error with the fields that could not be verified and a way to reload the current check. Verified with provider-response tests and mocked Chromium save and reload flows.
  - [x] Revoke device-wide WARP access or delete the physical device from Device Details after confirming the current registration scope. Verify revoked registrations and deleted devices through Cloudflare readback. Verified with [provider-response tests](../server/backend/devices/device-control.spec.ts), authenticated route coverage, and desktop and mobile Chromium with mocked APIs.

## R2 storage

[Bucket list](../src/app/buckets/page.tsx), [object browser](../src/app/buckets/%5Bbucket%5D/page.tsx), [R2 controller](../server/backend/r2/r2.controller.ts).

- [x] **R2-01** Browse bucket cards and details and access create and delete controls.
- [ ] **R2-02** **Partial.** Browse Cloudflare's paginated objects and folders using exact keys and zero-byte folder markers. Showing all provider-supported metadata is pending.
- [x] **R2-03** Upload and download files with their original bytes and MIME types. Drop files and folders into the current folder, preserve relative paths and empty folders, and retry failed items. Verified exact keys, pagination, and binary bodies [through the authenticated API](../server/backend/auth/admin-account.spec.ts), plus upload and download flows in desktop and mobile Chromium.
- [x] **R2-04** Create and open empty folders, upload into them, and delete empty markers by exact key. Block non-empty folder and bucket deletion. Check bucket contents when opening the confirmation and again on the server before deleting. Verified folder markers, concurrent changes, duplicate names, and provider rejections [through the authenticated R2 API](../server/backend/auth/admin-account.spec.ts).
- [x] **R2-05** Preview verified PNG, JPEG, WebP, and GIF files up to 5 MiB and UTF-8 plain text, CSV, and JSON up to 256 KiB. Explain unavailable previews and offer Download. Copy public links only from an enabled custom domain with active ownership and TLS or the enabled managed r2.dev domain. Verified MIME and size limits, domain selection, and desktop and mobile Chromium preview and copy workflows.
- [ ] **R2-06** Edit objects and metadata using supported Cloudflare operations. Defer moving objects between folders.
- [x] **R2-07** Show upload byte counts and provider confirmation, cancel active transfers and stop the remaining queue, upload files over 300 MB in parts with optional R2 S3 credentials and conditional completion, and stream private downloads using a short-lived single-use grant. Verified part sizing, completion and abort, replay rejection, and desktop and mobile Chromium transfer workflows.

## Traffic logs jobs and notifications

[Logs screen](../src/app/logs/page.tsx), [live proxy](../server/backend/logs), [cron importer](../server/backend/cron/cron.service.ts), [notifications](../server/backend/notifications), [schema](../prisma/schema.prisma).

- [x] **LOG-01** Expose guarded Cloudflare DNS, network, and HTTP traffic proxy endpoints and a combined 24-hour fetch.
- [x] **LOG-02** Import a fixed rolling 24-hour window of DNS, Network, and HTTP logs on a schedule. Read bounded pages, skip stored provider IDs, and record inserted counts, duplicates, and incomplete categories. Provision traffic, history, and notifications on fresh and existing SQLite databases. Verified with [pagination tests](../server/backend/cloudflare/gateway-log-pagination.spec.ts), [importer tests on SQLite](../server/backend/cron/cron.service.spec.ts), and [startup upgrade tests](../scripts/dev-watch.spec.js).
- [x] **LOG-03** Schedule log imports in Indian Standard Time and display the last successful fetch in IST for DNS, Network, and HTTP on the Logs page. Store the per-account completion time and window end in SQLite. Verified with [scheduler tests](../server/backend/cron/log-import-schedule.spec.ts), [SQLite checkpoint tests](../server/backend/cron/cron.service.spec.ts), authenticated API coverage, and desktop and mobile Chromium.
- [x] **LOG-04** Retry the exact failed account and category window on the next scheduled run. Record a skipped window on the second failure, preserve each category's last success, and catch up from its newest completed or skipped boundary in bounded windows. Verified with [SQLite retry, restart, and concurrency tests](../server/backend/cron/cron.service.spec.ts) and the production build.
- [x] **LOG-05** Retain Gateway traffic for 365 days from event time. Prune expired events in indexed batches at midnight IST, skip them during import, and limit new read APIs and the Logs page to approved fields. Verified with [retention and projection tests](../server/backend/cron/cron.service.spec.ts) and [SQLite upgrade tests](../scripts/dev-watch.spec.js).
- [x] **LOG-06** Show configured-account DNS, Network, and HTTP events from SQLite in paginated tabs with IST timestamps. Verify ownership before showing legacy rows. Verified with [API authorization tests](../server/backend/auth/admin-account.spec.ts), [account and paging tests](../server/backend/cron/cron.service.spec.ts), and desktop and mobile Chromium.
- [x] **LOG-07** Show top DNS names, blocked-query counts, and distinct HTTP hosts per user for allowed requests. Each category uses the 24 hours ending at its own last successful window. Verified with [SQLite insight tests](../server/backend/cron/cron.service.spec.ts) and desktop and mobile Chromium.
- [x] **LOG-08** Extend the existing date range with action and email filters shared by charts, rankings, and events. Group events by hostname or registrable domain and open the matching events from each count. Verified by [SQLite grouping and filtering tests](../server/backend/cron/cron.service.spec.ts) and desktop and mobile Chromium.
- [x] **LOG-09** Show an account-scoped import timeline in IST with manual and scheduled runs, category ranges, retries, skips, and recorded reasons. Preserve each attempt's outcome across later retries. Verified with [SQLite history tests](../server/backend/cron/cron.service.spec.ts), [migration tests](../scripts/dev-watch.spec.js), [authorization coverage](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium.
- [x] **LOG-10** Trigger the current Gateway log import from the Logs screen, show progress and the outcome, and refresh activity after completion. Manual runs share the active import and leave pending retries for the scheduler. Verified with [import tests](../server/backend/cron/cron.service.spec.ts) and desktop and mobile Chromium.
- [x] **LOG-11** Save a daily time or cron expression in Settings, validate it in IST, and show the next scheduled run. Saved settings replace the pending timer and take precedence over the environment fallback. Verified with [schedule tests](../server/backend/cron/cron.service.spec.ts), [API tests](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium.
- [x] **LOG-12** Extend LOG-06, LOG-07, and the date-range portion of LOG-08 with an IST traffic dashboard, per-category charts and rankings, configurable session columns, normalized decisions, policy and device names, and a sidebar for the complete stored event. Verified with [SQLite and label tests](../server/backend/cron/cron.service.spec.ts), [authorization tests](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium.
- [x] **LOG-13** Load Gateway log KPI counts and paginated records before charts and rankings. Keep one date window and filter set across the page. Verified SQL totals and section parity, authenticated API access, cursor pagination, chart failure isolation, and desktop and mobile Chromium behavior.
- [x] **NTF-01** Show unread notifications on the dashboard and mark them read when the notification table is available.
- [x] **NTF-02** Email the local admin about successful and failed Gateway imports, with retry and skip details and per-channel status in Import History. Verified with [SMTP transport](../server/backend/mail/smtp.service.spec.ts), [queue and history tests](../server/backend/cron/cron.service.spec.ts), and Chromium.
  - [x] Send Compact Notice for successful and failed imports, including saved totals and retry or skip details. Verify queueing, channel behavior, and old queued messages with [import tests](../server/backend/cron/cron.service.spec.ts), [template tests](../server/backend/mail/notification-email.spec.ts), and fresh and upgraded SQLite databases.
  - [x] Show the first and last fetched event times in IST and the import duration in the HTML and plain-text email. Verified timestamps across categories and pages, duplicates, empty fetches, and partial results with the [import tests](../server/backend/cron/cron.service.spec.ts) and [email template tests](../server/backend/mail/notification-email.spec.ts).
- [x] **NTF-03** Add optional encrypted Telegram bot settings in onboarding and Settings. Test the current form values and deliver import notifications to the saved chat. Verified with [Telegram transport tests](../server/backend/cron/cron.service.spec.ts), [authorization tests](../server/backend/auth/admin-account.spec.ts), and desktop and mobile Chromium.
- [x] **NTF-04** Send weekly DNS, Network, and HTTP insights at 18:00 IST on Mondays through configured channels. Report the preceding IST calendar week and flag incomplete coverage. Verified with [scheduler, reporting, and deduplication tests](../server/backend/cron/cron.service.spec.ts).
  - [x] Send a Compact Notice weekly email with totals, blocked events, coverage, and leading destinations. Verified the IST period, account scoping, and rendering with [report tests](../server/backend/cron/cron.service.spec.ts) and [template tests](../server/backend/mail/notification-email.spec.ts).
- [x] **NTF-05** Export filtered DNS, Network, and HTTP events to CSV using the visible columns and current group. Timestamps use IST and URLs include the scheme, host, and path. Each export allows up to 30 days and 50,000 rows. Verified authenticated downloads, filter and group parity, URL redaction, spreadsheet escaping, and desktop and mobile Chromium download flow.
- [x] **NTF-06** Opt into alerts for published HTTP(S) application origins or Cloudflare tunnels in Settings. Checks run every five minutes, with outage alerts after three consecutive failures and recovery alerts after two consecutive healthy checks. Unavailable tunnel telemetry counts as unknown. Verified saved settings, restart and outage deduplication, recovery, configured channel delivery with mocks, and additive SQLite migration.
  - [x] Send Compact Notice outage and recovery emails for application origins and tunnels. Display the app logo in origin outage emails when available. Verified all four variants, inline image handling, and queue cleanup with [template tests](../server/backend/mail/notification-email.spec.ts) and [monitor tests](../server/backend/cron/cron.service.spec.ts).
  - [ ] Verify all delivered notification HTML templates in supported Outlook, Gmail, and Proton Mail inboxes.

## Dashboard and experience

[Dashboard UI](../src/app/dashboard/page.tsx), [metrics service](../server/backend/dashboard/dashboard.service.ts), [shared UI](../src/components/ui), [styles](../src/app/globals.css).

- [x] **DASH-01** Show time and greeting, app/user/tunnel/device counts, CPU, memory, network activity, uptime, storage, and weather.
- [ ] **DASH-02** **Partial.** Distinguish zero, unavailable, and stale counts, show refresh time, and refresh after Cloudflare results arrive.
- [ ] **DASH-03** **Partial.** Verify Windows, Linux, and container telemetry. Label Docker metrics according to what the container can observe.
  - [x] Hide Windows console windows during dashboard telemetry and packaged startup. Verified the subprocess options with regression tests, read live Windows network and storage telemetry, and smoke-tested the Windows archive.
  - [x] Refresh CPU, RAM, and network together on the shared interval, currently one second. Share samples across tabs, stop polling while hidden, and refresh when the tab becomes visible. Verified sample reuse, expiry, and retry with [dashboard tests](../server/backend/dashboard/dashboard.service.spec.ts) and the polling lifecycle in Chromium.
  - [x] Stream Windows network counters from one hidden process with idle and shutdown cleanup. The earlier netstat worker was exercised in Windows PM2. The current PowerShell worker was verified during live Windows traffic and with lifecycle regression tests.
  - [x] Show a placeholder until network rates are available, and chart only measured rates. Verified initial and unavailable counters, measured zeros, and chart behavior with [dashboard tests](../server/backend/dashboard/dashboard.service.spec.ts) and Chromium.
  - [x] Read fresh Windows adapter byte counters each interval. Reproduced unchanged netstat output during live traffic and verified changing dashboard rates with the replacement worker. [Regression tests](../server/backend/dashboard/dashboard-processes.spec.ts) cover counter parsing, adapter changes, and collector lifecycle.
- [x] **DASH-04** Select a searchable weather city in Settings → General. Persist the verified city and coordinates in SQLite and use them for dashboard weather with provider rate-limit handling. Verified the live Open-Meteo endpoints and desktop and mobile Chromium flows, including ambiguous cities, app restart, and a simulated provider throttle. [Weather tests](../server/backend/dashboard/weather.service.spec.ts).
- [x] **UX-01** Provide the dark admin console, orange accent, shared panels, forms, selects, modals, loading, pagination, and navigation.
- [ ] **UX-02** **Partial.** Standardize loading, empty, retry, and provider-error states. Replace misleading empty results and console-only errors with operator-facing messages.
- [ ] **UX-03** Run browser acceptance with Firefox first, followed by Edge and Chrome. Verify keyboard access, dialogs, responsive layouts, and consistent labels.
- [x] **UX-04** Show interactive action results in shared toasts across Settings and other screens. Verified scroll visibility, mouse and keyboard dismissal, route changes, and narrow screens in Chromium with mocked APIs. [Toast viewport](../src/components/ui/ActionToasts.tsx).
- [x] **UX-05** Use the shared Manage in Cloudflare shortcut for Firewall rules, Tunnels, Devices, Reusable Lists, Access Policies, and R2 buckets. The shared switch builds account-scoped URLs from the resource ID or bucket name.
  - [x] Update the [URL tests](../src/lib/cloudflare-dashboard.spec.ts) for all six current paths.
  - [ ] Verify the destinations in a signed-in Cloudflare session.
- [x] **UX-06** Organize Settings into General, Cloudflare, Notifications, and Updates tabs with responsive cards, direct links, and in-memory drafts. Load panels on demand and open email delivery history separately within Notifications. Verified desktop and 320 px and 375 px Chromium layouts, keyboard navigation, browser history, and existing Settings actions with API fixtures. [Settings page](../src/app/settings/page.tsx).
- [x] **UX-07** Adapt sign-in, setup, and all 30 management routes for phone, tablet, and desktop widths. Use a shared mobile drawer, tablet icon rail, and desktop sidebar. Keep dialog actions reachable, show row actions on touch, and contain wide tables in keyboard-focusable scroll regions. Verified 320, 390, 768, 1024, and 1440 px layouts, all eight setup steps, and short landscape dialogs using the [responsive browser tests](../scripts/responsive-browser.mjs).

## Persistence security and release readiness

[Gap audit](gaps.md), [release runbook](release.md), [package scripts](../package.json), [release generator](../scripts/create-release.js), [Docker Compose](../docker-compose.yml).

- [x] **OPS-01** Serve Next.js and the internal Nest API through a single port, backed by SQLite and local upload storage.
- [x] **OPS-02** Provide development, lint, production build, startup, portable bundle generation, Dockerfile, and Compose tooling.
  - [x] Apply committed SQLite migrations in place at startup for databases with Prisma migration history. Preserve existing records and roll back schema and history together on failure. [SQLite upgrade regression coverage](../scripts/dev-watch.spec.js).
  - [x] Keep Node watch dependency messages out of Next.js workers while retaining development reloads. [Launcher regression coverage](../scripts/dev-watch.spec.js).
- [ ] **OPS-03** **Partial.** Align clean initialization, committed migrations, and upgrade paths, including Notification. Test empty databases and existing installations.
- [ ] **OPS-04** **Partial.** Protect Cloudflare and SMTP secrets. Encryption at rest exists. Remove decrypted secrets from browser responses, require secure deployment keys, and keep credentials out of diagnostics and artifacts.
- [x] **OPS-05** Gate branch pushes on secret and tracked-runtime-file scans, then build, test, and smoke-test Windows and Linux x64 archives against clean SQLite databases. [CI workflow](../.github/workflows/ci.yml), [shared validation](../.github/workflows/validate-artifacts.yml).
  - [x] Prevent the development worker regression test from recursively starting Node processes. Verified the inherited inline Node flags with a mocked fork and passed all 204 tests after switching to a script fixture. The hosted Linux run with this change is pending.
  - [x] Validate workflow definitions and verify that both scanners detect synthetic files introduced and removed in the same push range. Run the 196 maintained tests.
  - [ ] Observe the first hosted Windows and Linux matrix run after the feature is pushed.
- [x] **OPS-06** Publish Windows ZIP and Linux tar.gz archives, installers, and SHA-256 checksums from approved version tags that match the package and lockfile. Validate both archives before publishing. [Tag workflow](../.github/workflows/release.yml), [release runbook](release.md).
  - [x] Verify archive contents, the source manifest, SHA-256, repeatable ZIP and tar.gz fixture output, and rejection of a mismatched tag.
  - [ ] Observe publication from the first approved GitHub version tag.
- [x] **OPS-07** Download and verify public GitHub release archives on Windows using PowerShell alone. Support direct invocation from the repository, a selected destination, and the latest or a pinned release. Provision fresh installations with secure secrets and SQLite, and preserve existing installations. [Installer smoke checks](../scripts/smoke-release.js).
  - [x] Install the published Windows `v1.0.0` asset with anonymous HTTPS. Verify direct PowerShell invocation, checksum rejection, existing-directory protection, SQLite initialization, and packaged startup.
  - [x] Verify the Windows installer and packaged server on Node 22.23.5 and Node 24.22.1. Recover from transient Windows file locks during the final move. Verify checksum rejection and existing-directory protection for the Bash installer with local fixtures.
  - [ ] Verify the native Linux installer and authenticated release downloads on GitHub.
- [x] **OPS-08** Add Settings release discovery and a confirmed native update flow with artifact integrity checks and recovery on failure. [Runbook](release.md#update-from-settings-with-pm2), [release checks](../server/backend/updates/update-worker.spec.ts).
  - [x] Show the running version and latest public stable release, and offer a confirmed install for supported native x64 PM2 installations. Verify the package, migrate a consistent SQLite copy, and restart or recover the selected CloudGate process.
  - [x] Verify mobile confirmation and reconnect behavior in Chromium, a packaged Windows PM2 upgrade with staged npm dependencies and Prisma, rollback with existing SQLite records, and checksum rejection before stopping CloudGate.
  - [ ] Verify an update on native Linux PM2 and observe the first upgrade between two published releases.
- [ ] **OPS-09** Verify deployment and updates on amd64 Docker Compose. Operator-run image updates are the current proposal.
- [ ] **OPS-10** Review Git history for database files, secrets, and generated output before any public repository switch. Exclude local databases, config, and uploads from release artifacts.
- [ ] **OPS-11** **Needs decision.** Approve backup cadence, retention, restore expectations, and allowable data loss. Daily local backup plus a pre-upgrade backup is the current proposal.
- [ ] **OPS-12** **Partial.** Expand unit, API, SQLite, browser, and release verification. The setup regressions run through Node's test runner. Cloudflare mutation acceptance remains an owner-run activity.
- [ ] **OPS-13** Add readiness checks, graceful shutdown, request correlation, safe provider timeouts, and consistent error reporting across features.
- [ ] **OPS-14** Resolve lint and release blockers and verify clean install, upgrade, and rollback on supported targets before release.

## Deferred or outside current scope

- Multi-account and multi-tenant management, SaaS deployment, delegated console administrators, and a public API.
- Cloudflared installation and upgrades from the app.
- Public R2 domain configuration, which stays in the Cloudflare portal. Moving objects between folders is deferred.
- Manual backfill of skipped traffic windows and a separate application administration audit-log screen.
- Automated live Cloudflare mutation checks.
