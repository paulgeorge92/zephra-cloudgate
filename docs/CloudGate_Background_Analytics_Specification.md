# CloudGate | Background analytics engine

**Document type:** Architecture requirements and planning brief for Codex  
**Status:** Proposed design; implementation NOT authorized  
**Audience:** Software architecture and implementation agent  
**Companion specification:** `CloudGate_Log_Explorer_Migration.md`  
**Owner context:** Zephra Cloud, personal and family Zero Trust network

## 0. Mandatory approval gate — read this first

**STOP BEFORE IMPLEMENTATION. Reading this document, being asked to review it, or being given the repository does not authorize development.**

The current assignment is **read-only investigation and implementation planning**. The agent MUST:

1. Read this entire document and the companion migration specification. Review the official references at the end. Inspect the existing repository, schema/migrations, ingestion services, scheduler, API routes, analytics, UI consumers, test infrastructure, deployment conventions and configuration. Inspect safe, redacted samples and read-only schema/statistics if available and authorized. Do not retrieve private log contents or use live credentials unless separately authorized.
2. Identify actual code paths, file names, table names, dependencies, SQLite version, job lifecycle, data contracts, feature gaps and implementation constraints. Distinguish verified findings from assumptions and proposals. If a required artifact or field is unavailable, state that explicitly.
3. Produce a detailed, repository-specific implementation plan including architecture, schema changes, metric definitions, scheduling, failure recovery, performance strategy, security, compatibility, rollout, rollback, testing, risks and mitigations. Follow the mandatory report format in section 20.
4. Present the plan to the owner, explain all decisions requiring confirmation and **WAIT for explicit approval to begin actual development**. Do not treat silence, a request for clarification, agreement with one design decision, or this document as approval of implementation.

**Before explicit owner approval, prohibited actions include:** modifying or generating source/config/test files in the repository; writing migration files; applying schema changes; inserting, updating or deleting database rows; installing or upgrading dependencies; running jobs that write data; changing scheduler settings; changing Cloudflare settings or permissions; starting backfills; deployment; commits, pushes or pull requests. Do not perform builds/tests that create or mutate project artifacts in the planning phase. Read-only commands, static analysis and documentation research are permitted. If a benchmark needs writes or a disposable fixture, propose it for the approved phase rather than running it now. Do not work around this gate by delegating changes to another agent.

The companion migration brief concerns log ingestion; its implementation directive does not override this approval gate for the current assignment. If the ingestion migration is not complete, report dependencies and propose sequencing. Do not automatically implement or redo it. After approval, execute only the approved plan and return for approval if a material scope, cost, architecture, metric definition or retention change is required.

## 1. Context, objective and scope

CloudGate is an existing Next.js/Node-based application running on a Windows home-server environment (Intel N150, 16 GB RAM). Verify the exact current stack and deployment topology in the repository. The existing local SQLite database is the authoritative persistence layer for imported logs and derived analytics. Reuse that database, its migration framework, access layer and existing project conventions. Existing ingestion runs once per day at a configured time and imports the previous 24 hours. Historical retention is one year; preserve the actual existing retention convention and document its exact boundary.

Cloudflare Log Explorer is the ingestion source for four account-level datasets:

| Dataset | Analytical role |
|---|---|
| `gateway_dns` | DNS activity, domains, application/content classification, DNS policies and DNS performance |
| `gateway_network` | Network inspection events, network policies, protocols and destinations |
| `gateway_http` | Web resource activity, HTTP policies, status codes and host classification |
| `zero_trust_network_sessions` | Observed connection facts, bytes, durations, routing and connectivity diagnostics |

Only the owner's family uses the organization's WARP deployment. Some applications are intentionally accessible through public hostnames without WARP. The four datasets represent Gateway-observed traffic, not total home internet traffic and not all visitors to public hostnames. The dashboard must make this scope clear. Unknown identity does not imply an external visitor. Access seat status alone does not prove a user generated Gateway traffic. Public visitor analytics, Access login analytics, GraphQL zone analytics and unrelated data sources are outside this implementation.

Observed Gateway volume was approximately 46,000 records/day across the original three datasets. For planning only, an additional 15,000 sessions/day would yield 61,000 total rows/day, about 22,265,000 raw rows over 365 days. Measure actual per-dataset volumes and cardinalities. Do not treat this example as production telemetry or a guaranteed compression ratio.

### 1.1 Objective

Perform expensive normalization, correlation, classification and aggregation once per affected time partition in a durable background workflow. Store reusable metric values. At dashboard request time, query small analytical tables, merge selected dates and rank dynamically. Support filters without materializing every possible filter combination. Preserve raw records for authorized investigations and exact boundary queries. Keep data correct on retries, late arrival, reclassification and retention cleanup.

### 1.2 In scope for the proposed plan

- Background analytics orchestration, durable work tracking, idempotent partition rebuilding, reference data integration, one-time historical backfill, manual scoped rebuild, and processing health.
- Reusable daily metrics and limited hourly metrics; exact or explicitly approximate aggregation contracts; filtered query service and integration with existing analytics consumers.
- Support the approved family-oriented analytical groups: Overview, Internet Activity, Family & Devices, Cloud Services, Security, and secondary diagnostics/log investigations. The engine supplies these capabilities; do not assume a complete UI redesign is authorized.
- Deterministic observations after a complete import; optional cache only when measured performance warrants it.

### 1.3 Out of scope

No new public-visitor telemetry, real-time traffic dashboards, screen-time estimates, user risk scores, productivity profiling, AI/LLM service, additional infrastructure such as Redis or Kafka, new independent recurring analytics schedule, unrelated application rewrites or changes to Cloudflare billing, logging configuration or credentials. Do not create a new UI screen solely because a metric exists. Preserve the current design system and authorization model. Do not fetch new optional fields without a documented feature need and owner approval if the persistence contract changes.

## 2. Why pre-aggregate instead of persist rankings

A rank is derived from a population, date range, metric and filter set. Rank positions cannot be summed or averaged to recover a valid longer-period rank. A daily top-N list discards entities that may rank highly over a month. Example: app A transfers 5 GB on day 1 and 1 GB on day 2; app B transfers 3 GB on both days; app C transfers 1 GB and 8 GB. Combined totals are C=9 GB, A=B=6 GB. Daily rank positions do not recover these totals.

**Persist additive sufficient statistics and required dimensions, not permanent rank numbers or only top-N rows.** Rank the complete eligible aggregate population for the selected interval, then apply LIMIT. Keep a deterministic secondary sort key for ties. Default UI can use sequential display positions with a stable secondary key; do not imply equal totals are different consumption. If shared ranks are desired, specify DENSE_RANK semantics and how the result limit handles ties before implementation.

| Pattern | Decision |
|---|---|
| Raw GROUP BY and expensive joins on every dashboard load | Avoid for standard dashboards |
| Full historical rebuild every day | Reject |
| Precomputed daily values, rank at request time | Primary design |
| Selected hourly values | For trends/heatmaps and exact-hour queries |
| Monthly or fixed-range rollups | Only after benchmarks show need |
| Result cache for common filters | Optional, not mandatory for first release |
| Raw query for detail or rare unsupported filter | Allowed, bounded, paginated and indexed |

## 3. Architecture and ownership

```mermaid
flowchart TD
    A[Existing daily ingestion scheduler] --> B[Persist validated raw logs and coverage]
    B --> C[Durable dirty partition work]
    C --> D[Single coordinated background analytics worker]
    D --> E[Normalize, correlate, classify]
    E --> F[Build affected daily and selected hourly aggregates]
    F --> G[Validate totals and completeness]
    G --> H[Publish consistent analytics revision]
    H --> I[Generate or refresh observations]
    H --> J[Analytics query API]
    I --> J
    J --> K[Existing dashboard and drill-down consumers]
    B --> L[Existing raw log investigation API]
```

Separate ingestion, preparation, aggregation, publication and query responsibilities in code. Keep reusable metric definitions and outcome mappings in one domain layer; dashboard components must not duplicate these formulas. Avoid introducing a framework when the existing scheduler/worker can satisfy the contract. Plan the exact boundary between services/modules and how background work is executed outside the web request lifecycle, considering the actual SQLite driver and Windows/PM2 deployment. Do not introduce an untracked in-memory fire-and-forget task that disappears on process restart.

## 4. Repository audit and evidence requirements

Before proposing physical implementation, identify:

| Area | Required evidence |
|---|---|
| Existing logs | Actual table/column names, PKs, unique constraints, timestamp types, indexes, source provenance, nullable columns, row grain, retention |
| Source ingestion | Four datasets implemented or pending; existing cron time and timezone; fixed window; overlap, retry, completeness and deduplication behaviour |
| Existing analytics | SQL/query paths, filters, current ranking semantics, API response contracts, slow queries, consumers and regressions to avoid |
| SQLite | Actual runtime/library/driver version, build features, journal mode, transaction API, connection ownership, busy handling, backups, migration conventions |
| Job execution | Which process owns scheduler, PM2 instances, worker lifecycle, restart recovery, existing locks, job status and manual controls |
| Reference data | User/device membership IDs, apps/categories, policies, private application audience, hostnames, IP routes, tunnels, historical mappings |
| Scope | Existing screens and roles; what is already implemented; what requires new UI, endpoints or fields |
| Volume | If available read-only: daily counts, date coverage, distinct domains/apps/devices, unmatched sessions, null rates and existing database size; otherwise propose a measured audit after approval |

Use sample evidence to verify `SessionID` cardinality, raw decision enumerations, whether session bytes are final totals or cumulative observations, timestamps, field types, historic source semantics and lookup match rates. Do not claim findings about the live account if it was not inspected. If no correct session grain or reliable cross-dataset mapping is established, design a conservative unavailable/unclassified path and identify the approval blocker for affected metrics.

## 5. Source contract and canonical preparation

The companion migration document specifies the field projection and ingestion protocol. This analytics specification consumes the **local persisted records**; normal analytics processing does not call Cloudflare for raw events again. Recovery of missing source records belongs to ingestion. Use existing reference-data synchronization where possible; no redundant Cloudflare API traffic.

### 5.1 Required field mapping

The following groups are official source field names, not assumed local column names. Map actual persisted names and types in the plan. Validate actual Log Explorer schema rather than assuming every published Logpush field is present. Additional names/identifiers already retained for compatibility should continue to work.

| Dataset | Required analytical fields / groups |
|---|---|
| DNS | `Datetime`, `QueryID`, `UserID`, `Email`, `DeviceID`, `DeviceName`, `QueryName`, `QueryApplicationIDs`, `QueryCategoryIDs`, `MatchedCategoryIDs`, `PolicyID`, `PolicyName`, `ResolverDecision`, `QueryType`, `RCode`, `ResponseTimeMs`, `IsResponseCached`, `ResolvedIPs` |
| Network | `Datetime`, `SessionID`, `UserID`, `Email`, `DeviceID`, `DeviceName`, `DestinationIP`, `DestinationPort`, `DestinationIPCountryCode`, `SNI`, `ApplicationIDs`, `CategoryIDs`, `TransportProtocol`, `DetectedProtocol`, `Action`, `PolicyID`, `PolicyName`, `Onramp`, `Offramp` |
| HTTP | `Datetime`, `RequestID`, `SessionID`, `UserID`, `Email`, `DeviceID`, `DeviceName`, `HTTPHost`, sanitized `URL`, `HTTPMethod`, `HTTPStatusCode`, `UserAgent`, `ApplicationIDs`, `CategoryIDs`, `Action`, `PolicyID`, `PolicyName`, `DestinationIP`, `DestinationIPCountryCode`, `PrivateAppAUD`, `Offramp` |
| Session | `SessionID`, `SessionStartTime`, `SessionEndTime`, `UserID`, `Email`, `DeviceID`, `DeviceName`, `BytesSent`, `BytesReceived`, `OriginIP`, `OriginPort`, `ResolvedFQDN`, `SNI`, `Protocol`, `DetectedProtocol`, `OnrampType`, `Offramp`, `DestinationTunnelID`, `DestinationReplicaID`, `EgressRuleID`, `EgressRuleName`, `ConnectionCloseReason`, `ClientTCPHandshakeDurationMs`, `ClientTLSHandshakeDurationMs`, `OriginTLSHandshakeDurationMs`, `OriginTLSCertificateValidationResult`, `RuleEvaluationDurationMs`, plus discovered source timestamp if applicable |

Missing fields must be represented as missing, not false/zero/empty classification. A metric dependent on unavailable fields is unavailable or partial, not fabricated. Optional `InitialCategoryIDs`, `Referer`, `HTTPVersion`, file block fields, `VirtualNetworkID`, data centre fields and TLS versions are not automatically required. If a proposed feature needs them, identify availability, privacy impact, local schema cost and request approval.

### 5.2 Event and identity rules

- Consume only validated, deduplicated raw event facts at the grain established by the ingestion implementation. A DNS query ID or HTTP request ID may not distinguish multiple decision records; verify before using distinct IDs as event counts. Preserve legitimate multiple network policy decisions per session. Keep source provenance and historic coverage.
- Scope all joins and keys to account if supported by the app. Never correlate unrelated account identifiers. A single configured account can be implicit only if repository invariants enforce it.
- Use durable canonical identity keys for known users/devices and an explicit unknown key, not nullable columns inside uniqueness keys. If using sentinels, enforce collision-proof namespaces. Normalize documented ID types; never silently coerce distinct IDs into one numeric ID. Keep user and device independent: a device may be associated with different identities at different times. Preserve event-time attribution; do not retroactively assign all old traffic to its current owner.
- Prefer stable `UserID`; resolve an email fallback only when uniquely supported by historical/verified mappings. Otherwise retain a separate identified-but-unresolved or unknown category. Family membership/registered device counts come from existing reference data, not from event counts. Do not infer a named family member from hostname or IP.
- Preserve raw labels for audit where already stored; use reference tables for display names, including deleted/renamed entities. Unknown application/category IDs should remain inspectable and never disappear from totals.
- Normalize hostnames for ranking (case, trailing dot, IDNA using existing safe conventions). Retain original values in raw records. Distinguish exact FQDN rankings from registrable domain rankings; use a maintained public suffix list for the latter, not last-two-label splitting. Treat IP destinations separately. Root DNS query `.` is valid. Do not expose full sensitive URL parameters in aggregated keys or caches.
- Normalize actions with one shared, documented mapping: DNS `ResolverDecision`, HTTP/Network `Action`. Keep allow, block, override and other/unknown separate; unknown must not be silently mapped to block or allow. Resolver policy and Gateway firewall policy are different; egress rule is different again. Report raw values and unmapped counts for maintenance.
- Normalize arrays by distinct identifiers within the event. Preserve multi-label semantics where appropriate. Never duplicate the source event fact solely to expand arrays.

### 5.3 Session attribution and correlation

Create or derive a canonical session fact at the verified source grain before summing bytes. Use account + verified session identity, preserving start/end timestamps and raw byte values. If the dataset emits updates/snapshots, implement the documented semantics: replace a prior cumulative snapshot only when proven, never blindly sum snapshots. Do not assume `SessionID` is a PK for Network/HTTP events or one final session row without verification.

Correlate Network and HTTP events using nonempty, validated `SessionID` and compatible time/identity/account scope. One session may have zero, one or many events. First reduce matches to one attribution decision per authoritative session fact, then join to the byte fact. Keep unmatched sessions. DNS-to-session matching is heuristic and must not be promoted to confirmed application bandwidth attribution.

Default conservative application attribution rule for approval: collect distinct valid application IDs from eligible correlated Network/HTTP events; if exactly one credible application remains, assign that session's bytes to that application; if none, Unclassified; if more than one, Ambiguous. Do not let a common generic infrastructure label automatically displace a specific app without a documented validated taxonomy rule. Do not allocate bytes by request count. Record attribution reason and rule version. If identity or time conflicts invalidate a match, do not attribute it. Application bandwidth coverage = bytes assigned to one application / eligible session bytes, with unknown and ambiguous bytes shown. An application rank based on bytes is attributed usage, not screen time.

Separate two classification axes:

- **Service identity:** configured Zephra Cloud service, other internet/external destination, or unknown. Match verified private application audience (not presumed app UUID), then exact known hostnames, then uniquely identifying IP+port (and virtual network if needed). Multiple conflicting matches = ambiguous. Hostname suffix rules must use label boundaries and explicit approved wildcards. Tunnel ID alone is not sufficient when multiple apps share it.
- **Network route:** use documented `Offramp`/on-ramp values to classify internet, private routing, other/unknown. Do not infer route solely from a public/private IP. A WARP family member may access Memora via its public hostname; service identity remains Memora even when route is internet. Do not conflate the two axes or double count them in a breakdown.

If attribution changes due to newly arrived Gateway events, reference mapping changes or corrected session records, dirty the affected session-end partition as well as the event partition. Keep an indexed session lookup/dependency mechanism; do not restrict correlation to same-day rows. For session facts updated across a boundary, dirty both old and new date/hour partitions. If scope cannot be determined, mark affected date range for controlled rebuild rather than silently leaving stale aggregates.

## 6. Metric definitions and time semantics

### 6.1 Reporting time

Use original source event timestamps, losslessly stored in UTC. Proposed reporting timezone is Asia/Kolkata; verify existing owner-selected timezone and use it consistently. Daily partitions are reporting-local calendar dates converted to UTC half-open boundaries `[start, end)`. Hour partitions are reporting-local clock-hour intervals represented by UTC start/end (no ambiguous local-only keys). For IST, local midnight is 18:30 UTC on the previous date. If another timezone is configured, use its IANA timezone and daylight-saving-aware calendar boundaries. Do not use SQLite host localtime implicitly.

DNS/Network/HTTP are bucketed by their event timestamp. Session count, bytes and completed-session duration are attributed to `SessionEndTime` for historical usage reports, after verifying valid completed facts. The source ingestion cursor may use a different primary timestamp; keep source cursor and reporting timestamp separate. Do not replace missing session end with ingestion time. Open or invalid sessions must be tracked as unavailable for completed-session measures. A long session's bytes are not apportioned over time without measured interval data. Label charts as completed-session volume rather than instantaneous throughput.

Default latest 24h = latest fully imported and published 24-hour schedule window, not now minus 24h. Preserve exact cron boundaries. Default seven/30/90-day/one-year calendar presets = last N fully covered reporting-local days (use existing UI contract if different and disclose; do not silently switch). Clearly show start/end, timezone, latest successful import, and analytics publication time. If the latest calendar day is partial, exclude it from full-day presets or label partial coverage explicitly. Custom date-only ranges use full local days; custom timestamp intervals use exact boundaries.

For daily aggregates, only fully included dates can be summed. For exact non-midnight ranges, use complete daily buckets for interior days and exact boundary-hour/raw or dedicated bounded aggregates for partial days. Do not round a 02:15 window to midnight or whole hours. Fine-grained rankings by app/domain/etc. cannot be answered from an hourly summary that lacks those dimensions; either use indexed raw/derived facts for boundary fragments or materialize specifically justified hourly dimensions. For any exact rolling range, merge disjoint buckets and boundary fragments, avoiding overlaps. Benchmark this path; if it is slow, propose a targeted rollup or clearly labelled approximate alternative for approval, never silently approximate. A 24-hour default overview can be served by exact stored import-window summaries as an optional targeted optimization, not by summing incompatible day totals.

### 6.2 Metric dictionary (authoritative semantics)

| Metric | Definition / aggregation rule |
|---|---|
| DNS event/query count | Count canonical DNS facts; if actual grain includes multiple decisions, name event count or compute unique queries separately using verified QueryID |
| HTTP event/request count | Count canonical HTTP facts; distinct request count only when supported and labelled |
| Network event count | Count canonical Gateway Network inspection/decision facts; not unique sessions |
| Completed session count | Count authoritative completed session facts once; distinct session metric only if identity contract verified |
| Upload/download bytes | Session `BytesSent` client-to-origin / `BytesReceived` origin-to-client, integer sums over valid known values |
| Total transferred | Sum of both byte directions for complete facts; if one direction missing, expose known subtotal + partial coverage rather than pretending total is exact |
| Active member/device | Distinct known canonical IDs with at least one observed event in requested scope; not online status |
| Unique domain/host/application | Distinct normalized IDs over requested scope, not sum of per-day distinct counts; define source dataset(s) explicitly |
| Blocked events | Count documented block decisions in each Gateway dataset; combined count is events across layers, not unique attempts |
| Block rate | Blocked count / eligible recorded decisions for same dataset and scope; define eligible known outcomes explicitly; exclude unknown and report denominator/unknown count |
| Policy matches | Count recorded events with verified policy ID at dataset grain; no unique traffic claim; unknown/no match bucket |
| Policies without recorded matches | Compare complete covered period to configured policies and effective dates/history if available; new, disabled, deleted and never-observed policies handled explicitly; not proof of redundancy |
| DNS response distribution | Measured `ResponseTimeMs` only, exclude null and invalid negative values; zero only if valid per source semantics |
| DNS cache hit rate | Known true cache flags / count of known eligible flags, not all rows if some flags unavailable |
| DNS result codes | Count actual `RCode` by code; distinguish NXDOMAIN from SERVFAIL/REFUSED; do not infer firewall outcome; avoid generic failure rate unless approved code definition |
| Session duration | End minus start for valid nonnegative completed sessions; measured duration only, not user active time |
| TCP close reasons | Count documented reasons for eligible TCP sessions; classify confirmed errors, normal, timeout and unknown separately; rate denominator known eligible outcomes only |
| TCP/TLS/rule durations | Count and sum valid measured samples per specific field; nonapplicable values excluded |
| HTTP statuses | Count observed applicable Gateway-returned status codes separately from policy actions; 4xx/5xx not automatically origin failure |
| Last observed | MAX observed source event timestamp (for completed-session activity, use end timestamp); never import time |
| Average daily usage | Total / fully covered reporting days; do not treat missing day as zero; clarify partial periods |
| Period-over-period change | Compare equivalent duration, scope, metric definitions and complete coverage; zero baseline => no numeric percentage, show new activity or unavailable |
| Threat-category block | Block event with selected documented security categories; count event once even with multiple threat labels; not proof of compromise |
| Service consumption | Sum bytes of exactly-one-service-attributed sessions; include unknown separately; public visitors excluded |
| Tunnel/replica usage | Session facts grouped by verified connector IDs; not service-level attribution on ID alone |
| Category/application event ranking | Multi-label incidence: one event per distinct assigned label; a record may count in multiple labels; display as matches, not exclusive shares |

Do not add all four event counts and label them as unique requests or visits. Bytes come only from authoritative session facts. If bandwidth is partially measured, retain valid sums and missing counts independently and label any total accordingly. Store counters and bytes as integer values, preserve SQLite 64-bit integer correctness in the runtime, and avoid JavaScript precision loss. Format units only at the presentation layer; use decimal GB or binary GiB consistently. Store durations in a documented common unit (milliseconds or fixed integer microseconds where needed) with conversion tests. Use nullable results for ratios without a valid denominator.

### 6.3 Non-additive metrics

Persist `sum`, `count`, `min`, `max` for duration measurements where meaningful; merge sums and counts, not averages. Persist rate numerator and denominator separately. Recompute distinct counts from identity-bearing aggregate keys or a compact exact presence table; never sum daily active users, devices, domains or apps. Keep identity-bearing facts for filtered active-user/device queries or specify unsupported combinations.

Do not average daily medians or P95 values. Default for diagnostics: exact percentiles from valid measured values via bounded raw query where performance allows; optionally build a mergeable fixed-bin histogram with approved bin edges and store counts by date/dimension/measurement/bin. If using histograms, merge bin counts and report the percentile as an estimate with its bin resolution (never call it exact). Define percentile convention, e.g. nearest-rank P95 = sorted sample at ceil(0.95*N), and test it. Do not assume the SQLite percentile extension is available in the deployed driver. Keep median/P95 unavailable for incomplete historical measurement coverage when an exact full-period value is requested.

## 7. Logical aggregate model and physical schema requirements

The following names are proposed logical relations, not mandatory new physical tables. Reuse equivalent existing tables and normalize dimensions using the project's existing conventions. The plan must provide actual DDL or migration design for review, map each dashboard query to a relation, justify every new table and estimate row growth. Do not create all possible dimension combinations.

### 7.1 Shared conventions

- Each aggregate row belongs to exactly one documented grain. Include account scope if applicable, reporting date (or UTC bucket start for hourly metrics), canonical dimension keys and relevant dataset discriminator. Use non-null canonical keys for unknown/unassigned dimensions. Enforce uniqueness at the grain with a primary key or unique constraint. Use integer surrogate keys for frequently repeated strings if the current schema supports them and the benchmark justifies it.
- Separate additive exclusive breakdowns from multi-label incidence. Never sum a multi-label category/application table to get global event totals. Never sum a global rollup with its underlying user/device rows. Do not combine incompatible metrics into a generic untyped `count` column.
- Use integer counts and byte sums, nullable measurement extrema where no valid samples exist, source/field eligibility metadata, metric definition version and publication/rebuild metadata. Preserve known zeros separately from missing coverage. Check for overflow; do not silently use SQLite REAL to avoid integer overflow for exact byte counts. Specify serialization of 64-bit integers to the client (e.g. decimal strings where numbers exceed safe JS precision).
- Do not persist display rank, formatted GB strings, percentage change, average of averages, or top-N only. Rank and format values after filtering.
- Every aggregate must have a proven rebuild source and retention rule. Any new derived fact table must have a clear cardinality, unique identity and lifecycle; avoid storing a second unbounded full copy of raw JSON or URLs.

### 7.2 Proposed logical relations

| Logical relation | Grain (in addition to account and local date) | Stored measures / purpose |
|---|---|---|
| `analytics_daily_summary` | One daily row, or separate dataset rows | Raw event counts by source and normalized outcomes; eligible/unknown counts; completed session count; byte sums and measured/missing counts; summary only |
| `analytics_hourly_activity` | Hour UTC start, user, device; selected route/service-class dimension only if required | Independent source event counts, block counts, session count, bytes and valid counts; heatmap and hourly overview |
| `analytics_daily_users` | User | Independent per-source counts, completed-session counts, byte sums, block counts, last observed |
| `analytics_daily_devices` | User, device | Same counters at observed identity/device grain; supports member/device filters and exact distinct device count |
| `analytics_daily_applications` | User, device, application | DNS, HTTP and Network label incidences, exclusively attributed session counts and byte sums, per-layer blocked label incidences |
| `analytics_daily_domains` | User, device, domain/host, source or hostname type | DNS queries or HTTP requests by documented host key; per-source block counts; optionally separately defined domain-level session attribution if approved |
| `analytics_daily_services` | User, device, service key | Attributed session counts and bytes; attributable HTTP events, last activity; unknown and ambiguous service bucket |
| `analytics_daily_routes` | User, device, route class | Exclusive network routing breakdown, bytes and sessions; keep service breakdown independent |
| `analytics_daily_categories` | User, device, dataset, category key | Multi-label counts and blocked counts; distinguish observed category from matched policy category when supported |
| `analytics_daily_policies` | User, device, dataset, policy ID, action | Recorded match/decision counts, last observed; egress metrics separate if supported |
| `analytics_daily_destinations` | User, device, dataset, destination key, protocol/port as justified | Event counts, session counts or bytes only for appropriate source; avoid unnecessary IP×port×country×app cube |
| `analytics_daily_diagnostics` | User/device or selected device, diagnostic type, optional destination only when needed | Sample count, duration sum, min/max, eligibility counts, response/close reason counts; optional separate histogram bins |
| `analytics_insights` | Stable rule key, evaluation period/scope, rule version | Observation evidence, metric and baseline, severity, generation/version/status; no unsupported speculation |
| `analytics_job_runs` | Job run ID | Lifecycle, source revision, dates/partitions, counts, timings, sanitized errors and results |
| `analytics_dirty_partitions` | Account, partition key, dependency scope | Monotonic source revision, processed revision, durable state, claim/lease, attempts and safe retry metadata |
| `analytics_coverage` | Dataset, time interval, metric/schema version | Complete/partial/missing status, source availability, imported counts, field coverage and publication revision |

Coverage metadata may reuse existing ingestion job/coverage relations. User and device aggregate relations can be consolidated if the combined grain supports required queries and unknown identities. Do not invent a global application master if the existing one suffices. If a domain table is close to raw cardinality, assess day×domain×identity compression, integer keys, indexes and selective use before accepting it. Avoid a separate category×policy×application×domain cube. Store only observed combinations, not zero-filled cross-products.

### 7.3 Required logical example: application aggregates

Illustrative SQLite DDL for the plan, not a command to run and not a mandated migration. Account scope, names, types and constraints must be adapted to the repository. Use one explicit non-null unknown key strategy, not empty strings without a documented invariant.

```sql
CREATE TABLE analytics_daily_applications (
    account_key TEXT NOT NULL,
    report_date TEXT NOT NULL,
    application_key TEXT NOT NULL,
    user_key TEXT NOT NULL,
    device_key TEXT NOT NULL,
    dns_count INTEGER NOT NULL CHECK (dns_count >= 0),
    http_count INTEGER NOT NULL CHECK (http_count >= 0),
    network_count INTEGER NOT NULL CHECK (network_count >= 0),
    session_count INTEGER NOT NULL CHECK (session_count >= 0),
    download_bytes INTEGER NOT NULL CHECK (download_bytes >= 0),
    upload_bytes INTEGER NOT NULL CHECK (upload_bytes >= 0),
    download_measured_count INTEGER NOT NULL,
    upload_measured_count INTEGER NOT NULL,
    dns_block_count INTEGER NOT NULL,
    http_block_count INTEGER NOT NULL,
    network_block_count INTEGER NOT NULL,
    built_revision INTEGER NOT NULL,
    PRIMARY KEY (account_key, report_date, application_key, user_key, device_key)
);
```

The counters in this example are stored sufficient statistics, not a statement that a source field was available. A separate coverage contract must determine whether zero, partial, unavailable or exact is the correct API value. If needed, add explicit eligible/missing and jointly measured counts; `session_count` and per-direction measured counts are not sufficient to infer both-directions completeness. Plan that distinction explicitly. App event counts may be multi-label; attributed session bytes must be exclusive. Consider separate application incidence and session attribution relations if mixing these grains risks incorrect results.

Example records: Dec 9 / YouTube / member A / phone / 2,400,000,000 download bytes; Dec 10 / YouTube / member A / phone / 1,800,000,000 bytes. The two rows can be summed for a date filter, then grouped by application, user or device. Do not store the rank position.

### 7.4 Indexing and access patterns

Inspect existing raw indexes first. For aggregate queries, use a suitable date-range access path (account + date), and consider alternate compound indexes with frequently selected user/device keys preceding date, e.g. `(account_key,user_key,report_date,application_key)` and `(account_key,device_key,report_date,application_key)` only if actual queries justify them. Raw tables require efficient event/reporting timestamp range filters and session correlation keys. Avoid wrapping indexed raw timestamps in functions in range WHERE predicates; calculate boundaries once. Check `EXPLAIN QUERY PLAN` and actual measurements, not index count. A temporary sort for a small grouped result is acceptable. Extra indexes increase write cost and disk usage; justify each, including existing redundant ones before proposing removal.

## 8. Background job scheduling and durable orchestration

### 8.1 Trigger policy

Retain the existing daily cron schedule; do not assume it runs at 02:00 or introduce a second fixed-time schedule. Ingestion success produces durable analytics work; analytics starts when the relevant raw changes are committed and dependencies/coverage are verified. Use the existing worker/scheduler infrastructure, adapted to ensure restart recovery. Manual ingestion, retry, backfill, corrections and retention changes must use the same dirty-partition mechanism. No synchronous expensive rebuild in an HTTP handler.

Normal trigger sequence:

1. Existing scheduler obtains the ingestion job lease and establishes its fixed previous-24-hour source window.
2. Ingestion fetches, validates, deduplicates and persists each dataset; record committed source coverage and revisions.
3. In the same transaction as relevant raw changes (or an equivalent durable transactional outbox), mark affected reporting partitions dirty. A crash cannot lose the fact that aggregate data is stale. If existing ingestion commits in batches, update dirty state per committed change or use a verified durable pending-import manifest.
4. On successful completion of the scheduled ingestion, enqueue/claim ready partitions. If one dataset fails, retain dirty work for completed data but do not present a combined snapshot as fully complete. Reuse source coverage rather than infer completion from row count.
5. Coordinate one heavy analytics writer at a time. Process dirty partitions in bounded units; use a durable claim and source revision. Rebuild the complete affected partition from authoritative raw facts. Validate and publish transactionally.
6. Generate/reconcile observations from the published data. Update job status, coverage and dashboard freshness metadata; invalidate affected cache keys if a cache is approved.
7. On the next startup or retry, recover abandoned/failed pending jobs and resume. Never call Cloudflare again merely because analytics failed.

### 8.2 State machine

Proposed analytics run states: `queued`, `running`, `succeeded`, `failed_retryable`, `failed_terminal`, `cancelled` (controlled manual cancellation only). Track per-partition status separately: `dirty`, `claimed`, `published`, `retry_required`, `waiting_for_source`. A published partition can become dirty again. Ingestion status is separate. Jobs must record target revision, attempt count, ownership/lease, start/end, last heartbeat and safe error code.

Use persistent database coordination or the existing equivalent reliable cross-process lock. A JavaScript module variable does not protect multiple PM2 instances. Claim atomically; use a lease expiration and fencing token or equivalent generation check to prevent an expired worker from publishing after a new worker takes ownership. Never clear dirty state merely on job start. Check source revision before publishing and mark processed only for the revision actually used. If a newer raw revision arrives during computation, reject stale publication or publish the earlier revision as explicitly stale and retain newer work; recommended default is reject and retry the affected partition. Bound retry attempts and backoff; keep terminal failures visible and manually retriable. Do not hot-loop on persistent errors.

### 8.3 Consistent publication

A dashboard must not observe half-rebuilt tables for the same partition. For each partition, compute/stage results, validate them, then replace affected aggregate rows (including rows that no longer exist) and update revision/coverage in one atomic transaction, checking that the claimed source revision remains valid. Use a stable snapshot of raw facts or consistent read transaction; if the read snapshot becomes invalid before publication, rerun. Keep expensive calculations outside a long write transaction where practicable. Never hold a database write transaction across remote calls.

For an entire import spanning several dates, either publish all affected partitions coherently in a bounded transaction or use per-partition atomic commits with an explicit published manifest/version and query-visible completeness. Choose the simplest correct strategy based on measured partition sizes. The dashboard should read one consistent snapshot of aggregate data and coverage for a response; do not mix KPI versions during a single response. If a full consistent version cannot be published yet, serve the previous valid result with stale/partial metadata; do not silently mix old and new data. Plan how this works in the existing SQLite transaction layer; do not assume long-lived readers are harmless.

### 8.4 Late arrivals and correction handling

Propose an initial 72-hour reconciliation window in the ingestion layer (subject to approval and observed arrival delays; avoid creating a second fetch process). The normal ingestion window remains the previous 24 hours. The analytics worker rebuilds only dates/hours whose committed raw facts or coverage actually change, even if those dates are older than the reconciliation window. Unchanged overlap imports must not inflate aggregates or require repeated work unnecessarily. Handle session correlation across dates and changed attribution as described in section 5.3. If raw deletion or correction removes a date's last fact for a dimension, remove its stale aggregate row. Coverage can change even when no rows arrive, e.g. successful confirmation of an empty window.

## 9. Incremental rebuilding algorithm

Prefer partition replacement to counter increments; at this volume, recalculating one or a small number of affected reporting days is easier to reason about and recover than exactly-once additive deltas across many joined dimensions. Do not rebuild all 365 days every night.

```text
on_committed_raw_change(change):
    derive old and new reporting partitions from canonical event times
    mark affected partitions dirty and advance their source revisions durably
    if Network/HTTP/session attribution can change:
        resolve impacted session fact identities using indexed lookup
        mark their old/new session-end reporting partitions dirty
    if coverage changed, mark impacted coverage partition dirty even if no new rows

process_next_ready_partition():
    claim work using persistent lease/fencing
    capture revision and authoritative source coverage
    read consistent source facts for the partition and required correlations
    build exclusive summary facts, identity-bearing aggregates,
        multi-label incidence and diagnostics as defined
    validate aggregate totals, keys, eligibility, and coverage
    begin short publish transaction
        verify lease/fence and captured source revision
        replace all affected rows for partition (not just upsert existing keys)
        publish coverage/revision and mark processed revision
    commit
    reconcile observations and optional cache according to publication policy
    on failure: preserve old published data, record sanitized error, retain dirty work
```

This is pseudocode. The actual plan must name transaction boundaries, how dirty revisions survive ingestion crashes, how cross-date changes are detected, how exact session grain is derived, and how readers receive version-consistent data. Do not assume a single SQL statement can safely cover every aggregate. Prefer set-based SQL for straightforward grouped metrics; do classification once per fact with reusable helpers or derived lookup tables rather than correlated per-row calls. Use bounded batches only where appropriate, avoid loading the entire year's data into Node memory, and avoid unnecessary repeated raw scans across metric families. Do not compromise atomic publication to batch writes.

## 10. Query API and dynamic ranking

The query service should accept a normalized request contract mapped to the existing API routes. Do not invent route names or break response compatibility without approval. Validate all parameters server-side; use bound values and allowlists for metric, dimension and ordering identifiers.

Proposed inputs: `start`, `end` or supported date preset, reporting timezone from trusted configuration, member/device filter, supported dataset/metric, optional app/domain/service/policy dimension depending on screen, page size and cursor/offset according to existing conventions. Scope to authorized account/user visibility. Default overview can use seven fully covered days or the existing preset; get owner confirmation if changing. Cap ranking page size (proposed default 10, maximum 100); sort deterministically. For raw drill-downs use bounded time windows and server-side pagination. Use cursor pagination if supported and needed, with tie-breaker identity.

```sql
-- Illustrative local SQLite query; only full reporting dates in this branch.
SELECT application_key,
       SUM(download_bytes) AS download_bytes,
       SUM(upload_bytes) AS upload_bytes,
       SUM(download_bytes + upload_bytes) AS known_direction_bytes,
       SUM(session_count) AS session_count,
       SUM(download_measured_count) AS download_measured_count,
       SUM(upload_measured_count) AS upload_measured_count
FROM analytics_daily_applications
WHERE account_key = :account
  AND report_date >= :start_date
  AND report_date < :end_date
GROUP BY application_key
ORDER BY known_direction_bytes DESC, application_key ASC
LIMIT :limit;
```

Apply member/device filters in WHERE before grouping, not after selecting global top-N. The example assumes approved integer precision and completeness contract; a partial known-direction sum is not an exact total. Join display labels after aggregation when possible. Use all eligible rows for denominator/total and calculate top-N separately; never infer total from displayed top-N. Return unclassified/ambiguous coverage even if they do not appear in the ranked items. For exact time-boundary ranges merge full-day values with exact boundary values **before** ordering/limiting.

### 10.1 API response metadata

Return or map equivalent existing metadata: actual range start/end and reporting timezone, source coverage by dataset and metric, last successful ingestion and last analytics publish timestamps, analytics revision, status (`complete`, `partial`, `unavailable`, `stale` or existing equivalents), known/missing measurement counts, units, attribution confidence/coverage where applicable, selected filters, and deterministic pagination/sort contract. A successful empty covered interval is zero; a missing source interval is unavailable. Do not report 0 GB for historical records before session ingestion. Use structured error responses for unsupported filters rather than silently ignoring them. Preserve existing UI data contracts through adapters where practical.

### 10.2 Query routing matrix

| Dashboard need | Primary query path |
|---|---|
| Overview byte/event totals | Daily summary for whole dates; identity-grain tables for applicable member/device filters |
| Active members/devices | Exact distinct identities from presence/identity-grain tables, not daily count summation |
| Trends and heatmaps | Hourly/daily aggregates with correct time/metric grain |
| Application rankings | Application daily incidence/attribution |
| Domains/HTTP hosts | Source-specific domain daily rows |
| Member and device profiles | Identity-grain aggregates plus filtered app/service/policy rows |
| Cloud services and route distribution | Separate exclusive service and route aggregates |
| Security and policy rankings | Per-dataset outcome/category/policy aggregates |
| Diagnostics | Measurement sums/counts and reason counts; exact raw percentile or approved histogram |
| Daily observations | Persisted observations with evidence and coverage |
| Raw detail and session event relationship | Indexed raw log query, pagination and validated SessionID |
| Custom filter combination not represented | Explicit supported bounded fallback, or unavailable with explanation; do not execute an unlimited full-history join |

An all-user summary cannot answer a device-filtered request. A user×app table without category cannot answer app×category filters exactly. The pre-approval plan must include a screen/filter/metric-to-grain matrix listing supported combinations and fallback behaviour. Avoid introducing dozens of aggregate dimensions just to support hypothetical filters. Prefer dashboard-level date/member/device and contextual filters supported by the chosen grain.

## 11. Functional mapping to the CloudGate analytics proposal

| View | Required engine outputs | Display/interpretation constraints |
|---|---|---|
| Overview | Total upload/download/transfer, active family members and devices, per-layer blocks, activity trend, attributed app rankings, family consumption, cloud service usage, brief observations | Gateway-observed only; last successful import and coverage visible; raw source counts not combined as unique activity |
| Internet Activity | Domain/host and app ranks by applicable DNS/HTTP/network metric, attributed session bytes, category incidences, activity trends/heatmaps, distinct counts | Multi-label rankings may overlap; no screen-time or confirmed browsing-visit counts |
| Family & Devices | Per-member and per-device bytes/events, exact observed counts, last activity, app/service ranks and block metrics | No activity is not offline; respect role access; unknown identities separately visible |
| Cloud Services | Per-service bytes, attributable HTTP/session activity, users/devices, trend and failures | Use service identity independent of routing; do not include anonymous public visitor statistics |
| Security | DNS/network/HTTP blocks, documented threat categories, action breakdown, policy matches/no matches, top blocked domains | No invented threats, no user risk scoring; no proof of infection from a block |
| Diagnostics | DNS latency/cache, HTTP statuses, TCP/TLS handshake measurements, close reason trends, destination issues | Historical measures; not live speed or service health; missing values not zero |
| Log investigation | Existing raw log views, session details and related events | Exact validated links vs heuristic suggestions clearly distinguished; authorized access |

For this engine implementation, preserve current dashboard appearance unless owner approves a visual change. The plan must identify which existing screens will be wired to the new service, what requires new UI and what should be deferred. If implementing an entire dashboard suite is beyond the current approved scope, expose reusable analytical contracts and propose subsequent UI work separately. Do not use synthetic production KPI data.

## 12. Deterministic daily observations

Build observations only from consistent, published aggregates and comparable complete periods. Do not require an LLM. Proposed initial rules for owner approval (not industry standards):

| Rule | Proposed starting condition and safeguards |
|---|---|
| Consumption change | Latest complete 7-day bytes > prior complete 7-day bytes by 30%; require positive baseline, sufficient byte coverage and matching scope; otherwise suppress or label new activity |
| Highest cloud service | Largest confidently attributed service byte total; show share of classified service bytes, not all household usage |
| New application/domain | No earlier observed identity in retained complete history; say first observed within retained history; disable until baseline/backfill is adequate |
| Inactive device | Registered eligible device has no observed activity in 7 fully covered days; exclude newly registered devices without full 7-day history; no offline claim |
| Repeated blocks | At least 20 current blocks and more than 3× comparable prior-period count with positive baseline; proposed thresholds configurable |
| Threat-category blocks | New documented malware/phishing-category block; group related observations; no infection claim |
| Private service errors | At least 5 eligible recorded failures in complete comparison interval; identify measured cause only |
| No policy matches | No logged matches over 90 fully covered days while policy was enabled if history is available; otherwise scope to observed configuration/history and label limitation |
| DNS latency degradation | P95 above comparable baseline by 30%, with at least 100 valid samples per comparison interval; only if percentile method/coverage valid |
| Ingestion/analytics problem | Failed or incomplete source/analytics run, known coverage gaps, or stale publication; use operational status, not inference from low traffic |

All thresholds are proposals to confirm. Store rule identifier, rule version, evaluation window, comparison window, entity key/scope, metrics and denominator, coverage, severity, explanation and evidence references. Use a stable uniqueness key to avoid duplicate observations on retry. Replace or supersede observations when historical data changes; do not continue showing a stale warning after corrected inputs. Limit overview to a small number of meaningful items, deterministic severity/recency ordering. No notification spam or automatic policy changes. Do not send external alerts unless separately approved.

## 13. Backfill, rebuild, retention and coverage

- **Initial backfill:** after approval and successful migration prerequisites, process existing retained history by bounded local-day partitions, oldest-first or a documented recent-first strategy if the owner prioritizes recent dashboards. Persist progress and support pause/resume. Do not claim historical metrics that legacy Gateway Analytics records cannot support. Record source provenance and cutover coverage; never add overlapping legacy aggregates and raw events as if equivalent. Preserve current dashboard access during processing; show partial history until backfill completes.
- **Daily incremental job:** rebuild only dirty partitions from local raw facts, including session-attribution dependencies. No full-year reprocessing on normal runs.
- **Manual rebuild:** administrator-only operation for validated date range; enqueue work with audit metadata, show progress and confirmation for full retained range. Use the same engine and lock; no competing write-heavy jobs. Preserve raw records. A cancelled rebuild leaves unpublished work dirty and prior data intact.
- **Mapping or definition change:** version analytical semantics. Rebuild affected retained periods explicitly; avoid mixing incompatible definition versions across one ranking. If historic labels cannot be reconstructed, retain old/unknown mappings and report limitations. Do not silently redefine old metrics.
- **Retention:** follow current one-year local retention policy and precise cutoff. Expire raw and derived facts, aggregate rows, observations, caches and identifying job metadata consistently. If exact retention cutoff crosses a reporting day, either rebuild remaining partial date or enforce the same documented cutoff in every query; do not leave expired contributions in aggregates. Keep job history only as needed under existing operational retention. Coordinate cleanup with analytics; use bounded deletes and mark any affected retained partitions. Do not run expensive full VACUUM daily. Test database/WAL size effects and backup recovery.
- **Coverage:** track expected/imported intervals, dataset availability, incomplete slices, late corrections, legacy field support, and source/measurement eligibility. Successful zero-row source windows are meaningful. A missing day is not an inactive day. Publish partial coverage only with clear source-specific labels; no mixed-period comparisons or definitive anomaly claims from incomplete input.

## 14. SQLite, Node and resource strategy

Use current supported SQLite driver and repository access layer. Confirm actual SQLite engine version (`sqlite_version()`), compile options, thread/process model, transaction support and runtime integer behavior. Use a maintained SQLite build; consult the official WAL documentation for fixed versions of the 2026 WAL-reset issue before proposing multiple connections/checkpoint concurrency. WAL can improve reader/writer coexistence on supported local storage but still has one writer at a time, can return SQLITE_BUSY and can grow under long readers. Do not change journal mode or durability settings blindly. Propose changes only with evidence, migration/backup plan and owner approval. Never trade data durability for a benchmark without disclosure.

Run analytics outside the Next.js request event loop when the driver or processing is synchronous, using the existing worker/cron model or a minimal bounded worker if approved. Avoid one worker per metric and high parallel CPU usage on the N150. No unbounded Promise.all across raw records or dates. Limit memory and batches based on driver parameter limits and profiling. Use short, coordinated writes, busy timeout/retry policy, bounded transaction lifetimes and controlled checkpoint behaviour. Avoid long transactions that starve checkpoints. Do not overlap unnecessarily with existing server backups or heavy maintenance. Propose pause/deferral and resumability, not new unrelated schedules. Reuse existing logging and job infrastructure; no gratuitous dependencies.

Do not promise that aggregate tables are always small. Distinct domain×user×device cardinality can remain high. After approval, measure daily raw rows, aggregate rows by grain, aggregate/raw ratios, index size, full DB size, WAL growth, job duration, CPU, peak memory and interactive response time. Measure representative normal and high-volume days, historical backfill and long-range queries. Run `EXPLAIN QUERY PLAN` and compare with the equivalent raw query. Use local representative fixtures/copies with appropriate privacy protections; no production destructive benchmark.

### 14.1 Proposed performance acceptance targets (subject to approval)

| Operation | Initial target |
|---|---|
| Overview API | p95 < 300 ms |
| Standard 7-day ranking | p95 < 300 ms |
| Standard 30-day ranking | p95 < 500 ms |
| Standard 365-day ranking | p95 < 1 second |
| Full dashboard | p95 < 2 seconds on the intended local usage path |
| Normal daily analytics job | Aim < 60 seconds for ~61k new raw rows plus documented affected dates; not a hard guarantee |
| Dashboard during background processing | No material regression; measure p95, lock waits and event-loop delay against idle baseline |
| Exact metric correctness | 100% reconciliation against equivalent canonical raw facts |

Define the benchmark dataset, hardware, cold/warm-cache results, sample count, query shapes, concurrency (proposed single normal admin plus one concurrent reader), and whether timing includes serialization/network. Measure 7/30/90/365-day full-day and exact 24-hour boundaries, identity filters and top-N rankings. Document actual results even if targets are missed. Do not invent a storage reduction or performance improvement percentage. Tune indexes and query shapes first, then consider targeted rollups/cache only if measured gaps justify them.

## 15. Optional dashboard result caching

Not required for initial implementation. SQLite's page cache does not replace semantic result caching, but additional cache maintenance may be unnecessary at this scale. If benchmarks show repeated expensive common queries, propose a bounded cache of complete API results for overview, latest 24h, 7d or 30d common rankings. Do not make cached results authoritative analytical facts.

Cache key must include account/authorization scope, normalized filters, exact resolved date interval, timezone, metric and definition version, sort/limit, analytics revision/coverage, and any relevant classification/lookup version. Cache values contain already authorized results only; avoid sensitive raw URLs and other private detail. Invalidate on data publication, corrections, retention, authorization/mapping changes and range rollover; revision-based keys prevent stale reuse. Bound cache size and expiration; no unbounded custom-filter cache. If using SQLite persistence, define unique key and cleanup; process-local cache must tolerate PM2 restarts and multiple instances. Compare measured benefit with maintenance cost before implementation. Do not introduce Redis.

## 16. Operational controls and job observability

Reuse existing operational UI and logs. Propose a compact analytics processing status alongside ingestion status; owner must approve any new controls. Record run ID, trigger (daily/manual/recovery/backfill/retention), source import run IDs/revision, covered range, affected partitions, raw counts by dataset, aggregate rows rebuilt, elapsed durations per stage, retry/lock waits, validation results, classification coverage, final publication revision and sanitized error details. Track queued/dirty/failed partition counts and last successful published window.

Show distinction between last successful raw synchronization and last successful analytics publication. A failed job must not appear completed. Preserve last valid dashboard and stale indicator. Make rebuild progress/resume visible; no fake progress percentages. Use structured bounded logs without emails, domains, URLs or access credentials unless existing authorized secure diagnostic requirements explicitly justify them. Admin manual rebuild must validate account/time range, require existing permission and enqueue work, not execute directly in the request. Prevent duplicate jobs; offer scoped retry rather than reimport all logs.

## 17. Security and privacy

Analytics are for a personal/family environment. Do not expose individual web/resource history to all members. Enforce authorization at every API route and query layer, including cache keys, exports and detail drawers; do not rely on hiding UI tabs. Use existing roles and verify access to administrator-only analytics/diagnostics. Retain only approved local fields; sanitize URLs as in the migration specification, avoid collecting full query strings/tokens, and do not add sensitive data to generated summaries or job logs. Use existing secret management; analytics jobs normally need no new Cloudflare credentials. Protect backups and fixtures with existing practices; anonymize benchmark/test data. Use bound SQL parameters and whitelisted sort/group fields. Reject invalid ranges, unsupported filters and oversized pagination requests. Never auto-modify a family member's policies based on analytics.

## 18. Risks and required mitigation analysis

The agent must assess these risks against actual repository evidence, add discovered risks, assign likelihood/impact (Low/Medium/High), mitigation, validation and residual risk/owner decision. Do not simply reproduce this table without analysis.

| Risk | Required mitigation |
|---|---|
| Wrong event/session grain | Verify identities and source semantics; preserve multiplicity; no unsupported session KPI |
| Inflated bytes from one-to-many joins | Reduce attribution to one decision per authoritative session fact before sums; exclusive unknown/ambiguous buckets; reconciliation test |
| Daily rankings cannot merge | Store all observed aggregate values, not ranks/top-N; filter/group/rank at request time |
| Missing or late data | Durable coverage, overlap reconciliation in ingestion, dirty revision tracking and cross-date dependency rebuild |
| Crash between ingestion and aggregation | Transactional dirty marker/outbox, startup recovery, idempotent rebuild |
| Concurrent cron/PM2 workers | Durable claims, single heavy writer, lease/fencing and transactional revision checks |
| Partial aggregate publication | Atomic partition replacement, coherent snapshot/version and stale/partial metadata |
| Exact 24h boundaries vs daily buckets | UTC half-open intervals, IST conversion, exact partial-day queries before ranking |
| Non-additive statistics | Distinct keys, ratio numerators/denominators, mergeable histogram or exact raw percentile |
| Legacy records lack fields or overlap | Provenance/coverage and non-overlap cutover; no fabricated historical bytes or duplicate metrics |
| App/service attribution insufficient | Conservative classification with evidence, unknown/ambiguous coverage; service separate from route |
| High cardinality/aggregate bloat | Estimate and benchmark actual grain sizes; separate minimal dimensions; no Cartesian cube |
| CPU/RAM/Node blocking | Bounded worker/batches, avoid excessive parallelism, profile and coordinate maintenance |
| SQLite write contention/WAL growth | Maintained version, coordinated writes, short transactions, measured checkpoints/lock handling |
| Retention inconsistency | Same retention cutoff for raw/derived data; dirty partial boundaries; cache invalidation |
| Stale cache | Versioned keys, authorization scope, bounded cleanup; defer unless needed |
| Family privacy | Admin authorization, sanitized fields/logs, minimized exposure and test access controls |
| Public visitor misinterpretation | Scope labels, no claim about non-WARP public traffic, no public analytics in current scope |
| Breaking existing dashboards | Audit consumers, compatibility adapter, side-by-side validation, staged cutover and rollback |
| Migration/backfill storage or failure | Estimate headroom, tested backup, additive migrations, bounded resumable backfill |

## 19. Implementation stages, rollout and tests (only after approval)

### 19.1 Suggested stages

1. Confirm approved plan and prerequisites, capture current contracts/baseline, prepare verified backup/restore strategy and representative sanitized fixtures. Do not migrate production until migration tests pass.
2. Implement shared normalization, session/service attribution and metric definition contracts with tests. Validate real field availability and session grain before enabling byte rankings.
3. Add approved aggregate, coverage and job schema changes with non-destructive migrations. Implement dirty tracking tied to committed raw changes and durable scheduling/recovery.
4. Implement daily and selected hourly partition builders, atomic publication, reconciliation checks and observation generation. Test reruns, concurrency, failure and retention.
5. Add query-service adapters, supported filter matrix and dashboard wiring. Preserve current UI/design/permissions; use feature flags or existing rollout mechanism for safe cutover if justified.
6. Run a resumable historical backfill in the approved environment. Validate new output against raw canonical calculations on sampled days and longer ranges. Do not automatically discard old history or endpoints until consumers are verified.
7. Measure performance on representative volume and hardware. Address actual bottlenecks. Optional cache/monthly rollups require evidence and scope approval if not already authorized.
8. Cut over analytics reads, retain a safe fallback for existing features where semantically compatible, monitor publication and correctness. Document rollback and operating instructions. A rollback should disable derived analytics and restore prior read paths without losing newly ingested raw logs; any destructive restore requires separate confirmation.

### 19.2 Mandatory test scenarios

| Test | Expected result |
|---|---|
| Same partition rebuilt twice | Identical metric values and keys; no duplicated bytes/events/insights |
| Replayed unchanged import | No doubled values; no unnecessary dirty revision if unchanged |
| Late inserted, updated or deleted record | Relevant old/new aggregates rebuilt, stale rows removed |
| Session with 10 related HTTP events | Session bytes counted once, HTTP event count stays 10 |
| Session with multiple valid app labels | Ambiguous attribution unless approved deterministic rule yields one; no full-byte duplication |
| Unmatched session / missing identity | Retained in totals and explicit unknown buckets |
| Missing direction bytes vs actual zero | Missing counts preserved; partial/unavailable total appropriately labelled |
| Multiple decisions for same session | Legitimate policy events retained; session count independent |
| User/device mismatch / changed ownership | No incorrect cross-identity attribution; historical facts preserved |
| Own service via public hostname through WARP | Service identity correctly separated from internet route |
| Non-WARP external visitor | Not represented as Gateway-observed family activity; no invented visitor data |
| Unknown action/category/ID | Raw value retained, safe unknown grouping, no false block/allow |
| Repeated category IDs and multiple labels | Dedup within event, documented multi-label overlap; global totals reconcile |
| Daily top-N omission example | Longer range ranks include previously non-top-N entities |
| Filter before ranking | Member/device-specific results correct even when global ranking differs |
| Equal rank totals | Deterministic tie ordering and pagination |
| Same member active seven days | Distinct count = 1, not 7 |
| Weighted average/cache/block rate | Correct numerator/denominator merge; zero denominator unavailable |
| Daily percentile counterexample | No average-of-P95; approved method produces expected result |
| UTC/IST midnight and cron at 02:15 | Exact local dates and half-open rolling boundary; no missing/double rows |
| Long session crossing midnight | Entire completed-session total attributed to verified end bucket, not both dates |
| Cross-date correlation update | Dirty earlier session-end date even if new HTTP event arrives later |
| Complete empty day vs missing source | Zero vs unavailable, appropriate comparison/insight suppression |
| Legacy dates without session data | No invented bandwidth or false zero |
| One dataset ingestion fails | Incomplete coverage; no false full-success dashboard |
| Crash after raw commit before worker | Dirty work recovered |
| Crash mid-compute or mid-publish | Prior valid aggregates remain; retry resumes safely |
| New raw revision during processing | Stale result cannot clear newer dirty work |
| Expired worker lease / two schedulers | Fenced stale worker cannot publish; no duplicate job processing |
| Reader during publication | Consistent revision/coverage; no half-replaced partition |
| Rebuild date range / restart backfill | Progress durable; only requested/affected partitions processed |
| Retention purge partial day | No expired raw contribution in retained aggregates |
| Authorization and cache scope | Unauthorized member cannot view others' details; no cross-scope cache leak |
| Malicious filters / large ranges | Safe parameter binding, validation, bounded work |
| Large integer byte values | No loss of precision in SQL, driver or response serialization |
| Benchmark 365-day query and concurrent job | Actual latency/resource results documented; standard dashboards avoid raw full-history scans |
| Existing regression suite | Existing ingestion, log views, policy/device/application management and scheduler contracts still function |

Provide automated unit/integration tests using realistic small fixtures with independently calculated expected totals, plus representative performance tests. Include failure injection, transactional rollback and concurrency tests in a safe environment. Do not label unrun tests as passed. Validate schema migrations and rollback/restore on a representative copy before production use.

## 20. Mandatory pre-approval implementation plan deliverable

Return the following in the conversation or owner-requested planning format. This is the current task; do not start implementation. The report must be specific to the actual repository rather than restating this specification.

1. **Executive summary:** recommended implementation and why; status of ingestion migration; scope and prerequisites.
2. **Repository assessment:** actual files/functions, schema, scheduler, database/runtime, consumers, verified evidence and unavailable information.
3. **Gap analysis:** existing functionality vs requirements, reusable modules, proposed additions and excluded work.
4. **Architecture:** service/module boundaries, orchestration diagram, trigger/retry/locking/revision/publication lifecycle and alternatives considered.
5. **Database design:** proposed actual table/column/index names, grain/keys/types, additive migration steps, source mapping, estimated cardinality/overhead and justification for each relation; include draft DDL in report only, not repository files.
6. **Metric and attribution contract:** formulas, documented action mapping, session cardinality evidence, unknown/ambiguous handling, time boundaries, legacy coverage and unsupported features.
7. **Query and consumer plan:** endpoints/response compatibility, filter-to-grain matrix, ranking SQL examples, UI wiring scope and raw fallback conditions.
8. **Processing plan:** exact daily trigger, dependency on ingestion, dirty tracking, partition replacement, late data, failure recovery, backfill, retention and operational controls.
9. **Performance plan:** baseline, proposed indexes, workload assumptions, test dataset, benchmark methodology, memory/CPU/write contention controls and proposed acceptance targets.
10. **Security/privacy:** roles, query scope, sensitive fields, credential handling and safe logs/test data.
11. **Risk register:** risk, repository evidence, likelihood, impact, mitigation, validation and residual risk; include blockers and alternatives.
12. **Implementation work breakdown:** ordered stages, file-level changes, dependencies, relative effort/complexity, tests, acceptance criteria and owner decisions. Do not provide false time estimates as guarantees.
13. **Rollout and rollback:** migration safety, backup verification, backfill, staged cutover, data validation and fallback; identify operations requiring additional explicit permission.
14. **Decision checklist:** all assumptions and proposed defaults to approve or change (timezone/presets, attribution rules, reconciliation horizon, exact boundary strategy, physical schema, UI scope, observation rules, performance targets, cache/rollup decision). Clearly distinguish fixed owner requirements from design proposals.
15. **Approval request:** conclude with: `Planning complete. No implementation changes have been made. Awaiting your explicit approval to begin development.` If planning is blocked, state missing evidence and request decisions instead; do not falsely claim completion.

After approval, report actual implementation changes, files/migrations, tested behaviour, benchmark results, coverage/accuracy results, deviations and rationale, known limitations and owner deployment actions. Do not claim production readiness for unverified source semantics or unmet tests.

## 21. Official references for the agent

Read the current versions before finalizing the plan. Published Logpush schemas are not proof that each field is enabled in the owner's Log Explorer account. Local source mappings must be verified. The companion file contains detailed ingestion endpoint, auth, SQL, projection and pagination requirements.

### Cloudflare

- [Gateway DNS field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_dns/)
- [Gateway Network field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_network/)
- [Gateway HTTP field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_http/)
- [Zero Trust Network Session field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/zero_trust_network_sessions/)
- [Gateway activity logs and resolver decisions](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/)
- [Gateway policy order of enforcement](https://developers.cloudflare.com/cloudflare-one/traffic-controls/order-of-enforcement/)
- [Log Explorer API](https://developers.cloudflare.com/observability/logs/log-explorer/api/)
- [Log Explorer SQL query endpoint](https://developers.cloudflare.com/api/logs/methods/query/)
- [Available datasets and timestamp schema](https://developers.cloudflare.com/api/logs/datasets/methods/available/)
- [Configured dataset details](https://developers.cloudflare.com/api/logs/datasets/methods/get/)
- [Log Explorer FAQ](https://developers.cloudflare.com/observability/logs/log-explorer/faq/)
- [Gateway rules](https://developers.cloudflare.com/api/zero-trust/gateway/rules/methods/list/)
- [Gateway categories](https://developers.cloudflare.com/api/zero-trust/gateway/categories/methods/list/)
- [Gateway application types](https://developers.cloudflare.com/api/zero-trust/gateway/app-types/methods/list/)
- [Zero Trust users / seat information](https://developers.cloudflare.com/api/zero-trust/access/users/methods/list/)

### SQLite and Node.js

- [SQLite query planner](https://www.sqlite.org/queryplanner.html)
- [EXPLAIN QUERY PLAN](https://www.sqlite.org/eqp.html)
- [SQLite transactions](https://www.sqlite.org/lang_transaction.html)
- [SQLite UPSERT](https://www.sqlite.org/lang_upsert.html)
- [SQLite WAL, concurrency and version considerations](https://www.sqlite.org/wal.html)
- [SQLite aggregate functions](https://www.sqlite.org/lang_aggfunc.html)
- [SQLite percentile extension and build requirements](https://www.sqlite.org/percentile.html)
- [SQLite datatypes](https://www.sqlite.org/datatype3.html)
- [SQLite backup API](https://www.sqlite.org/backup.html)
- [Node.js worker threads](https://nodejs.org/api/worker_threads.html)
- [Node.js event-loop blocking guidance](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop)

## 22. Final design position

Compute expensive work once per changed partition; store complete reusable analytical values at deliberate grains; rank filtered results on demand; reuse throughout the day. Keep raw facts, aggregates, coverage and job controls in the existing CloudGate architecture and SQLite database. Optimize only what measured workload warrants. Correctness, historical coverage, privacy and safe recovery take priority over impressive-looking charts or speculative performance gains.

**The agent is authorized to inspect, plan and present recommendations only. Wait for explicit owner approval before starting any development.**
