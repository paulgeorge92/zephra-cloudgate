# Zephra CloudGate open questions

These questions capture the product decisions, operational assumptions, and compatibility requirements still open after reviewing the current source and the [gap audit](gaps.md). The highest-impact decisions are in the first four sections. Stable IDs let you answer by reference and make it possible to track decisions as features are developed.

Existing workflows, prior decisions, and real examples are especially helpful where behavior depends on how you operate the system. Use sanitized examples and omit credentials, tokens, and production traffic. If a topic is undecided, record who should decide it and what outcome they should optimize for.

## Product scope and decision ownership

- **Q001.** Who is CloudGate for today, and who do you expect it to serve next? How do home-server operators, teams, and managed customers differ in what they need?
- **Ans** This is a custom project exclusively for one user to manage his home server and intergate it with Cloudflare Services
- **Q002.** What are the three workflows that must work for the next release? What are the acceptance criteria and what would make you hold the release?
- **Ans** Release should be automated using github actions. When pushed changes to github, one action should build the solution and create artifacts and one release action should create release version. 
- **Q003.** Is CloudGate the primary tool for managing infrastructure, a companion to the Cloudflare dashboard, or a read-only view for some resources? Which operations should always remain in Cloudflare?
- **Ans** Cloudflare is used by client for access the services outside network and to expose application to internet. Client also uses Cloudflare Access policy to restric access to certain apps. He also uses Warp (now known as one client) as VPN for both DNS and traffic and to track the DNS queries triggered from multiple devices.
- **Q004.** Which screens or behaviors do you personally use today? Which are prototypes, work in progress, or scheduled for retirement?
- **Ans** The app is still in beta version and has not gone live yet
- **Q005.** Which branch, deployment, or existing installation should define expected behavior when it differs from the current working tree? Is there any history or prior decision that explains the differences?
- **Ans** No such decisions were made
- **Q006.** Who decides product behavior, security exceptions, and production readiness? Which types of decisions may I make and document independently?
- **Ans** Human will decide all product requirements. You can advice ideal behavious or optimzation and security implementation. But Huma should approve at the end
- **Q007.** What known incidents, operational workarounds, or recurring support problems should shape the roadmap?
- **Ans** Nothing forecasted yet

## Deployment and trust boundaries

- **Q008.** Where is the console normally reached from: localhost, a LAN, WARP, a Cloudflare Access-protected hostname, or the public internet? What must protect initial setup?
- **Ans** It will be mainly cloudflare Access protected hostname or WARP or localhost
- **Q009.** Will clients ever reach the Nest API directly or bypass the reverse proxy? Which proxy, TLS termination, forwarded headers, and network restrictions are part of the supported deployment?
- **Ans** NO
- **Q010.** Should a CloudGate instance manage exactly one Cloudflare account and Zero Trust team? Do you foresee multi-account switching, or tenants isolated across users, settings, jobs, and data?
- **Ans** Cloudgate at this point will handle only one Cloudflare Account and Zero trust team. There is no backlog of managing multiple cloudflare. This is not currently considered as SaaS.
- **Q011.** Is the app always deployed next to the services it manages? Where do CloudGate, cloudflared connectors, and the origins run relative to one another?
- **Ans** Yes.
- **Q012.** What production targets must we support, including Windows services, Linux hosts, Docker/Compose, CPU architectures, and Node versions?
- **Ans** Windows: 10/11, Linux, Docker Compose and x86 architecture, Node >= 22
- **Q013.** Is a single running instance an architectural constraint? If replicas or multiple schedulers are expected, who owns shared storage, migration coordination, and background job leadership?
- **Ans** Yes. At this point CloudGate is set as single instance architecture
- **Q014.** What scale should we plan for in users, zones, applications, tunnels, devices, buckets, objects, and traffic events? Which latency and availability targets matter?
- **Ans** User should be able to add/update users, zones, applications, tunnels, devices, buckets, objects, and traffic events withou fail
- **Q015.** How should the console behave without internet access, during a Cloudflare outage, or when a configured capability is unavailable?
- **Ans** It should show error message when it access Cloudflare Resources

## Accounts, identity, and permissions

- **Q016.** Does a local CloudGate account represent a console operator, an end user of published applications, a Cloudflare account member, or some combination?
- **Ans** Local CloudGate account have all roles. Since this system is exclusively for the user, he will be the operator, user, and cloudflare member. But not all cloudflare member or end user will access Cloudgate.
- **Q017.** What should ADMIN, MEMBER, GUEST, and imported Cloudflare administrator roles mean? Which of them can sign in, and which permissions should each have to view, create, modify, remove, or export each resource?
- **Ans** Only Local Cloudgate account can access the system and there is only one ADMIN
- **Q018.** Should permissions also be limited to particular zones, tunnels, apps, buckets, or users? Who may access account settings, tunnel tokens, policy details, raw traffic, or administrative actions?
- **Ans** No. The cloudGate admin is the super admin for all resources
- **Q019.** Do you want one local administrator, multiple delegated administrators, or external identity via Cloudflare Access or another provider? What is the break-glass and account recovery path?
- **Ans** No. There is only one local administrator. But in future, we can implement a 'forget password' option for account recovery path.
- **Q020.** Can imported Cloudflare members ever get local credentials? Who may invite, approve, disable, or remove a member, and does removal affect Access eligibility, the Cloudflare account, or only CloudGate?
- **Ans** No. There is only one admin and is set in the intial setup stage.
- **Q021.** How should we match identities when an email changes, differs in case, or belongs to both a local admin and a remote member? Which system owns names and roles?
- **Ans** Local admin will always be a different account even if same email address is available on cloudflare user list and should not be shown in the user section. The can change email or password of local admin from settings session. 
- **Q022.** When should active sessions end after logout, password reset, user deletion, or privilege changes? Are multi-device sessions, idle timeouts, or forced sign-out required?
- **Ans** Allow local admin to stay logged in for maximum of 1 week in a device/browser. After one week, user should be logged out.
- **Q023.** Which sensitive actions require reauthentication, a second approver, or an audit trail? How should we protect the last administrator?
- **Ans** There will be only one administrator. Ask double confirmation when admin deletes a zone.

## First run, settings, and credentials

- **Q024.** Which setup steps are mandatory? Can a user use host monitoring or local features before Cloudflare is configured?
- **Ans** No. The whole purpose of the app is to integrate cloudflare with applications. User should setup cloudlfare before access or setting local features
- **Q025.** If the browser closes after admin creation, how should the operator authenticate and resume? Who may claim an interrupted or unclaimed installation?
- **Ans** If browser was closed or initial setup was interrupted before completion. The system should reset everything and start from begenning next time.
- **Q026.** What exactly makes setup complete? Should unavailable optional features yield a warning, and should critical verification block completion?
- **Ans** User should must share Cloudflare details such as Cloudflare email address, API key, Zero trust team name. User can skip Email configuration and setup it later. Setup should only be considered complete once system is able to access the cloudflare resources. There is a verify stage. If the stage fails, setup stands as incomplete.
- **Q027.** Which Cloudflare credential types are allowed today? Is the global key a requirement, a compatibility option, or something you want to retire in favor of scoped credentials? 
- **Ans** Global key is a requirement for certian features to work properly. We can add a feature in product backlog to migrate from global API key to scoped key
- **Q028.** What plan tiers, account permissions, zones, and API capabilities must the integration support? What should the verification screen check for each enabled feature?
- **Ans** Since this is exclusive for one user, and user currently uses Free tier of Cloudflare to limit the features to free tier
- **Q029.** How should secrets be supplied and rotated? Are existing encrypted records and legacy config files in use, and is there an operator-approved recovery path if the encryption key is lost?
- **Ans** The app is never release for production. No migration path yet. But when implementing new feature after first release, it should be able to migrate old data in case of any architectural change
- **Q030.** Should account or team changes switch to a new independent configuration, migrate local records, or require a new instance? What happens to the old account's local data and pending jobs?
- **Ans** There will be no such case. It will be considered as a new major feature when required. 
- **Q031.** Is SMTP intended to deliver notifications, verify configuration, handle recovery, or serve another purpose? Who receives which messages, and what should happen after delivery failure?
- **Ans** SMTP is mainly to notify users including local admin and cloudflare users. Main use cases are sending email to cloudflare user when they have been granted access to an app or service. Local admin should get notfiication when a job failed or completed. When a service is down (future scope) and weekly insights on DNS, Network and HTTP traffic.
- **Q032.** Which branding details should be visible before sign-in? Which upload types, size limits, logo sources, and replace/remove behaviors are expected?
- **Ans** It should see logo and name set by user or should show default logo and name
- **Q033.** What should a reset preserve or remove across users, settings, local logs, uploads, migration history, credentials, and Cloudflare resources? Who may authorize it, and what recovery outcome is required?
- **Ans** There is no reset feature implemented. But in future if a reset is required, then will be a complete data wipe and user will have to start from scratch. If and when this feature is being implemented a backup and restore feature should also be implemented. The reset will be only applied in app and no changes should be propogated to cloudflare.

## Resource ownership, synchronization, and imports

- **Q034.** For each managed resource, which system owns identity, display metadata, and configuration? In particular, is a local Application an independent record, a projection of an Access app, or both?
- **Ans** Local app will be independent record with or without projected of access app based on app type
- **Q035.** How should CloudGate handle resources created or edited directly in Cloudflare? Should drift trigger live refresh, a reconciliation notice, or an operator choice?
- **Ans** There is a Import option in setting which dowload exisiting configuration (users and apps) from cloudflare and store in cloudgate
- **Q036.** What should Import All include? Should it adopt existing resources under management or just display them? Do you want one-time import, periodic reconciliation, or both?
- **Ans** Imoprt feature only supports users and apps. All other features are directly stored and retrieved from cloudflare
- **Q037.** May an import remove local records missing remotely? How should manually created records, soft-deleted records, pagination gaps, incomplete permissions, and confirmed remote deletions be distinguished?
- **Ans** Imoprt should clear any orphan apps in cloudgate and should have only what available in cloudflare. 
- **Q038.** Should imports offer previews, filters, conflict resolution, and detailed results? Who can run one, and when can an interrupted import be retried or resumed?
- **Ans** No. Cloudflare data should always take precedence. Show a warning and ask for confirmation when user triggers Import
- **Q039.** What identity should local rows use for Cloudflare references? Do we need to preserve existing URLs, IDs, mappings, or other compatibility when normalizing storage?
- **Ans** IDs are usually same as cloudflare IDs. Cloudflare IDs and URLs should take precedence
- **Q040.** When local and remote writes partly succeed, should CloudGate roll back, keep a repairable state, retry, or ask an operator? What must be shown and retained for reconciliation?
- **Ans** Yes. If any transaction failes at any point, It should rollback all ammendments
- **Q041.** Should changes from competing operators be rejected, merged, or applied in order? Which actions need protection against duplicate submissions and concurrent writes?
- **Ans** There is expectation of concurrency as there will be only one user. Duplicate submission can be allowed unless blocked by cloudflare

## Application exposure, DNS, and tunnels

- **Q042.** What does each exposure mode promise? Does Public create an Access bookmark, does Protected require an explicit policy, and is WARP publishing a route, an Access application, or both?
- **Ans** All. Need more clarity in your question
- **Q043.** Can an application use several hostnames, zones, paths, wildcard hosts, tunnels, or origins? Is the selection per application or per hostname?
- **Ans** Yes. an app can have multiple host names, zones. Selection should be per application
- **Q044.** Which origin formats and protocols must be supported, including IPv6, CIDRs, TCP services, redirects, and private HTTPS? Which targets may server-side health checks reach?
- **Ans** all protocols
- **Q045.** Should health represent origin reachability, tunnel status, external availability, or end-user Access behavior? What timing, caching, and failure classifications are expected?
- **Ans** It should represent origin reachability, and external availability and Tunnel status. No TTL are expected at this point
- **Q046.** For a hostname with existing DNS or ingress, when should CloudGate adopt it, reject the action, or take ownership? Who controls DNS TTL, proxying, custom origin options, and ingress precedence?
- **Ans** It should check when user goes to next step. Each step should be validated before user goes to next step
- **Q047.** During an edit, which fields must update Cloudflare? Can an application change exposure mode, zone, hostname, or tunnel with no interruption?
- **Ans** User can edit at any point. If user updates hostname, then DNS entry should be deleted and recreated as Cloudflare does not allow updates. App need not to be deleted. Verify How cloudflare handles such updates and implement accordingly.
- **Q048.** Should Delete mean remove from inventory, unpublish with owned-resource cleanup, or both as separate actions? How should shared DNS, ingress rules, routes, and Access policies be protected?
- **Ans** If user is delete an app entirely, then all associated details such as Access app, hostname, tunnels and DNS should be deleted. If the app uses custom policy, that should also be deleted. 
- **Q049.** How do we identify which remote resources CloudGate owns and can safely clean up? Do you need an operator repair workflow for records created by earlier versions?
- **Ans** There is no earlier version
- **Q050.** Which tunnel operations are in scope: creation, rename, connector installation, token retrieval or rotation, ingress editing, private route editing, and deletion? Who can perform each?
- **Ans** Everything. Only local admin can make changes
- **Q051.** How should tunnel and connector health be displayed when connections are degraded or data is missing? Does application count mean ingress hostnames, local apps, or actively routed services?
- **Ans** It should show in app screen. App count is based on local data stored in local db as App is not exactly what cloudflare treats as app. The App in cloudgate consist of properties including but not limited to Origin, Hostnames, tunnels. DNS ids, Policy Ids etch
- **Q052.** Who manages cloudflared installation and upgrades? Which connector platforms, route-overlap rules, routing networks, and multi-connector designs do we support?
- **Ans** Local admin and is not in scope of cloudgate

## Access policies, Gateway rules, lists, and devices

- **Q053.** Should reusable Access policies be managed independently, managed through an application, or both? How are multiple policies ordered, and what should happen to attached apps when a policy changes or is removed?
- - **Ans** Both (from app as well as independently).
- **Q054.** Which Access decisions, selectors, identity providers, posture checks, approval rules, and session controls must the UI support? What must survive editing a provider-created policy that uses unsupported fields?
- **Ans** Everything. There is a wirefilter util js that handles decoding the access decisions. The access decision currently supports identiy provider
- **Q055.** Should CloudGate support editing, reordering, disabling, cloning, or reviewing Gateway rules? How should precedence and conflicting changes be handled?
- **Ans** Yes. Conflict is not expected
- **Q056.** What do traffic and identity conditions mean when either is empty? Which broad-match actions require explicit confirmation or validation before submission?
- **Ans** It should not allow either to be empty. 
- **Q057.** How much expression syntax must be supported? For expressions the builder cannot represent, should we show a read-only expression, provide an advanced editor, or block edits?
- **Ans** Everything. There is a wirefilter util js that handles decoding the expression. An convertion from UI to wirefilter format need to be implemented.
- **Q058.** Who owns reusable lists and which types or bulk import formats are required? What should happen when changing or deleting a list that existing policies reference?
- **Ans** Reusable lists does not support bulk import. When implemented it should only support CSV.
- **Q059.** Which device views and actions should exist beyond inventory? Are posture editing, profile assignment, registration revocation, or device grouping in scope?
- **Ans** Yes. Cloudgate should allow these actions but not immediately. This is part of product backlog
- **Q060.** What qualifies a device as online, inactive, or unknown? Should operators see user identifiers, host metadata, last seen, or device details across all users?
- **Ans** The data is retrieved from cloudflare. Identify what parameter best describes status of device

## R2 storage

- **Q061.** Is the R2 UI intended for browsing and occasional administration, daily file management, or automated integration? Which bucket operations must be supported?
- **Ans** There is no automated integration. User should be able to upload/edit or delete files
- **Q062.** Should buckets and objects be private by default in CloudGate's workflow? When may an operator expose a development or custom domain, copy a public URL, or generate time-limited access?
- **Ans** Only cloudflare admin is accessing the system. It is in faith that only super admin access the app.
- **Q063.** What object sizes and file types matter? Are progress, cancel, resume, multipart uploads, checksums, and stream downloads required?
- **Ans** Progress, cancel, multipart upload, and stream download should be supported if feasible
- **Q064.** How should we handle duplicate keys, existing objects, folder markers, Unicode keys, repeated slashes, and an object that shares its name with a folder?
- **Ans** It should not allow duplicate keys, or names
- **Q065.** Which metadata should be displayed or editable, including content type, size, timestamps, cache behavior, and storage class?
- **Ans** Disply everything. Only allow what is editable as per Cloudflare Docs
- **Q066.** Which previews are expected, and how should we handle untrusted content, large previews, and files that cannot be previewed?
- **Ans** If its untrusted content or cannot be previewed show error message explaining the reason. 
- **Q067.** Can a non-empty bucket or folder be deleted? Should it be blocked, require a separate bulk delete, or support a recovery window?
- **Ans** It should be blocked. Only support deletion of empty folders

## Logs, jobs, notifications, and dashboard

- **Q068.** Should Logs show Cloudflare DNS/network/HTTP activity, CloudGate administrative audit events, or both in separate views? Which source should each view query?
- **Ans** Only show Cloudfalre DNS/network/HTTP activities.
- **Q069.** Which fields, filters, time ranges, grouping, and exports are needed? Who may view or export personal identifiers, URLs, DLP details, and AI-related payload fields?
- **Ans** Client has no specific requirement. The only requirement is It should have a dashboard of top DNS accesed, Number of blocked queries and unique hosts access by users. Added advantage is filter by Status (Allowed, Blocked, Overridden), User, and date range and group by Hostname/domain name
- **Q070.** Do we need persistent traffic logs at all? If so, how long should each category be kept, what should be redacted or dropped, and who can purge or export it?
- **Ans** Logs should be kept for a year.
- **Q071.** Which time zone governs job scheduling and which time zone should displays and exports use? Do existing deployments rely on the current default import time?
- **Ans** Indian Standard Time (IST)
- **Q072.** How far should log collection backfill after downtime? Do we need manual ranges, incremental checkpoints, deduplication, or a way to resume a failed run?
- **Ans** It should try to fetch data from last fetched date If it failes, it can skip the failed run.
- **Q073.** If one log category fails while others succeed, what should the job status be? Who should be notified, and what retry, pause, or operator controls are needed?
- **Ans** It should retry the failed job in next run. If that also failes, then can skip the instance. Email notification and telegram notification should be available (Add Telegram API Key as well as part of Setup)
- **Q074.** Are notifications global, per user, or both? Does marking one read affect everyone? Which events need history, preferences, email delivery, or acknowledgement?
- **Ans** There is only one user. Add an entry for jobs and status
- **Q075.** Which dashboard counts and metrics are authoritative, and how fresh must they be? How should missing, stale, unsupported, and zero values look?
- **Ans** Explain what you are asking
- **Q076.** Should telemetry describe the host, the container, or a remote machine? Are weather, external geolocation, and host network addresses desired or configurable?
- **Ans** Yes

## UI, API, and compatibility

- **Q077.** Which screenshots, design artifacts, or deployed screens best represent the UI to preserve? Is visual consistency judged by tokens and components, exact screen layouts, or both?
- **Ans** There is no design artifacts at this point. deployed screens best represent th UI to preserve.
- **Q078.** What mobile and browser support do you expect? Which keyboard, screen-reader, contrast, reduced-motion, locale, and date/time requirements should we test?
- **Ans** User will be accessing in Firefox, Edge and Chrome. Firefox being the primary browser
- **Q079.** How should loading, empty results, stale data, partial failures, and failed saves be presented consistently? Which actions need undo, confirmation, or an explicit summary of their effect?
- **Ans** Apply best practice
- **Q080.** Who consumes the API today besides the browser? Are there integrations, scripts, URL bookmarks, or response shapes we must preserve?
- **Ans** Only Cloudgate consumes the API. 
- **Q081.** Should the API remain browser-internal or have a supported public contract? If public, what versioning, documentation, client auth, pagination, and compatibility commitments apply?
- **Ans** It should be internal
- **Q082.** Are the legacy Next API handlers, standalone Nest bootstrap, root Wirefilter script, or partial import module consumed by another workflow?
- **Ans** No
- **Q083.** Which terms are product language we should keep consistent, particularly for public and protected applications, users versus members, Logs, and the project name?
- **Ans** Need more clarity on question

## Persistence, releases, and verification

- **Q084.** Which database and application versions are deployed today? Were those databases created by the initializer, Prisma migration, schema push, or manual changes?
- **Ans** No live app available yet
- **Q085.** Can SQLite remain the production store through the expected data volume and concurrency? Which fields need migration compatibility even if current representations change?
- **Ans** Yes
- **Q086.** What must backups cover across SQLite, uploads, secret material, and Cloudflare configuration? What data loss and recovery times are acceptable?
- **Ans** Not decided. Advice your recommendation
- **Q087.** How are production migrations approved and run? How much downtime is allowed, and what is the rollback procedure if a migration changes data?
- **Ans** This is an internal application and used and maintined by same person
- **Q088.** Which delivery formats are actually used: container image, Compose, portable directory, or source deployment? Who builds, signs, distributes, and deploys them?
- **Ans** Expected is to have Github Actions that builds and creates release and Cloudgate should look for releases in Github reporitory and should allow user to upddate within the app in settings page. Add a Powershell script for first time installation in windows and appropriate script format for linux. It should take the artifacts from release in Github
- **Q089.** Which environments and sanitized fixtures are available for testing? Is there a dedicated Cloudflare account or zone for tests, and which remote mutations may run there?
- **Ans** Yes.The testing however will be done manually by human. You should not delete or update any settings in Cloudlfare at any point
- **Q090.** What automated and manual checks should be required for release? Which existing operator workflows should become acceptance tests first?
- **Ans** Github Actions are preferred. YAML files need to be created for this
- **Q091.** Where should production errors, alerts, and audit events go? Who owns incident response and the decision to roll back?
- **Ans** There is not such thing planned as this is at this point a personal project. But happy to get your recommendation
- **Q092.** What release cadence and versioning rules do you follow? How should the root changelog and memory-bank changelog be kept in sync?
- **Ans** No practice at this point. Advice your recommendation.
- **Q093.** When a defect changes an established workflow, what preference governs delivery: preserve compatibility, make a coordinated migration, or ship a breaking change with explicit release notes?
- **Ans** If there are any defects. It should not ship.
