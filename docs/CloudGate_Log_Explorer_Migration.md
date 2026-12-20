# CloudGate | Log Explorer migration implementation brief

**Audience:** Codex / repository implementation agent  
**Status:** Implementation requirements and design guidance, not a claim of completed integration  
**Reference review:** December 2026  
**Goal:** Replace Gateway Analytics log retrieval with Cloudflare Log Explorer raw-event retrieval, preserve existing CloudGate functionality and history, and introduce Zero Trust Network Session ingestion through the existing daily cron job.

## 1. Instructions to the implementation agent

Read this document and the linked official Cloudflare documentation before modifying code. Inspect the existing repository first. Implement the migration end to end, not just an isolated API client or a proof of concept. Follow the project's existing architecture, coding conventions, configuration mechanism, database access layer, migration framework, scheduler, logging conventions, API contracts and UI patterns. The repository is the source of truth for existing table names, data types, authentication setup, cron time, and retention implementation; none of those names or schedules are assumed here.

### Scope and non-negotiable requirements

- Replace the existing Gateway Analytics endpoints used for DNS, Network and HTTP **log ingestion** with the Log Explorer API. Locate all scheduled, manual and retry entry points that invoke the old ingestion code. Do not remove unrelated Cloudflare API features or policy/device/application management.
- Support these four account-level Log Explorer datasets: `gateway_dns`, `gateway_network`, `gateway_http`, `zero_trust_network_sessions`.
- Keep the existing daily cron schedule, configured time zone and operational controls. The normal daily import must cover the previous 24 hours. Do not introduce a higher-frequency cron job or hardcode a new execution time.
- Reuse the existing SQLite database, existing DNS/network/HTTP tables and existing repository/database access conventions. Extend tables additively as necessary; introduce a network-session table only if an appropriate table does not already exist. Preserve existing historical rows, application relationships, settings, rankings and user-facing contracts.
- Preserve the existing one-year local retention policy and cleanup behavior. Apply equivalent retention to the new session records and related metadata as appropriate. Do not confuse Cloudflare's retention with local retention.
- Keep all available fields enabled in the Cloudflare datasets initially, with no new ingestion filtering or sampling. The owner's observed total usage for all three existing datasets with all fields selected is about 1 GB/month. **Only the selected fields below should be fetched and persisted locally**; additional existing fields necessary for backward compatibility may be retained with justification. Do not modify dataset configuration, billing subscriptions, logging preferences or credentials automatically.
- Use raw events, not aggregate Analytics API results, to drive the existing log views. Do not substitute Logpush, GraphQL, Workers Analytics Engine, or the newer general Analytics SQL API for the Log Explorer API specified here.
- Preserve all allowed, blocked and other recorded outcomes. Do not infer browser visits, unique user actions, or internet usage from request counts alone. Do not fabricate missing data.
- No unnecessary UI redesign, navigation expansion, unrelated dependency upgrades, storage architecture changes or feature rewrites. New session ingestion must be functional; existing analytics should remain compatible. The analytics catalogue below describes supported metrics, not permission to build every possible dashboard in this migration.

## 2. Repository audit before coding

Find and record the current Gateway Analytics endpoint paths and HTTP methods, request pagination/time-range logic, response transformers, field mapping, deduplication, current cron schedule and timezone, manual import workflow, job locking, database migrations and constraints, retention behavior, and any downstream API/UI queries that consume these tables. Identify which existing columns are required by rankings, policy filters, historical display and user/device lookups. Check for existing reference tables and scheduled synchronization for policies, categories, applications, users, devices, tunnels and virtual networks.

Produce a concise current-to-new mapping in the implementation notes: existing source method, new source method, table affected, old column, new field, conversion, nullability, and compatibility risk. Check for fields currently populated by Gateway Analytics that are not present in Log Explorer; preserve old values on historical rows and expose unavailable values as null/unknown on new ones. Never guess equivalence between differently scoped identifiers.

## 3. Official API contract

Base URL: `https://api.cloudflare.com/client/v4`

All four datasets are account-scoped. Use the Cloudflare account ID already configured for CloudGate, not a zone ID, Zero Trust team name or Log Explorer dataset instance ID.

| Operation | Method and relative path | Purpose |
|---|---|---|
| Query rows | `POST /accounts/{account_id}/logs/explorer/query/sql` | Run raw SQL against a dataset type name |
| Discover supported schema | `GET /accounts/{account_id}/logs/explorer/datasets/available` | Inspect dataset schema and primary timestamp field |
| List configured datasets | `GET /accounts/{account_id}/logs/explorer/datasets` | Verify enabled datasets, identify dataset instance IDs |
| Inspect configured dataset | `GET /accounts/{account_id}/logs/explorer/datasets/{dataset_id}` | Inspect enabled ingestion fields and status |

Official references (read all):

- [Run a log query — REST contract](https://developers.cloudflare.com/api/logs/methods/query/)
- [Log Explorer API — authentication and response examples](https://developers.cloudflare.com/observability/logs/log-explorer/api/)
- [Available datasets and timestamp discovery](https://developers.cloudflare.com/api/logs/datasets/methods/available/)
- [List configured datasets](https://developers.cloudflare.com/api/logs/datasets/methods/list/)
- [Get dataset configuration](https://developers.cloudflare.com/api/logs/datasets/methods/get/)
- [Manage datasets and supported account-level types](https://developers.cloudflare.com/observability/logs/log-explorer/manage-datasets/)
- [Supported SQL syntax](https://developers.cloudflare.com/observability/logs/log-explorer/sql-queries/)
- [Log search and partition optimization](https://developers.cloudflare.com/observability/logs/log-explorer/log-search/)
- [Permissions and overview](https://developers.cloudflare.com/observability/logs/log-explorer/)
- [FAQ, ingestion availability and timeouts](https://developers.cloudflare.com/observability/logs/log-explorer/faq/)
- [API rate limits](https://developers.cloudflare.com/fundamentals/api/reference/limits/)

### 3.1 Authentication and access

Use the existing server-side Cloudflare credential provider. Log Explorer documentation supports API tokens and email/global API key authentication. Prefer a scoped token with account-level `Logs Read` (the current API also lists `Observability Read` and corresponding write scopes). The configured account must be authorized. If CloudGate currently uses the global API key, preserve support via `X-Auth-Email` and `X-Auth-Key`; do not require the owner to switch credential type just for this migration. Use one auth scheme per request. Never expose secrets to the browser, log them, embed them in SQL, commit them or include them in error messages. Do not request write permissions for the ingestion job.

### 3.2 SQL POST request

Use `Content-Type: text/plain` and send the SQL string itself as the request body. Do not send `{ "query": "..." }` as JSON. The product guide also shows query-string examples; use the explicit POST contract in the REST reference for the new adapter. Do not mix the two transports silently.

Example (illustrative fixed window; replace account and time values at runtime):

Set `CLOUDFLARE_API_TOKEN` in your local shell before running this command. Do not put its value in the document or command history.

```bash
curl --request POST \
  'https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/logs/explorer/query/sql' \
  --header "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" \
  --header 'Content-Type: text/plain' \
  --header 'Accept: application/json' \
  --data-binary "SELECT Datetime, QueryID, QueryName, ResolverDecision
    FROM gateway_dns
    WHERE Datetime >= '2026-12-09T20:30:00Z'
      AND Datetime < '2026-12-10T20:30:00Z'
    LIMIT 1000"
```

For key authentication use these headers instead of Authorization:

```http
X-Auth-Email: <configured email>
X-Auth-Key: <configured global API key>
Content-Type: text/plain
Accept: application/json
```

Illustrative successful envelope:

```json
{
  "success": true,
  "errors": [],
  "messages": [],
  "result": [
    {"datetime":"2026-12-10T04:00:01Z","queryid":"example-id","queryname":"example.com","resolverdecision":"allowedOnNoPolicyMatch"}
  ],
  "result_info": {"dataset":"gateway_dns"}
}
```

The result array contains rows; it is not `result.data` or the previous Gateway Analytics response shape. Cloudflare examples return lowercase keys even when the SQL uses mixed-case field identifiers. Normalize keys case-insensitively at the adapter boundary and map by validated schema. Handle optional metadata, empty results and missing/nullable values. Reject malformed envelopes, non-array result, unexpected dataset identifiers when supplied, and HTTP or API-level failures. A successful empty result is different from an error. Verify real response fixtures before committing assumptions about numeric/string/array representations.

### 3.3 Dataset preflight

At setup/cutover, and when configuration changes or a schema failure occurs:

1. Discover all four dataset types using the available-datasets endpoint. Read `schema` and `timestamp_field`; use their actual field spelling and types, not invented aliases. Verify the mandatory timestamp field is available.
2. List configured datasets, then retrieve each relevant dataset instance to confirm enabled fields (list responses omit field details). The dataset type goes in SQL `FROM`; the instance ID is only for configuration endpoints.
3. Verify the configured dataset is enabled and check its activation date. Logs before activation are not retroactively available. If a dataset or required column is missing, report the exact issue; do not enable it automatically or silently fall back to old ingestion.
4. Issue a small, recent query for each dataset (`LIMIT 1` or similar), validate the envelope and mapping, then test all selected columns. Record an empty result as valid but verify actual samples when traffic exists. Check session timestamps, native event IDs, array formats and optional columns.
5. Keep a validated allowlist per dataset. If optional fields are unavailable, omit them with a structured warning and use null; fail the affected dataset explicitly if fields required to query, identify or calculate core metrics are unavailable. Keep the other datasets operational. Never fall back to `SELECT *` in production.

Cloudflare configuration is owner-managed. If a dataset is not enabled, provide instructions to enable it in Observability > Logs > Configure datasets with all available fields selected and no event filters. No automatic create/update/delete calls.

## 4. Daily scheduling and ingestion windows

### 4.1 Required 24-hour window

Use the existing scheduler's intended occurrence time as `windowEnd`. Capture it once and share the same value across all four imports. Calculate `windowStart = windowEnd - 24 hours`, using UTC instants. Use half-open intervals `[start, end)` to ensure an event exactly on the boundary belongs to one daily window only. Do not calculate `now()` independently for each dataset or page. Do not assume midnight-to-midnight or use a calendar date without time.

Example only: if the existing cron were scheduled at 02:00 IST on 11 Dec 2026, the primary window would be 10 Dec 02:00 IST to 11 Dec 02:00 IST, i.e. `2026-12-09T20:30:00Z` inclusive to `2026-12-10T20:30:00Z` exclusive. Preserve the actual cron time from the repository.

Use the dataset's discovered primary timestamp field for extraction and partitioning. `Datetime` is expected for the three Gateway datasets. For network sessions, discover the timestamp from the API; do not assume `SessionStartTime` or `SessionEndTime` is the partition key. Persist both session timestamps. Prefer session-end time for completed-session reporting; if the primary extraction timestamp is different, explicitly handle late-completing sessions and validate partition semantics. Do not use session start as a proxy for when bytes were transferred.

### 4.2 Reliable catch-up and late events

The primary daily run is exactly 24 hours; reliability requires supplementary replay of earlier data, not a different cron schedule. Maintain durable per-account/per-dataset completion checkpoints using existing job metadata if possible. Store the intended window, status, completed subwindows, counts, errors and completion time. Never advance the successful checkpoint past an incomplete window. A job that starts late or retries must reuse the originally intended boundary.

- On restart or missed runs, process uncovered scheduled windows in bounded chronological order, within actual Cloudflare availability. On first migration use the explicit cutover rules in section 9.
- Logs may arrive after the queried time range. Replay a configurable trailing overlap (initial suggestion: previous 1 hour before the primary window) and consider reconciliation of the previous completed day on the next daily run if observed delivery delays exceed it. The overlap/reconciliation is additional to the 24-hour primary import, and must be idempotent. Confirm actual delay with real data; no finite overlap guarantees zero late events.
- For long-running sessions, validate when records become visible and what the primary timestamp represents. If sessions are emitted on termination but partitioned by start, expand bounded reconciliation to cover observed session lifetimes within retention, or use a supported end-time approach proven to cover relevant partitions. Do not claim completeness if a session can arrive outside the replay horizon.
- Checkpoint per dataset independently. Successful datasets need not be rolled back because another dataset failed. A parent run is `partial` or `failed` if any required dataset/window is incomplete.
- If available retention or activation date prevents recovery, report the exact missing interval; never pretend it was imported successfully.
- Reuse existing cron/manual job locking to prevent concurrent writers or overlapping duplicate runs; a retry should resume the same target interval.

### 4.3 Time-range query strategy (avoid truncation)

Log Explorer SQL applies a default limit of 10,000 when no limit is present; explicit `LIMIT` and `OFFSET` are supported. Do not assume an unlimited response or a continuation token. Do not rely on generic SDK auto-pagination to retrieve all rows. Use explicit time slicing and completeness checks.

Recommended initial algorithm (tunable, not a Cloudflare maximum): split each 24-hour window into 1-hour subwindows; use explicit `LIMIT 1000` or a tested larger safe value. Process datasets and slices sequentially or with low bounded concurrency. If a query returns exactly the limit, or indicates truncation, split the time interval into two disjoint halves and retry. Do not persist the capped result as a completed interval. For dense intervals at the minimum supported timestamp resolution, use deterministic pagination **only** if ordering keys are proven sufficient; otherwise fail the slice visibly. Prefer an API-supported `COUNT(*)` over the identical predicate to verify completeness, especially in saturated slices and during cutover. A count is a reconciliation check, not a guarantee of a snapshot: late-arriving records may change counts between requests. If a result is short but counts/metadata indicate truncation, split or paginate instead of marking success.

Do not use timestamp-only cursor pagination (`timestamp > lastTimestamp`), because many events can share a timestamp. Do not use unstable OFFSET paging for tied rows without a total order and late-arrival reconciliation. If no safe total order can be established, time-split and verify complete results, and report unsplittable cases. For a completed slice, persist its rows and completion metadata atomically. Keep transactions short and do not hold database locks during remote requests.

Cloudflare recommends partition filtering with `date` (`YYYY-MM-DD`) in addition to precise timestamp predicates. Derive the inclusive UTC partition dates intersecting the slice, after verifying that `date` aligns with the chosen timestamp for each dataset. Never use a partition filter that excludes matching sessions. Where this alignment is not verified, first query with the primary timestamp alone and compare results before enabling optimization. Example:

```sql
SELECT Datetime, QueryID, QueryName, ResolverDecision
FROM gateway_dns
WHERE date >= '2026-12-10' AND date <= '2026-12-10'
  AND Datetime >= '2026-12-10T04:00:00Z'
  AND Datetime < '2026-12-10T05:00:00Z'
ORDER BY Datetime ASC, QueryID ASC
LIMIT 1000
```

Timestamp literals use RFC3339. Preserve original timestamp precision (session times can include nanoseconds); JavaScript `Date` alone loses sub-millisecond precision. Use canonical UTC strings or a lossless representation for identifiers and cursors, with existing timestamp storage compatibility. Never infer seconds/milliseconds/nanoseconds solely from an arbitrary numeric value; validate units against the API/schema. Avoid lexicographic comparisons of differently formatted timestamps in SQLite unless canonicalized.

### 4.4 Failure handling

Use an explicit request timeout, cancellation, limited retries with exponential backoff and jitter, and existing logging conventions. Respect `Retry-After` on 429. Retry transient network errors, timeouts and appropriate 5xx responses; reduce slice size for timeout/resource failures (the query API documents 507 for resource exhaustion). Do not indefinitely retry invalid SQL, schema errors or permission failures (400/401/403). A dataset not enabled or not permitted is not a zero-traffic day. Use bounded retries, mark failures, and leave the interval available for recovery. Do not emit raw log content, email addresses, tokens or full URLs in operational error logs.

## 5. Local persistence field contract

The following lists use official Logpush field names for readability. Verify the actual Log Explorer schema and case before querying. They are the selected **local** fields, not a request to turn off other Cloudflare ingestion fields. Store all core fields when available; existing required legacy fields should be preserved after the audit. Optional fields are not mandatory to fetch unless an existing feature or a scoped new metric requires them. Use a documented per-dataset projection rather than `SELECT *`.

For all datasets: preserve account scope from the trusted configuration in local identity/deduplication if relevant; do not require the remote `AccountID` column solely to repeat a constant. Preserve user/device IDs, email and device name for historical readability. Use existing reference data for classification where reliable. Keep category/application IDs and names if historical display or existing logic needs them; otherwise persist IDs and maintain historical mappings, rather than storing repeated names on every row. Validate actual lookup coverage before omitting names. Prefer the existing normalized tables or JSON representation for arrays; never split arrays into multiple copies of the event row. Use nullable columns and preserve the distinction between missing, empty, zero and false.

### 5.1 Gateway DNS — `gateway_dns`

[Official field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_dns/)

| Purpose | Core fields to fetch and retain |
|---|---|
| Event identity | `Datetime`, `QueryID` |
| User/device | `UserID`, `Email`, `DeviceID`, `DeviceName` |
| Domain and classification | `QueryName`, `QueryApplicationIDs`, `QueryCategoryIDs`, `MatchedCategoryIDs` |
| Firewall | `PolicyID`, `PolicyName`, `ResolverDecision` |
| DNS diagnostics | `QueryType`, `RCode`, `ResponseTimeMs`, `IsResponseCached`, `ResolvedIPs` |

18 core fields. Preserve the raw `ResolverDecision` string (the published dataset defines it as a string). The Gateway activity guide also documents numeric decision values; use those only when the actual response or historical adapter supplies documented numeric values. Maintain a centralized mapping from supported decision names/codes to allow/block/override/other/unknown for the existing UI. Examples: `blockedByCategory`, `blockedAlwaysCategory`, `blockedRule` are blocks; `allowedOnNoLocation`, `allowedOnNoPolicyMatch`, `allowedRule` are allows; `overrideApplied` and `overrideForSafeSearch` are overrides. This is not an exhaustive enumeration. Read the current [Gateway resolver decisions](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/#resolver-decisions), add documented cases, preserve raw unknown values, and test them. DNS does not have the normal Network/HTTP `Action` field in the published schema. `RCode` is DNS protocol result, not firewall outcome. `PolicyID` and `PolicyName` describe the filtering policy; `ResolverPolicyID`/`ResolverPolicyName` are a different concept.

Optional: `QueryApplicationNames`, `QueryCategoryNames`, `MatchedCategoryNames` (existing UI/historical lookup compatibility); `ApplicationID`, `ApplicationName` (only if existing primary-application logic needs them; not equivalent to plural application arrays); `InitialCategoryIDs` (queried-domain-specific classification); `ResolverPolicyID`, `ResolverPolicyName` (resolver policy analytics); `QueryIndicatorFeedIDs`, `MatchedIndicatorFeedIDs` (custom threat feeds); `SrcIP`, `SrcIPCountryCode`, `LocationID`, `RegistrationID`, `Protocol`, `EDEErrors`, `CNAMEs` (only scoped diagnostic requirements).

Do not fetch by default: large DNS response structures (`ResourceRecords`, `ResourceRecordsJSON`), deprecated `RData` and `Policy`, reversed domain fields, duplicate continent labels, authoritative DNS diagnostics and unrelated internal resolver metadata. Compute normalized domain locally without destroying the original query name; handle root query `.` and subdomains appropriately. Use a public suffix-aware grouping method if registrable-domain rankings are needed.

### 5.2 Gateway Network — `gateway_network`

[Official field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_network/)

| Purpose | Core fields to fetch and retain |
|---|---|
| Event/session | `Datetime`, `SessionID` |
| User/device | `UserID`, `Email`, `DeviceID`, `DeviceName` |
| Destination | `DestinationIP`, `DestinationPort`, `DestinationIPCountryCode`, `SNI` |
| Classification | `ApplicationIDs`, `CategoryIDs`, `TransportProtocol`, `DetectedProtocol` |
| Firewall | `Action`, `PolicyID`, `PolicyName` |
| Routing | `Onramp`, `Offramp` |

19 core fields. `TransportProtocol` replaces deprecated `Transport`. Preserve the actual `Action` string and normalize separately for UI filters. `SessionID` correlates network events to sessions, but is not proven to uniquely identify each network event. Retain legitimate multiple policy decisions within a session. Failed TCP connection establishment is not captured by Gateway Network logs; use the session dataset for supported failure diagnostics.

Optional: `ApplicationNames`, `CategoryNames` (compatibility/reference gaps); `SourceIP`, `SourceInternalIP`, `SourcePort` (for troubleshooting or to distinguish records if necessary for lossless identity), `SourceIPCountryCode`, `RegistrationID`, `VirtualNetworkID`, `OverrideIP`, `OverridePort`, `ProxyEndpoint`.

Do not fetch by default: redundant continent names/codes, virtual network name if covered by lookup, deprecated transport, Browser Isolation flags if unused. Keep source-port and other disambiguators if required to avoid merging distinct events; correctness overrides marginal storage savings.

### 5.3 Gateway HTTP — `gateway_http`

[Official field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_http/)

| Purpose | Core fields to fetch and retain |
|---|---|
| Event/session | `Datetime`, `RequestID`, `SessionID` |
| User/device | `UserID`, `Email`, `DeviceID`, `DeviceName` |
| Web activity | `HTTPHost`, `URL`, `HTTPMethod`, `HTTPStatusCode`, `UserAgent` |
| Classification | `ApplicationIDs`, `CategoryIDs` |
| Firewall | `Action`, `PolicyID`, `PolicyName` |
| Destination/routing | `DestinationIP`, `DestinationIPCountryCode`, `PrivateAppAUD`, `Offramp` |

21 core fields. Preserve hostname, method, status and user-agent classification. Retain URL host/path as needed for existing URL views and path-specific policy investigation; full URL query strings may contain private data or credentials. Strip credentials and fragments, and redact sensitive query parameter values (prefer dropping query strings entirely unless an existing feature has a documented need for them). Document any change in display fidelity. Compute deduplication identity before redaction where necessary, using a nonreversible fingerprint if needed; do not persist sensitive raw strings merely for deduplication. Do not assume `HTTPHost` always comes from HTTP headers: Cloudflare can use SNI for Do Not Inspect decisions. HTTP status can be absent or not applicable for some actions; do not map null to HTTP 200 or treat a Gateway block as an origin 4xx automatically.

Optional: `Referer` (approximate browser navigation, with redaction); `HTTPVersion`, `DestinationPort`, `Onramp`, `BlockedFileReason`, `BlockedFileType`, `BlockedFileSize`, `UntrustedCertificateAction`, `ApplicationNames`, `CategoryNames`, `SourceIP`, `SourceInternalIP`, `SourcePort`, `RegistrationID`, `VirtualNetworkID` when required. Do not fetch by default: DLP entries, detailed file objects and hashes, upload/download filenames, header modifications, package information, experimental features, and other unrelated forensic fields.

TLS inspection and routing configurations determine which HTTP data is visible. UserAgent and URL are not sufficient to reconstruct browser history or to distinguish all interactive requests from background calls. Do not introduce browser-visit counts as fact.

### 5.4 Zero Trust Network Session — `zero_trust_network_sessions`

[Official field definitions](https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/zero_trust_network_sessions/)

| Purpose | Core fields to fetch and retain |
|---|---|
| Event/session | `SessionID`, `SessionStartTime`, `SessionEndTime` |
| User/device | `UserID`, `Email`, `DeviceID`, `DeviceName` |
| Bandwidth | `BytesSent`, `BytesReceived` |
| Destination | `OriginIP`, `OriginPort`, `ResolvedFQDN`, `SNI` |
| Protocol | `Protocol`, `DetectedProtocol` |
| Routing | `OnrampType`, `Offramp`, `DestinationTunnelID`, `DestinationReplicaID` |
| Egress policy | `EgressRuleID`, `EgressRuleName` |
| Performance | `ConnectionCloseReason`, `ClientTCPHandshakeDurationMs`, `ClientTLSHandshakeDurationMs`, `OriginTLSHandshakeDurationMs`, `OriginTLSCertificateValidationResult`, `RuleEvaluationDurationMs` |

27 core fields, plus the discovered primary timestamp if not already listed. Store both timestamps losslessly. Cloudflare defines `BytesSent` as client-to-origin (upload), `BytesReceived` as origin-to-client (download). Store integer byte counts rather than formatted MB/GB, handle 64-bit SQLite integers without silent JavaScript precision loss, and keep missing values distinct from zero. Display decimal GB or binary GiB consistently and label units. Calculate duration from timestamps only for valid non-negative differences.

`ConnectionCloseReason` is TCP-only; keep the raw reason and map documented error reasons separately from normal termination, idle timeout and unknown. TLS/TCP duration values apply only when measured and relevant; do not treat absent values as zero. `RuleEvaluationDurationMs` measures rule processing duration, not a specific firewall decision. `EgressRuleID` and `EgressRuleName` are egress-routing policy details, not Gateway filtering policy IDs/names. Do not invent `Action`, `PolicyID`, `ApplicationIDs` or `CategoryIDs` on native session rows. Correlate with Gateway events for those attributes (see section 8).

Optional: `IngressColoName`, `EgressColoName`, `ConnectionReuse`, `ClientTLSVersion`, `OriginTLSVersion`, `VirtualNetworkID`, `RegistrationID`, `SourceInternalIP`, `SourceIP`, `InitialOriginIP`, `SourcePort`, `OriginTLSCertificateIssuer` for justified diagnostics or event identity. Do not fetch by default: TLS cipher strings, egress address/port, Worker-specific source IDs/names unless actually used.

This is the traffic proxied through Gateway, not a complete accounting of all endpoint or household network traffic. WARP split-tunnel exclusions, unproxied/local traffic and unsupported logging paths are outside coverage. A session may include multiple HTTP requests, and not every session has a known user or hostname.

### 5.5 Field types and persistence behavior

- Text: IDs, raw names, domains, IPs, protocols, actions, resolver decisions, policy names, URLs and certificate validation results. Preserve original raw values except for deliberate privacy sanitization. Do not convert UUIDs to numbers.
- Integers: ports, DNS type/response codes, HTTP status, bytes, timings. Confirm type from live schema; validate safe integer handling and use 64-bit-safe persistence. Booleans such as `IsResponseCached` must not be converted using truthiness of a string like `"false"`.
- Arrays: category/application IDs (integers) and resolved IPs (strings); preserve empty array vs unknown, and parse only documented/observed serialization. Deduplicate repeated IDs for ranking, without altering historical classification semantics.
- Timestamps: canonical UTC with source precision; store local import timestamp separately. UI may render in configured time zone.
- Store policy names as logged, not just the current policy name. For identity labels preserve event-time values where provided. Do not silently overwrite history using today's master data.
- Keep existing fields consumed by current dashboards, mappings and API contracts, adding compatibility fields or adapting repository queries where needed. Do not persist entire raw API response blobs. Existing raw historical columns need not be deleted as part of this migration.

## 6. Database migration and idempotency

Use the existing migration tooling and existing table names. Add only required nullable columns and appropriate indexes. For network sessions, add the minimum logical table and relationship metadata needed to store the contract above. Do not rewrite or discard old rows. Back up the database before migration following project conventions, and test on a representative copy. Track source provenance (`gateway_analytics` vs `log_explorer`) or equivalent existing metadata, so historical coverage and semantic differences are visible. The existing schema and identifiers must be inspected before choosing actual migrations.

### 6.1 Event identity and deduplication

A daily job is at-least-once; local writes must be idempotent. Prefer native identifiers when their uniqueness at the event grain has been verified. Design identity per account/dataset, not globally across four event types.

| Dataset | Candidate identity and caveats |
|---|---|
| DNS | `QueryID` if verified unique; otherwise include event discriminator(s) and timestamp. |
| HTTP | `RequestID` if verified unique; preserve multiple distinct decision rows if the source emits them. |
| Network | `SessionID` is a correlation identifier, not a guaranteed event PK. Use stable event fingerprint / verified native key including timestamp, action, policy and other necessary fields. |
| Session | `SessionID` plus scope, if verified one final row per session; otherwise distinguish separate session records or model documented cumulative updates without double-counting. |

Inspect actual duplicate distributions and validate across overlap windows. Use a versioned canonical serialization for fingerprints: stable property order, exact timestamp precision, null/empty distinctions, stable array handling, account + dataset scope. Fingerprint source event identity before lossy transformations. Do not include import time, page number or mutable enrichment labels. If identically projected rows can represent separate legitimate events, inspect additional source fields or use complete-slice multiset reconciliation (fingerprint + occurrence ordinal from a fully retrieved slice); do not silently collapse their multiplicity. If no lossless method is established, surface this as an unresolved data-quality issue. For session updates, verify whether bytes are final totals or cumulative snapshots before any update logic; never blindly add snapshots. Use transaction-safe unique constraints/upserts where appropriate. Avoid broad `INSERT OR IGNORE` that can hide validation failures. Report new, updated, unchanged, rejected and unresolved rows separately.

Cross-source cutover deduplication must be conservative: compare verified shared IDs and event grain. Do not assume legacy aggregate rows map one-to-one to Log Explorer raw rows. Where old data lacks stable comparable IDs, use a clean non-overlapping cutover boundary and disclose gaps/limitations; do not remove old data simply to avoid duplicates.

### 6.2 Performance and retention

At the owner's earlier observed 40,000–46,000 daily Gateway events, a year's history can reach roughly 14.6–16.8 million Gateway rows before session events. This is a planning estimate, not a measured Log Explorer count. Benchmark actual volume. Reuse existing batch insertion, transaction and query practices. Consider WAL/busy timeout only in accordance with repository setup; use bounded batches (e.g. 500–1000, tuned to actual driver limits), no long-lived remote calls in transactions, and an efficient date-based retention purge in batches. Index timestamps and actual high-value filters (user, device, policy, domain, session ID) based on query plans; avoid indexing every column. Review `EXPLAIN QUERY PLAN` on major queries. Reuse existing aggregates/caches; add incremental aggregate structures only when a demonstrated performance need warrants them. Reconcile changed slices and aggregates atomically or with a durable dirty-window mechanism. Never increment aggregates again on an unchanged replay.

## 7. Analytics contract and existing feature compatibility

Maintain existing DNS/network/HTTP rankings and filters. Add data-service support for session metrics in the existing analytics architecture; use existing UI patterns for any scoped exposure. Do not create fictitious numbers or backfill session bandwidth from DNS/HTTP counts. Surface actual data availability and source-change date. Historical periods without session records show unavailable, not zero usage.

| Insight | Source and calculation |
|---|---|
| DNS request trend, queried-domain ranking | DNS row/event counts by Datetime and QueryName; label as queries, not visits. |
| DNS app/content categories | DNS QueryApplicationIDs / QueryCategoryIDs; distinguish classification from MatchedCategoryIDs. |
| DNS blocks and policy rankings | DNS normalized ResolverDecision + PolicyID/Name; separate resolver-routing policies if collected. |
| DNS health | RCode, ResponseTimeMs, IsResponseCached; correct denominators and measured values. |
| Network firewall events, policy matches | Network Action + PolicyID, preserve distinct events. |
| Ports, protocols, destinations | Network DestinationIP, DestinationPort, SNI, TransportProtocol, DetectedProtocol, DestinationIPCountryCode. |
| HTTP website/URL ranking | HTTPHost and sanitized URL; count HTTP requests, not human browsing sessions. |
| HTTP policy and error trends | HTTP Action, PolicyID and applicable HTTPStatusCode; distinguish policy blocks from origin/server errors. |
| HTTP application and category rankings | ApplicationIDs / CategoryIDs; labels via existing reference data. |
| Active users and devices | Distinct valid UserID / DeviceID within selected interval, with unknown and non-identity traffic handled separately. |
| Upload / download / total | Session BytesSent / BytesReceived / sum; each validated session fact counted once. |
| Bandwidth ranking by user/device | Session byte sums grouped by UserID/DeviceID; unknown bucket. |
| Bandwidth ranking by destination | ResolvedFQDN, fallback SNI, then OriginIP; label host attribution confidence and unknowns. |
| Internet/private service consumption | Session Offramp and validated routing classification; map configured private services by hostname/IP/port/tunnel/virtual network as appropriate. |
| Tunnel and replica usage | Session DestinationTunnelID / DestinationReplicaID and bytes; unknown/not-applicable separated. |
| Session duration and counts | Valid session records and SessionEndTime minus SessionStartTime; not screen time. |
| Network failure diagnostics | TCP ConnectionCloseReason with documented failure categories, not all non-normal closures. |
| TCP/TLS performance | Valid measured durations; count, average, percentiles if existing query/aggregate capabilities permit. |
| Egress policy usage | Session EgressRuleID / Name; do not mix with Gateway firewall policies. |
| Application bandwidth (derived) | Session bytes attributed only after validated correlation to Gateway classification; unclassified/ambiguous buckets. |

Use independent per-dataset counts, not a combined unique-traffic count. Categories may overlap and category totals may exceed event totals; disclose this rather than presenting misleading percentages. For rates, use the correct dataset and eligible population as denominator; zero denominator means unavailable. Policy matches are logged decisions, not necessarily final unique traffic outcomes. Aggregate timestamps in UTC; display in the selected reporting timezone. For session-byte charts, group by end time as completed-session volume, not actual per-hour throughput; long sessions cannot be divided accurately into time buckets from aggregate totals alone.

## 8. Cross-dataset correlation and reference data

Correlate only within the same account. Use `SessionID` between Gateway Network, Gateway HTTP and Zero Trust Network Session, after verifying real samples. A session can map to zero, one or multiple Gateway records. Keep unmatched events; no inner join that discards blocked or incomplete records. DNS `QueryID` is not `SessionID`; DNS-to-session matching by device, domain, resolved IP and time is heuristic only. Do not present it as a guaranteed relationship.

For bandwidth analytics, first establish one authoritative session fact per validated session grain and then calculate total bytes. Aggregate/resolve candidate application classification before joining byte facts; do not sum bytes over one-to-many HTTP or network joins. Example: a 100 MB session with 10 HTTP rows is still 100 MB, not 1,000 MB. For mutually exclusive app rankings, attribute only when a documented deterministic rule yields one credible app; otherwise use an ambiguous or unclassified bucket. Multi-label category analytics may overlap, but must never be advertised as additive totals. Cross-dataset policy correlation must not replace original event-level policy details.

Reuse existing CloudGate reference synchronization and caches. Validate current API coverage and ID types before dropping descriptive fields. Read:

- [List Gateway rules](https://developers.cloudflare.com/api/zero-trust/gateway/rules/methods/list/)
- [Get Gateway rule](https://developers.cloudflare.com/api/zero-trust/gateway/rules/methods/get/)
- [Gateway categories](https://developers.cloudflare.com/api/zero-trust/gateway/categories/methods/list/)
- [Gateway application types](https://developers.cloudflare.com/api/zero-trust/gateway/app-types/methods/list/)
- [Gateway activity logs and resolver decisions](https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/)
- [Gateway order of enforcement](https://developers.cloudflare.com/cloudflare-one/traffic-controls/order-of-enforcement/)

Do not add extra master synchronization jobs unnecessarily. Use current user/device/tunnel metadata from existing CloudGate services as applicable; maintain historical names for deleted/renamed entities. Validate that `PrivateAppAUD` matches the relevant configured private application's audience rather than assuming it equals an application UUID.

## 9. Cutover and rollback plan

1. Audit existing code/data and prepare additive migrations. Take a verified backup; run migrations in a test copy first.
2. Implement a reusable server-side Log Explorer client, schema/projection validation, dataset adapters and job orchestration. Use existing job and DB abstractions. Test the four read-only API queries before switching writes.
3. Compare counts, policies, timestamps, user/device coverage and sample IDs for a small fixed interval against Log Explorer dashboard/SQL counts. Legacy Gateway Analytics can differ in aggregation and availability; do not demand identical totals without explaining event grain and coverage.
4. Choose a single explicit UTC cutover boundary aligned to an existing scheduled occurrence where practical. Freeze the old ingestion's end boundary, and start new ingestion at the next uncovered boundary. Reconcile overlap only using verified deduplication. On the first new daily run, import the preceding 24-hour window while avoiding overlap with existing historical data; if legacy coverage ends within that window, query the entire primary window for reconciliation, but write only safely deduplicated/new coverage. Report exact legacy/new coverage. For session logs, start at their actual activation/available time and target window intersection. Do not assume a year of upstream history is available.
5. Disable the old ingestion route for scheduled/manual imports upon successful cutover; keep unrelated functionality intact. Do not run both providers as independent production writers for the same interval. Preserve a controlled rollback route only if justified by the existing architecture; no silent automatic fallback. Rollback must not delete already imported history or corrupt coverage checkpoints.
6. Confirm cron retains its original timing and status reporting. Validate replay, error recovery and dashboard drill-downs. Record the cutover boundary and source metadata.

## 10. Observability, privacy and operational safeguards

Record job ID, account identifier (masked if appropriate), scheduled window and actual runtime, dataset, slices attempted/completed, fetched/inserted/updated/unchanged/rejected counts, query durations, retry counts, and failure category. Expose via existing job status UI/logging rather than building an unrelated monitor. A schema problem, missing permissions, partial response or unavailable history must be clearly reported. Do not mark a job successful if any required dataset failed. Record zero as a valid outcome only after a successful, complete query for an enabled dataset. Protect logs behind existing CloudGate authorization rules; do not expose other users' traffic to users who lack access. Treat URLs, email, IP and device data as sensitive. Use parameterized local SQL, vetted remote SQL identifiers and generated RFC3339 bounds; do not forward arbitrary client-supplied SQL to Cloudflare. Apply retention to any staging and diagnostic data too.

Cloudflare pricing is not part of this implementation. The owner's historical ~1 GB/month observation does not establish a contractual future free allowance. No billing-related assumptions should be hardcoded. If account configuration or access prevents the fourth dataset from being queried, report it to the owner rather than automatically subscribing or changing service settings. Relevant references: [Log Explorer pricing](https://developers.cloudflare.com/observability/logs/log-explorer/pricing/) and [Observability pricing](https://developers.cloudflare.com/observability/pricing/).

## 11. Implementation checklist and acceptance tests

Required tests (use the project's existing test framework and sanitized or mocked fixtures; exercise actual API only using authorized existing configuration):

- [ ] All four datasets queried via account-level Log Explorer POST; SQL is plain text, not JSON. Authorization and credentials remain server-only. No scheduled or manual log imports call the former Gateway Analytics endpoints after cutover.
- [ ] Schema discovery distinguishes dataset type vs instance ID, verifies enabled fields and actual primary timestamp; missing optional field warns, missing core field fails affected dataset clearly. Query response handles lowercased keys and real response data types.
- [ ] Existing daily cron time/timezone unchanged; one primary half-open 24-hour window shared across all four datasets. Event at exact start included; event at exact end excluded and included in next run. Test UTC and configured local-time conversion.
- [ ] Scheduled run delayed or retried does not shift target window; missed windows catch up within available upstream history; unrecoverable intervals reported.
- [ ] Test empty results, 999/1000/1001 rows (if configured limit 1000), saturated interval, multiple rows sharing a timestamp, large result, and ambiguous pagination; no silent truncation. Verify counts against actual source for sample windows.
- [ ] Test 429 with Retry-After, 507/resource failure with smaller slices, network timeout, malformed response, API success=false, 400/401/403, and one dataset failing while others succeed. Checkpoints never advance incorrectly.
- [ ] Test rerunning the same window, partial retry, late arrival, job restart, concurrent manual and scheduled import, and cross-source cutover. No duplicate rows or doubled aggregates; distinct events sharing a session remain intact.
- [ ] DNS resolver decisions correctly normalize known allow/block/override values and unknowns; retain policy names and IDs; nulls do not produce fabricated values. Verify array handling, boolean false, numeric zero and large integers.
- [ ] Test long-running session ending after its start-day import, nanosecond timestamp preservation, null/unknown session timestamps, non-TCP close reason, and possible repeated session records. Document verified reporting grain.
- [ ] Session bandwidth direction validated (client-to-origin upload, origin-to-client download). One-to-many network/HTTP correlation does not multiply byte counts. Unknown and ambiguous traffic retained; no fake app bandwidth.
- [ ] All existing historical logs remain available, existing log/search filters and rankings continue working, schema migration succeeds on a representative populated copy, and retention continues to remove only expired records.
- [ ] No unapproved dataset config changes, subscriptions, credential changes, extra cron schedules, or unrelated feature refactors. Sensitive URL parameters/credentials are protected; operational logs contain no secrets.
- [ ] Performance smoke test at realistic daily volume and representative historical table size; record wall time, rows processed, local storage growth and any bottlenecks. Optimize only measured bottlenecks.

## 12. Deliverables expected from Codex

Implement and test the code changes. Supply a concise completion summary containing:

1. Files changed and former endpoint call sites replaced.
2. Actual dataset schemas/timestamp fields observed, selected field lists including compatibility extras, and any unavailable fields.
3. Existing table mappings, additive migrations, indexes and preservation of history.
4. Daily scheduler, time-slicing and replay behavior, deduplication strategy and exact cutover boundary.
5. API request/response fixtures (sanitized), counts/reconciliation evidence, test results and remaining blockers.
6. Any necessary owner-side steps (e.g. enable network-session dataset or grant read permissions), with official URLs. Do not claim a live API test was successful if credentials or dataset access were unavailable.
7. Any changes in metric definitions due to raw-event vs previous Analytics semantics and documented coverage limitations.

The implementation is complete only when the existing daily ingestion flow reliably retrieves and persists all available required raw records for all four enabled datasets, retains historical data and existing functionality, and can safely recover from repeated, missed or partially failed runs.
