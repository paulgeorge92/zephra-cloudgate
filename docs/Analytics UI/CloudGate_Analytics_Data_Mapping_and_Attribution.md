# CloudGate | Analytics data mapping and attribution

**Revision:** 1.0 · 17 December 2026  
**Status:** Requirements for assessment and planning; implementation not authorized  
**Audience:** Codex, CloudGate analytics/UI implementation agent  
**Companion:** `CloudGate_Analytics_UI_Implementation.md`  
**Evidence:** `architecture.md`, `datamodel.md`, `design.md` (already available in the existing repository/context)

## 0. Mandatory approval gate and ownership

Read `START_HERE.md`, the UI specification and this document in full. The current UI assignment is Gate U0 only. The Log Explorer migration and Background Analytics Engine have been assigned separately. Do not restart, duplicate, or interfere with them. Existing approvals for those workstreams are not approval for this one.

This document refines their intended mapping contracts using the supplied implementation snapshots. It supersedes earlier generic recommendations to introduce a duplicate service/user master or hardcode service identities. It does not authorize changes to those workstreams. Inspect the actual engine and schema, identify gaps, recommend the smallest necessary changes, and identify which workstream owns each change. Backend attribution changes, schema changes, new ingestion fields and historical rebuilds require explicit approval and coordination. Do not implement backend functionality in the frontend as a workaround.

Before approval, perform read-only inspection only. Do not create code, prototypes, migrations, test fixtures, configuration changes, dependencies, database writes, jobs, provider calls using live credentials, deployments or commits. Do not delegate changes. Use documented schemas, static code, existing sanitized fixtures and authorized read-only metadata. If actual private logs are required to validate a mapping, describe the required bounded read-only test and seek separate authorization. No real family activity in the prototype.

## 1. Evidence, assumptions and authoritative sources

The supplied architecture/design documents are headed 28 November 2026; the data model describes later December migrations and ingestion changes. They are useful snapshots, not proof of the current working tree. Inspect current `prisma/schema.prisma`, committed migrations, initializer, generated model contracts, services, controllers, tests and pending diffs. Some snapshot statements predate the Log Explorer changes. Resolve discrepancies using actual repository evidence and report them; do not infer which workstream is complete.

| Source | Documented fact | Required implication |
|---|---|---|
| architecture §§2–7 | Next.js App Router, NestJS, Prisma 7/better-sqlite3, SQLite; central Cloudflare adapter and browser API client; `/api/v1` same-origin | Reuse current deployment, auth and typed interfaces. Verify installed versions, not guessed versions. |
| architecture §§6, 8 | `logs` and `cron` modules already import Explorer data, track coverage/leases and refresh rankings | Reuse finalized ingestion and scheduler; do not create parallel importer/cron. |
| datamodel §3 `Application` | Stable local `id`, nullable unique `accessAppId`, `name`, `logoUrl`, JSON-array `publicUrl`, `destinationType`, `destinationUrl`, `exposureType`, legacy scalar/array `tunnelId` and `dnsRecordId` | Primary reference for self-hosted services; no duplicate service catalogue. |
| datamodel §5 reconciliation | Import groups ingress by origin, matches exact CNAME/ingress and Access IDs/hostnames, preserves local presentation; shared/adopted hostnames can exist | Reuse verified mappings; do not assume every hostname/origin uniquely identifies a service. |
| datamodel §3 `User` | `id`, normalized unique `email`, `name`, `role`, `cloudflareId` (account-member identifier) | Resolve display names by normalized email; never assume member ID equals Gateway user ID. |
| datamodel §§3,5 | `CloudflareDNSLog`, `CloudflareNetworkLog`, `CloudflareHTTPLog`, `CloudflareNetworkSession`; source/account timestamps, session correlation, verified facts and coverage | Read existing persisted fields; reuse verified session selection and account/coverage rules. |
| design §§3–6 | `/applications/[id]`, `/firewall/[id]`, `/logs`, central `src/lib/api.ts`, shared `RequestResponse<T>`, current sidebar | Preserve actual routes and use existing module navigation/drill-downs. |

Cloudflare source field names below are documented logical names from the migration specification, not assumed Prisma property names. U0 must supply exact field/property/SQL-column mappings and types. Verify actual dataset availability and persisted fields; do not silently add optional fields. The authoritative schema for existing implementation is the repository; official Cloudflare documentation defines provider semantics. This specification defines required product behavior.

## 2. Distinguish identities and classification axes

There are two application namespaces and multiple independent dimensions. Never use one ID as a substitute for another.

| Dimension | Canonical identity | Source |
|---|---|---|
| CloudGate managed service | account scope + existing `Application.id` | Local Application projection |
| Cloudflare Access application | provider Access app ID | `Application.accessAppId`; Access metadata |
| Access audience | provider `aud` | verified Access application metadata; HTTP `PrivateAppAUD` |
| Internet application | provider Gateway application classification ID | DNS/Network/HTTP classification arrays and Gateway reference catalogue |
| User | validated Gateway identity or explicit fallback key | Log `UserID`, `Email`, verified identity links |
| Local user presentation | `User.id` and normalized email lookup | Existing User projection |
| Device | validated provider device identity | Log `DeviceID`, device reference metadata |
| Network route | documented Gateway on-/off-ramp values | Network/session routing fields |
| Firewall policy | Gateway rule ID + source layer | DNS/Network/HTTP policy fields |
| Egress policy | egress rule ID | Session egress fields |

Service identity and network route are independent. A family member can access a Zephra service via a public hostname and still generate Gateway-observed service traffic routed as internet. Do not call this external public visitor traffic. Access seats, a local `User.role`, and application `exposureType` do not establish traffic coverage or active WARP usage. Unknown identity does not imply public visitor.

Use separate key namespaces and explicit unknown/ambiguous buckets, not a common empty identifier. Do not combine internet app and managed service rank tables into a single additive total unless the engine provides a verified mutually exclusive classification.

## 3. Existing Application model as the service reference

Use the existing `Application` table; do not create another editable application or service catalogue. Do not hardcode Memora, Zephra Movies, Zephra Files, CloudGate, or other names, hostnames, IPs, ports or icons. They are examples only. Discover all configured records, including newly added ones, through the existing application service or a lightweight internal repository projection. Do not use a read path that performs origin health checks just to load analytics metadata. Do not expose private origins or access configuration unnecessarily to the browser.

| Existing field | Mapping and purpose | Guardrails |
|---|---|---|
| `id` | Stable key for managed service aggregates, API and route | Do not use name, hostname, Access ID or tunnel ID as substitute; verify account scope and continuity during reconciliation. |
| `name` | Current user-facing application name | Resolve at API read, not repeated across every aggregate row. |
| `logoUrl` | Existing approved application logo | Reuse safe existing rendering/fallback; no fetching arbitrary origins or new logo generation. |
| `publicUrl` | All configured public hostname aliases | Existing field is JSON-encoded string array; use current normalization utilities; validate legacy shapes. |
| `destinationType` | URI, IP or imported CIDR | Parse according to documented type and actual value. |
| `destinationUrl` | Private hostname, exact IP/port or origin metadata | Origin may not be client-observed destination; use only proven observed alias, never assume edge IP equals origin. |
| `accessAppId` | Resolve verified Access `aud` | Not equal to `PrivateAppAUD` by default. |
| `exposureType` | LOCAL, PUBLIC, PUBLIC_WITH_ACCESS, WARP | Descriptive configuration only, not route or coverage evidence. |
| `tunnelId`, `dnsRecordId` | Supporting provider resource references | May be scalar or JSON array; normalize. Tunnel ID alone is never a service match. |
| `sharedPublicHostnames` | Detect adopted/shared routes | Explicitly account for duplicate or shared assignments. |
| `managedResources` | Provider resource ownership context | Not a traffic attribution key by itself. |
| `nameManagedLocally`, `logoManagedLocally` | Preserve owner-controlled presentation | Respect existing reconciliation behavior. |
| `createdAt`, `updatedAt`, unpublished hostname metadata | Support lifecycle and provenance | Current timestamps do not prove historical validity of every hostname. |

### 3.1 Normalization and verified candidate mappings

Construct an account-scoped lookup snapshot, preferably from existing normalized Application read helpers. It must be deterministic and immutable for a given build revision. For each source mapping retain application ID, mapping type, normalized key, source/provenance, known validity interval, confidence and mapping version. If the engine already has an equivalent structure, reuse it. Persistent historical mapping metadata may be needed, but it is derived metadata, not a second application directory.

- Public hostname: parse absolute URLs safely; preserve host, explicit port and approved path scope if present; normalize case, trailing dot, IDNA and IPv6 via existing safe parsers. Reject malformed inputs. Do not confuse path or query with hostname. Do not use substring matching or last-two-label guesses. Default to exact FQDN. Wildcards only when explicitly configured, label-boundary-safe and validated against actual Cloudflare matching semantics.
- Private destination: parse URI host/port, literal IP and IPv6; infer default HTTP/HTTPS ports only for a known scheme, never assume a port for a bare IP. Use exact IP + port + protocol/virtual-network context when necessary for uniqueness. Do not infer private address from public origin translation or arbitrary DNS resolution. A URI origin like `localhost:2283` inside a tunnel is not automatically a WARP client destination.
- CIDR: network-level destination metadata only unless a separately verified service-specific mapping identifies an exact host/port. Do not classify a subnet as an individual application by default.
- Path: use only explicit application path scopes actually represented in configuration and observable in sanitized HTTP events. Multiple services sharing hostname, different paths or multiplexed sessions may be ambiguous. No assumption that a session's full bytes belong to the path of its first request.
- Access audience: batch-read or reuse cached provider Access metadata through `CloudflareService`; map exact `(account, aud)` to verified Access app ID, then `Application.accessAppId` to local ID. Validate uniqueness and provenance. No per-log API requests; never activate new API permissions or endpoints without approval.
- Tunnel/DNS/private route context: use verified existing metadata only for supporting/disambiguating evidence. No attribution based solely on a common tunnel, edge IP, CNAME target or source address. Do not require new remote mutations.

## 4. Source-to-attribution contract

| Dataset / local model | Source fields | Use | Limitation |
|---|---|---|---|
| DNS / `CloudflareDNSLog` | `QueryName`, `QueryID`, `Datetime`, `UserID`, `Email`, `DeviceID`, `ResolverDecision`, `PolicyID`, application/category IDs, `ResolvedIPs` | Exact configured hostname query counts and recorded block counts; domain/app/category incidence | DNS resolution does not prove access; IP/time matching is heuristic and cannot assign session bytes. |
| Network / `CloudflareNetworkLog` | `SessionID`, `Datetime`, `SNI`, `DestinationIP`, `DestinationPort`, `TransportProtocol`, `DetectedProtocol`, `ApplicationIDs`, `CategoryIDs`, `Action`, `PolicyID`, identity fields | Network event attribution; candidate evidence for session; per-layer blocks | Many network events per session; no bytes from this table; destination may be overridden. |
| HTTP / `CloudflareHTTPLog` | `SessionID`, `RequestID`, `Datetime`, `HTTPHost`, sanitized `URL`, `PrivateAppAUD`, `ApplicationIDs`, `CategoryIDs`, `DestinationIP`, `Action`, `PolicyID`, identity fields | Explicit audience/host evidence; HTTP event counts; internet app classification | `DestinationPort` optional in migration; do not assume available; HTTPHost can be SNI in some cases; no request-level byte allocation. |
| Session / `CloudflareNetworkSession` | `SessionID`, `SessionStartTime`, `SessionEndTime`, `ResolvedFQDN`, `SNI`, `OriginIP`, `OriginPort`, `Protocol`, `DetectedProtocol`, `Offramp`, `OnrampType`, `DestinationTunnelID`, `BytesReceived`, `BytesSent`, identity fields, diagnostics | Authoritative observed byte totals and completed-session counts; service/route evidence | Check actual stored fact grain, direction, completeness, valid end time and source coverage. VirtualNetworkID may not be retained. |

Documented local fields include `query_id` (DNS), `session_id` (Network/HTTP), `request_id` (HTTP), `sourceAccountId` and `eventTimeMs` on the original traffic tables. The snapshot does not enumerate every session column; inspect Prisma and the existing session read implementation rather than inventing column names. Legacy DNS with unset account ownership must not be silently attached to the active account. Use only verified account-bound rows for exact correlation and totals.

## 5. Session classification and attribution algorithm

The background engine, not the Analytics UI, executes this logic after validated ingestion. Reuse the existing verified canonical session fact selection. Verify account + native SessionID grain, duplicate/update semantics and handling of ambiguous facts. Do not create another independent fact selection algorithm unless required and approved. Do not deduplicate Gateway network or HTTP event rows solely by session ID.

### 5.1 Candidate evaluation

1. Load the verified mapping snapshot for the relevant event interval and the eligible canonical session facts. Select correlated Network/HTTP events via a validated nonempty session ID, same account and compatible time/identity context. Reject incompatible evidence, even if session IDs appear equal. Correlation can cross reporting day boundaries; do not restrict to same-day events.
2. Collect credible service candidates from validated private application audience, observed exact hostname, explicit path-scoped match where safe, and uniquely identifying observed IP/port. Compare network/session context where it is known to refer to the same destination. Direct session hostname evidence can work without HTTP or Network matches. A missing audience is not a failed match. A general DNS query cannot prove this session belongs to the service.
3. Evaluate uniqueness and consistency of all credible evidence. Suggested order of strength: verified AUD, exact hostname, explicit path with exclusive session evidence, unique IP/port with applicable protocol/network context. Tunnel context may narrow an already valid candidate but cannot independently identify an application. Do not let a lower-quality generic match override a reliable specific one; do not ignore a genuine conflict between two credible service matches.
4. If exactly one service is supported and evidence is compatible, assign the entire eligible canonical session fact to that `Application.id` once. If competing service identities remain, assign `ambiguous_service`. If there is no matching service and the evidence positively supports external/internet destination outside the known service mappings, assign `other_internet` under documented mapping completeness rules. Otherwise assign `unclassified_service` (or an explicit other-private/unknown bucket if required to keep accounting truthful). Do not classify every unmatched connection as internet.
5. Separately compute network route from documented routing fields. Keep private/internet/other/unknown route independent of service identity. Separate app-taxonomy attribution is also independent (see §7). Preserve classification reason, mapping revision, and evidence type in the derived contract. Do not store sensitive full URLs in derived facts.
6. Attribute measured bytes to exactly one service bucket for an exclusive composition. An identified session may contain more than one HTTP request; never multiply its bytes by the number of requests, application labels, categories or joined rows. If distinct services share a connection and no measured per-service byte split is available, keep bytes ambiguous; do not divide by event counts, durations or guessed weights. Never use network/HTTP/DNS event counts to estimate bytes.

Illustrative pseudocode, not approved source code:

```text
for each canonical eligible session in affected scope:
    related = validatedRelatedNetworkAndHttp(session, account)
    candidates = collectVerifiedServiceEvidence(session, related, mappingSnapshot)
    serviceDecision = resolveExclusiveService(candidates, destinationEvidence)
    routeDecision = classifyDocumentedRoute(session)
    internetAppDecision = resolveExclusiveGatewayApp(related)
    recordDerivedDecisionAtVerifiedFactGrain(serviceDecision, routeDecision,
                                          internetAppDecision, mappingVersion)
    aggregateKnownBytesOnceBySessionEnd(serviceDecision, session)
```

### 5.2 Event counts are separate measures

Attribute DNS query events to a configured service only via an applicable verified hostname match. Attribute HTTP/Network events from their own observed identity evidence; use validated session links as supporting context only when not conflicting. A blocked event may not have a successful session. Keep DNS, Network, HTTP and completed-session counts separate, with their own eligibility and unique event grain. Do not describe their sum as unique app visits, file transfers, streams or photo uploads. Do not count a session's full bandwidth as evidence of individual HTTP resource consumption.

### 5.3 Worked example (all data synthetic)

| Fact | Evidence | Bytes received | Bytes sent | Expected decision |
|---|---|---:|---:|---|
| A | unique `movies.example.com`, same-session HTTP events x12 | 500,000,000 | 5,000,000 | existing Movies application ID; 505 MB once |
| B | exact verified private origin `192.0.2.10:2283` | 25,000,000 | 200,000,000 | existing photo app ID; 225 MB once |
| C | same tunnel as A/B, no destination identity | 10,000,000 | 1,000,000 | unclassified, 11 MB |
| D | related events credibly identify two different services | 30,000,000 | 2,000,000 | ambiguous, 32 MB |
| E | unique verified external destination, no configured service | 50,000,000 | 2,000,000 | other internet, 52 MB |

For these complete facts, total = 825 MB; known managed services = 730 MB; unclassified = 11 MB; ambiguous = 32 MB; other internet = 52 MB. Use integer bytes in persistence and arithmetic; decimal MB/GB (1 MB = 1,000,000 bytes) here is presentation only. No hardcoded values in production. A public hostname can be assigned to a managed service and an internet route independently.

## 6. Mapping lifecycle, history and reconciliation

Reuse the existing application import/reconciliation flow and stable local IDs. Automatic mapping is preferred; a manual mapping editor is NOT required in the initial UI scope. If live evidence demonstrates unresolvable gaps, propose a minimal owner-approved mapping override mechanism separately with collision validation, audit trail and a rebuild preview. Do not automatically create Application records from unmatched traffic.

| Operation | Expected mapping behavior |
|---|---|
| Add Application | Derive mappings from committed successful configuration; publish new mapping revision. |
| Update hostname/origin/Access link | Update only after successful local/provider orchestration; retire superseded mappings; detect shared aliases and conflict. |
| Update name/logo | Resolve current presentation at API read; no historical analytics rebuild for label-only change. |
| Import Cloudflare metadata | Reuse existing reconciliation and local ownership rules; update from verified complete metadata, not partial failure. |
| Application deletion | Retire mapping; retain historical analytical key, name fallback and permitted minimal metadata until retention expires. No cascade deletion of historic bytes. |
| Provider metadata unavailable | Retain last verified snapshot with freshness/coverage indication; do not mark every missing app deleted. |
| Newly imported/late logs | Use valid mapping for event time; dirty affected event and session-end partitions. |
| Corrected mapping | Rebuild explicitly affected retained partitions if prior attribution is now wrong; avoid nightly full-history rebuild. |

Historical mapping validity must be evidenced. On first deployment, current configuration is not proof that the same destination belonged to the app months ago. Use existing historical evidence when available. For unknown historical periods, keep unattributed or propose a clearly labeled current-mapping backfill for owner approval; do not retroactively reassign a recycled hostname/IP to its newest owner. Distinguish correcting wrong historical evidence from a real future configuration change. Preserve verified old mappings for late arrivals and deleted/reconciled IDs. If duplicate Application records are consolidated, do not merge historical attribution without verified identity continuity.

Mapping changes and analytical publication must be consistent. Reuse the engine's dirty-partition/revision/checkpoint mechanism. A changed mapping can alter a session whose end date differs from the related event date. Rebuild both affected old/new partitions when needed, transactionally publish, and retain last coherent revision if processing fails. No production analytics recompute from a UI GET request.

## 7. Internet application and category identification

Gateway app taxonomy is separate from `Application`. Use the existing Gateway app-type/application reference metadata or shared `CloudflareService` adapter. Preserve documented provider ID types and historical labels, with fallback ID when unresolved. Do not try to match Netflix/YouTube names to local app names. DNS `QueryApplicationIDs` and HTTP/Network `ApplicationIDs` can be multi-label. Deduplicate IDs within a single event, then count per-app incidence; multiple apps/categories can be credited for event incidence but the result is not an exclusive total. Keep the dataset discriminator and per-source counts.

For attributed internet application bandwidth, reduce credible validated correlated Network/HTTP classification IDs to one decision at canonical session grain. If exactly one credible app remains, assign bytes once. If none, unclassified; if conflicting, ambiguous. Generic CDN/infrastructure labels may be handled by a documented, validated taxonomy rule approved during planning, never by a guessed priority or hardcoded application list. Do not allocate bytes from DNS inference or distribute by request frequency. Show classified-byte coverage and unmatched/ambiguous buckets. For Internet Activity exclude verified managed-service traffic only using the approved exclusive service dimension; retain distinct route views. Verify engine grain supports that filter, rather than subtracting unrelated top-N values.

Categories use existing metadata, preserve ID/name fallback and source. DNS observed categories, matched policy categories and threat categories are not interchangeable. Use bars/incidences for overlapping categories. Do not invent primary categories just to obtain a pie chart. Show denominator and unknown labels.

## 8. User mapping and display contract (owner decision)

The owner specifically requires: **if a recorded email matches an existing `User.email`, display `User.name` when nonblank; otherwise display the recorded email.** Use the same rule everywhere in Analytics and related authorized log presentations. Existing `User.email` is normalized and unique; verify current schema and the repository's normalization convention.

### 8.1 Identity versus display

A display name is not an identity key. Group by verified stable Gateway identity scoped to account, using the engine's existing canonical key contract. `User.cloudflareId` is documented as an account-member ID and must not be assumed equal to Gateway `UserID`. Verify provider identity links if needed. If no valid provider ID exists but a recorded email is present, use the existing explicit email-based fallback identity (namespaced/account-scoped). Merge ID and email fallback facts only when verified identity continuity and time scope support it; never merge distinct provider IDs just because they share a current label/email. Preserve unknown keys and disclose unresolved identities. Member totals and exact distinct counts must use canonical keys, not display labels or summed daily distinct counts.

### 8.2 Display resolution algorithm

1. Preserve recorded email and any canonical user key separately. Normalize email by trim + case-insensitive matching, using existing normalized lookup conventions. Do not strip plus tags, dots, or change domains; do not guess an email from an IP or device. Do not expose emails outside authorized scope.
2. For a valid nonblank recorded email, find the unique matching `User.email` via a batched lookup. If a nonblank trimmed `User.name` exists, return it as `displayName`. If no row or name is missing/blank, return recorded email (safely trimmed). If an unexpected duplicate/ambiguous lookup occurs, fall back to email and report integrity issue rather than choose arbitrarily.
3. If no recorded email, a verified identity reference may supply an email/name using the same rules. Otherwise use `Unknown user` (or a clearly labeled unresolved ID for authorized drill-down). Do not invent a name from a provider ID.
4. Return a stable key and display label separately in the API. Optional secondary email is permitted only in an authorized view and where meaningful. The frontend uses the key for filters/navigation/sorting ties; it does not resolve identities or filter by display text. Two identical names may represent distinct users.

Example logical API presentation, not a mandated DTO:

```text
userKey: <canonical stable identity>
userId: <verified provider ID, if available>
localUserId: <unique matching local User.id, if available>
email: <recorded or verified email, if authorized>
displayName: <name if matched, otherwise email, otherwise Unknown user>
identityStatus: <verified / email-fallback / unresolved / unknown>
```

Examples (synthetic): ` ALEX@example.com ` matches normalized `alex@example.com` with name Alex → Alex; existing name whitespace only → recorded email; `unlisted@example.com` → same email; no email or verified identity → Unknown user. A user renamed in the directory changes presentation without recomputing aggregate bytes; adding a previously unmatched email enables its name on historical read; deleting a local row falls back to recorded email. A changed email does not justify silently relinking old facts. In groups spanning verified email changes, use an authorized deterministic representative current/verified email and retain event-time email for audit; if unclear, keep historical labels/identities distinct.

Resolve labels at the analytics read/API layer with set-based joins or batched unique lookups, not one query per log row. Do not duplicate `User` or persist `User.name` on every aggregate. If existing aggregates lack the recorded email/verified reference necessary for fallback after deletion, propose a minimal identity reference preserving it, not a second user directory. Apply consistently to Overview rankings, Family & Devices, service/application details, policy details, filters, charts, tooltips, authorized exports and log drill-downs. Invalidate label caches when directory metadata changes, without unnecessarily rebuilding facts.

### 8.3 Family population, device identity and access

Only the owner's family uses the organization WARP; not every local `User` row, guest, Cloudflare account member or Access seat represents a WARP family member. Use verified enrolled population where available for denominator; otherwise report observed identities without unsupported `x / y`. An email with no directory match still remains visible in authorized observed-user analytics; do not discard it or automatically declare it a family member. Device IDs and registrations must follow existing provider semantics; display current verified device name, then historical recorded name, then ID or unknown. No observed activity is not offline. Do not infer owner from IP or name. The documented application currently uses guarded local-administrator management APIs; do not invent directory-user login or new role grants. Apply actual authorization server-side and prevent family activity leakage in responses/cache/exports.

## 9. Policy and reference labels

Gateway `PolicyID`/`PolicyName` resolve against Gateway firewall rules, not the Access reusable-policy `/policies` module. Keep historical policy name and action for audit; current name may be a separately labeled presentation field. DNS `ResolverDecision` requires documented normalization; do not treat every non-Allow as block. DNS resolver policies and session egress policies are separate. Preserve unknown IDs and raw supported outcomes. Application and device/tunnel labels use existing providers and historical fallback where allowed; no provider API request per row or UI render.

| Entity | Preferred label | Fallback |
|---|---|---|
| Managed service | `Application.name`, `logoUrl` | retained historical label or verified destination / neutral icon |
| User | unique email-matched `User.name` | recorded email, then verified identity, then Unknown user |
| Device | current verified provider name | recorded device name, ID, Unknown device |
| Internet app/category | verified taxonomy display name | recorded historical name, provider ID, unknown |
| Gateway policy | current name for management; historical name/action for event audit | recorded name or ID |
| Tunnel | verified provider name | recorded ID; not a service identity |

## 10. Aggregate model and UI/API integration

Reuse actual engine structures. Names below are logical responsibilities, not mandated migrations. U0 must inventory existing tables, keys, indexes and DTOs, describe gaps, and justify any proposed additions. Existing Application and User remain authoritative for display. Use a minimal versioned mapping snapshot and derived attribution only if needed for reliable replay, audit and incremental rebuild. Existing verified canonical session fact remains the bandwidth source.

| Logical contract | Required grain / measures |
|---|---|
| Application mapping | account + `Application.id` + type + normalized key + validity/version; provenance and ambiguity status |
| Session attribution | account + verified canonical session fact key; one exclusive service decision, one route, separate internet-app decision; reason/revision |
| Daily service aggregates | account + local reporting date + service key/bucket + canonical user/device; known received/sent byte sums, eligibility/missing counts, verified session count, independent attributable event counts, latest observed timestamp, revision |
| Service route aggregates | grain supporting service and route together only if approved view needs it; exclusive byte/session measures; not duplicate global totals |
| App/category incidence and app bandwidth | separate source label incidence vs exclusive attributed byte measure, as defined by existing engine |
| Identity presence / daily metrics | exact distinct user/device keys, per-source counters, bytes and last observed; email reference for display; unknown bucket |
| Reference mapping/coverage | existing provider metadata and import/analytics revision/coverage state; no new full raw-data copy |

Dates use existing IST reporting timezone, UTC exact timestamps and half-open ranges. Session volume attributed to valid completed session end per engine spec; not instantaneous throughput. For exact rolling windows, use supported boundary strategy, not silently round. Keep integer bytes and precision-safe serialization. Unknown measurement is not zero. Maintain independent direction eligibility and complete/partial/unavailable status. Rank all qualifying aggregate rows after filtering; never persist just top N or rank positions. Do not average daily percentages or sum distinct member counts.

### 10.1 UI-component mapping matrix (minimum required)

| Screen/component | Authoritative source | Filter / display rule |
|---|---|---|
| Overview total/directions | canonical session aggregates | One byte fact once; expose unknown measurement counts/coverage. |
| Overview traffic composition | exclusive service identity buckets | Reconcile measured total including ambiguous/unknown/other-private if present; do not substitute routing breakdown. |
| Internet app ranking | app incidence/attribution aggregates | Metric-specific counts or bytes; unknown coverage; no screen time. |
| Internet domain/HTTP host tables | DNS/HTTP source-specific aggregate | Separate counts; authorized log drill-down. |
| Family/Devices ranking and details | identity-grain aggregates | display `User.name` if email matches, else email; device labels from reference. |
| Cloud Services cards/rankings | daily service aggregate keyed to `Application.id` | Current existing name/logo; distinct observed member/device; session bytes; unknown/ambiguous visible. |
| Service detail | supported service/member/device/time and route grain | Link `/applications/[id]` only if actual app still exists; historical fallback otherwise; link `/logs` with supported filters. |
| Protection and policy | per-source outcome/category/policy aggregates | Independent events; Gateway rule detail `/firewall/[id]` if verified. |
| Diagnostics | eligible measurement/error aggregates | Null eligibility; no average of daily percentiles; historical not live. |
| Briefing | stored evidence-backed observations | No client-side inference or AI integration. |
| Freshness and coverage | Explorer window/checkpoint/import history + engine publication status | Distinguish successful import from published analytics; coverage/revision and partial/stale metadata. |

All DTOs and endpoints must be confirmed from current Nest controllers/services and `server/backend/shared/types.ts`. Reuse the central browser `src/lib/api.ts` and existing `/api/v1` contract; no invented paths, direct browser SQLite/Cloudflare requests or extra authentication flow. Return typed data, stable keys, display labels, units, eligibility/coverage and revision. UI renders engine results; no client-side joins against raw logs. No frontend hardcoded service mappings, user dictionaries, synthetic fallback metrics or raw scans. If a contract is absent, identify owner workstream and propose approved fix or unavailable state.

## 11. U0 evidence and risk requirements

In addition to the UI spec's mandatory plan, provide the following tables in the U0 response:

- **Physical field contract:** provider dataset/field, actual Prisma model/property/SQL column, type/nullability, transformation, historical availability, index, metric dependencies, verified/pending/missing evidence.
- **Reference resolution contract:** existing source/model/service/adapter, lookup key, precedence, normalization, identity namespace, history, expected collision behavior, refresh/failure/cache strategy, proposed gaps. Include explicit Application and User mappings.
- **Attribution capability matrix:** service/session/event classification, supported evidence, account/time/identity checks, current implementation location, unknown/ambiguous rules, data availability, affected aggregate grain, test evidence, owning workstream.
- **UI/API matrix:** every KPI, filter, rank, chart, drill-down, coverage and freshness state, actual route/DTO, supported grain, data contract status. Show whether backend changes are necessary and separate their approval.
- **Lifecycle plan:** add/edit/delete/reconciliation, name-only changes, historical validity, late arrival, rebuild and atomic publication. No invented live traffic results.
- **Risk register:** likelihood, impact, severity, mitigation, validation, residual risk and owner decision for each risk; distinguish static evidence from untested assumptions.

Specific risks to address: scalar/array legacy configuration, shared hostnames/origins, CIDR broad match, tunnel/edge IP false attribution, AUD vs Access app ID, Gateway user vs account-member ID, duplicate names and conflicting identities, reused emails/hostnames over time, missing or optional fields, legacy rows without account, multiple HTTP events per session, session snapshots and late arrivals, incomplete source coverage, route/service overlap, public visitor invisibility, integer overflow, privacy, provider metadata failures, accidental health-check/API storms, aggregate storage/cardinality and concurrent SQLite writes. No material backend or scope change without owner approval.

## 12. Mandatory validation scenarios after approved development

Use synthetic deterministic tests first, then bounded authorized redacted/aggregate-only retained-data validation if approved. Reuse existing test infrastructure; U0 only plans these tests. Never run production rebuild to prove a prototype.

| ID | Scenario | Expected result |
|---|---|---|
| M01 | Application has multiple public hostname aliases | All unique verified aliases resolve to same local ID. |
| M02 | Case/trailing dot/IDNA/URL parsing | Exact normalized host comparison; reject malformed values; no suffix false positives. |
| M03 | Shared public hostname or origin | Ambiguous unless unique valid evidence resolves; no duplicate byte assignment. |
| M04 | IP only vs exact IP+port, IPv6, bare CIDR | No guessed port or subnet-wide attribution; unique verified destination only. |
| M05 | Same tunnel serves multiple apps | Tunnel ID alone produces no service attribution. |
| M06 | Public service traffic through WARP/Internet route | Known service identity independent of route. |
| M07 | Non-WARP anonymous visitor or direct LAN bypass | Not included in Gateway-observed metrics; no fabricated zeros/visitors. |
| M08 | AUD matches actual Access `aud` | Resolve to `accessAppId` then local ID; reject direct false ID equality. |
| M09 | Conflicting AUD/host/IP evidence | Resolve only when justified; genuine conflict ambiguous. |
| M10 | One session with 20 HTTP events, multiple Network decisions | Bytes counted once; independent event counts retained. |
| M11 | Two services or Internet apps on one connection | No full bytes credited to both; ambiguous if no trustworthy exclusive mapping. |
| M12 | Missing SessionID, identity conflict or cross-account match | No false correlation; direct valid evidence handled independently. |
| M13 | DNS query only, no session | Query incidence only, no attributed bytes. |
| M14 | Same session updated, duplicated, late or crossing midnight | Reuse canonical selection; dirty correct partitions; no inflation. |
| M15 | Name/logo changed | Current display refreshed; stable service identity and values unchanged. |
| M16 | Service deleted or hostname reused | Historical identity retained, no automatic reassignment/cascade deletion. |
| M17 | Provider metadata refresh incomplete | Prior verified mappings/coverage retained; no false deletion. |
| M18 | Email match with case/whitespace | Correct `User.name`; no identity merge solely due to label. |
| M19 | No User row or blank name | Recorded email displayed. |
| M20 | Missing email; verified identity or no identity | Verified fallback or Unknown user, never invented identity. |
| M21 | User renamed, added, deleted; duplicate names | Dynamic labels without byte rebuild; stable keys and distinct filters. |
| M22 | Cloudflare account-member ID happens to equal a Gateway string | No unverified ID-based linking. |
| M23 | Different provider identities share email/current display | Keep stable identities separate unless verified continuity. |
| M24 | Guest/Access-only member in directory | No unsupported WARP population denominator. |
| M25 | Optional fields absent, missing bytes or incomplete history | Explicit unsupported/partial/unavailable state, not zero. |
| M26 | Exclusive service composition with unknown/ambiguous buckets | Directional totals reconcile to same eligible canonical facts; no overlap. |
| M27 | Date/user/device filters and 365-day ranking | Correct aggregate grain, all rows ranked before limit, no raw full-history scan. |
| M28 | Corrected mapping and interrupted publish | Previous coherent revision remains until replacement validated. |
| M29 | Unauthorized request or stale identity cache | No exposure of another scope's family data; server enforcement. |
| M30 | New configured application absent from mockup | Automatically appears when attributable; actual name/logo, no code change. |

Final attribution validation report must include scoped date range and source coverage, count of configured services and verified/unresolved mappings, mapping types/collisions, eligible canonical sessions and known/missing byte counts, classified/unclassified/ambiguous bytes by direction, independently reconciled totals, known limitations, and tests/benchmark evidence. Show both exact reconciliations and observed attribution coverage; no arbitrary accuracy percentage claim. A high unknown fraction can be valid and must not be hidden. Use aggregate-only results or redacted samples, not family browsing details, in engineering reports. If validation is blocked, state what is missing and how to obtain evidence with owner approval. Do not make production claims from prototype fixtures.

## 13. References for implementation agent

Read the relevant official provider documentation and verify actual repository contracts at U0. These links are references, not permission to call live APIs or change account settings.

- Gateway DNS schema: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_dns/
- Gateway Network schema: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_network/
- Gateway HTTP schema: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_http/
- Network Session schema: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/zero_trust_network_sessions/
- Log Explorer: https://developers.cloudflare.com/observability/logs/log-explorer/
- Available dataset schema: https://developers.cloudflare.com/api/logs/datasets/methods/available/
- Access apps list/get (audience): https://developers.cloudflare.com/api/zero-trust/access/applications/methods/list/ and https://developers.cloudflare.com/api/zero-trust/access/applications/methods/get/
- Tunnel configuration: https://developers.cloudflare.com/api/tunnels/config/methods/get/
- Gateway app types: https://developers.cloudflare.com/api/zero-trust/gateway/app-types/methods/list/
- Gateway categories: https://developers.cloudflare.com/api/zero-trust/gateway/categories/methods/list/
- Gateway rules: https://developers.cloudflare.com/api/zero-trust/gateway/rules/methods/list/
- Zero Trust users: https://developers.cloudflare.com/api/zero-trust/access/users/methods/list/
- Account members: https://developers.cloudflare.com/api/accounts/members/methods/list/
- Gateway outcomes: https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/
- SQLite query planner: https://www.sqlite.org/queryplanner.html

## 14. Final stop condition

The current assignment is U0 planning. Report exactly how the existing engine can support these rules, which requirements are implemented/pending/missing, and risks and dependencies. Do not silently change the ingestion or engine workstream. Present the plan and stop. The UI prototype and production development each require separate explicit approval, as defined in the UI specification and START_HERE. Do not implement until authorized.
