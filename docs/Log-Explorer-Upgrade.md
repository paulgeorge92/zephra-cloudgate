# CloudGate Log Explorer upgrade

The design follows the [migration brief](CloudGate_Log_Explorer_Migration.md). The daily importer uses the configured Cloudflare account and the existing encrypted Global API Key plus email. Owner configuration stays in [Cloudflare Observability Logs](https://developers.cloudflare.com/observability/logs/log-explorer/manage-datasets/).

## Deploying to an existing instance

1. Verify all four account datasets are enabled in Cloudflare. Choose **Select all** fields and **All events** if full coverage is required. CloudGate reports missing core fields as a dataset failure and optional fields as unavailable. Cloudflare dataset creation time is a lower bound for availability. The API config does not provide a history of when a dataset was disabled or reenabled. Confirm that history with the account owner when investigating a gap.
2. Stop the old CloudGate process and keep it stopped while replacing the installation. Take a SQLite-consistent backup, retain the previous archive, and preserve the instance's environment and uploads. Use the existing Windows, PM2, or Docker update procedure. For a manually managed configuration, run the packaged SQLite initializer against the intended database from the new installation and restart it through the usual entry point. [Release runbook](../memory-bank/release.md)
3. The initializer applies the committed migration with SQLite bundled by better-sqlite3. It changes nullable constraints in place, adds metadata and a session table, and replaces the globally unique event-ID indexes on the three Gateway tables. Validate the upgrade on a representative copy before enabling production writes. The bundled runtime supports these ALTER statements from SQLite 3.53 onwards. Prisma 7.5's standalone migration engine rejected this syntax in a disposable test. Use the repository's supported `npm run db:init` path or packaged startup. The CLI can still compare an initialized database with the Prisma model.
4. At the first run for an account, CloudGate records its cutover instant from the latest existing successful boundary and account-owned legacy row time. The newest stored row contributes its event time plus one millisecond, avoiding an overlap with even partially completed legacy writes. A fresh account starts at the beginning of the first scheduled window. Open **Logs → Import history** to confirm the UTC boundary and any uncovered intervals. Live read-only queries reconcile the interval around cutover. The writer keeps historical rows and imports Explorer rows on the new side of the boundary. The new session dataset has its own activation and coverage.
5. For rollback before Explorer writes, restore the prior application and matching SQLite backup together. After Explorer has written, retain a SQLite-consistent copy of the newer database so those events and the recovery metadata remain available for forward recovery. The former application uses different nullability and event uniqueness assumptions. Keep just one writer active during interchange.

## Schedule and completion

- The daily expression and Asia/Kolkata timezone are retained. All four primary windows share the same intended occurrence and cover the preceding 24 hours. Startup checks for missed occurrences, and catches up to seven scheduled windows per dataset per run. A stopped or interrupted job continues from its last committed slice. Manual imports share an account-level SQLite lease and can extend coverage to the manual cutoff without moving scheduled checkpoints.
- The extractor uses the timestamp identified by the configured dataset schema, UTC bounds, hour-long starting slices, a row count, and a default row request limit of 1,000. Counts at the limit are subdivided. A dense second with a verified count below 10,000 can use a larger response. For 10,000–20,000 events in one second, CloudGate verifies uniqueness of the native identifiers before using a keyset cursor and reconciles the result count after paging. Saturated ranges without a verified key or above this local safety limit remain incomplete. Only a fully validated slice advances the durable cursor. Observed Gateway timestamps use whole-second bounds. Session timestamps are stored with the full precision delivered by the API.
- Recovery uses a 30-day upstream lookup horizon by default and a one-hour overlap from the previous scheduled day. `GATEWAY_LOG_EXPLORER_LOOKBACK_DAYS` accepts 1–365 when the account's retention is known. A full 31-day IST selection requires a longer rolling horizon because the oldest selected day must be available from its midnight. `GATEWAY_LOG_EXPLORER_REPLAY_HOURS` accepts 0–24. A finite horizon limits recovery of late or unavailable events. Selected ranges retain all day/category work across restarts and verify stable source counts against locally stored Log Explorer rows before success. A changed count stays pending for another pass. Log Explorer cannot guarantee retrieval of an unpageable second beyond its 10,000-row response limit; the import reports that Logpush is needed. Coverage gaps are recorded separately from successful empty queries. Local retention stays at 365 days.
- Ingestion uses `POST /accounts/{account_id}/logs/explorer/query/sql` with a plain-text body and `X-Auth-Email` and `X-Auth-Key`. Discovery uses the three read-only dataset routes. Existing DNS, Network, HTTP, and combined read-only API routes call the Explorer adapter. The adapter accepts Unix-second ranges up to 24 hours and bounded page/limit inputs. The combined route has a 200,000-row per-dataset safety limit. Diagnostic logs store the window, dataset, counts, provider status and safe error codes. They exclude credentials and traffic payloads.

## Data and analytics

| Dataset | Storage and key mappings |
|---|---|
| `gateway_dns` | `CloudflareDNSLog`. `Datetime` → `datetime` and indexed milliseconds. `QueryID` → `query_id`. `PolicyID` → `policy_uuid`, `ResolverDecision` → `decision`. Preserve query name, classification arrays, response code, query type, response time, cache flag, resolved IPs and logged names. |
| `gateway_network` | `CloudflareNetworkLog`. `SessionID` → `session_id` for correlation. `Action` → `action_name`, `PolicyID` → `rule_id`, `TransportProtocol` → `transport`. Preserve destination, port, SNI, detected protocol, on-ramp, off-ramp and classifications. Distinct events in a session have separate local IDs. |
| `gateway_http` | `CloudflareHTTPLog`. `RequestID` → `request_id`, `SessionID` → `session_id`, `HTTPMethod` → `http_method_name`, `PrivateAppAUD` → `access_app_aud`. Preserve Gateway status, host, user agent, classifications and destination. New URLs retain scheme, host and path. Historical URL and query detail stays in its original rows. |
| `zero_trust_network_sessions` | `CloudflareNetworkSession`. Store the primary extraction time, session start and end, endpoints, byte counters, protocol, routing, tunnel/replica, egress rule, and measured diagnostics. `BytesSent` is upload, and `BytesReceived` is download. |

The three Gateway tables store source provenance, source time and import time for Explorer records. Native IDs remain available in their own columns. Event IDs derive from the account, dataset, exact source time and stable event fields, with an occurrence number for identical Gateway events in a complete slice. Repeated identical session facts deduplicate. Conflicting records for a single session ID remain stored, and session bandwidth excludes the ambiguous fact. This avoids summing potentially cumulative or overlapping reports. Bytes use SQLite integers and serialize as decimal strings. The UI formats bytes in MiB and GiB.

Logs Overview shows completed-session volume and coverage. `GET /api/v1/logs/session-usage?part=details` adds completion-time buckets, bandwidth by user, device, destination, routing, tunnel, replica, egress rule and application, and measured session diagnostics. Private service attribution requires a matching configured WARP origin, port and tunnel. Application attribution requires a single credible Gateway classification over the related rows. `GET /api/v1/logs/dataset-metrics` reports activity, categories, destinations, Gateway HTTP status and DNS health. The existing traffic filters, paginated history, CSV, policy drill-downs, 365-day cleanup, and independently scheduled DNS rankings run against the same SQLite tables.

## Verification

Run `npm test`, `npm run lint`, and `npm run build`. For a reproducible ingestion benchmark with simulated provider responses, use:

```powershell
node scripts/benchmark-log-explorer.js 46000
node scripts/benchmark-log-explorer.js 46000 C:\path\to\legacy.db
node scripts/benchmark-log-explorer.js 46000 --synthetic-history 17000000
```

The optional existing database is opened read-only and backed up into a disposable directory before migration. The synthetic-history mode also uses a disposable SQLite file. The benchmark verifies source counts, historical sample parity, exact inserted rows and reports file growth and elapsed time. It measures local storage and ingestion, while real Cloudflare latency varies with the dataset, date partitions, API limits and account.

### Observed on December 11, 2026

The existing email and Global API Key authenticated the available-datasets, dataset-list, dataset-configuration, and SQL endpoints. For the UTC window `2026-12-10T19:59:56Z`–`2026-12-10T20:19:56Z`, time-only and date-partitioned Cloudflare counts agreed. The bounded SELECTs mapped and inserted the following records in disposable SQLite. An immediate replay inserted zero additional rows.

| Dataset | Timestamp | Count | Selected fields | Requested fields disabled on this account |
|---|---|---:|---:|---|
| DNS | `datetime` | 501 | 17 | `DeviceName`, `QueryTypeName`, `Protocol`, `SrcIPCountryCode` |
| Network | `datetime` | 63 | 18 | `DeviceName`, `SourceIPCountryCode`, `SourcePort`, `VirtualNetworkID` |
| HTTP | `datetime` | 286 | 20 | `DeviceName`, `SourceIPCountryCode`, `HTTPVersion` |
| Network sessions | `sessionendtime` | 72 | 23 | `DeviceName`, `SNI`, `EgressRuleID`, `EgressRuleName` |

The session sample contained 72 distinct IDs. Those IDs matched 61 of the fetched Network rows and 284 of the fetched HTTP rows. The SQL response used an array with lowercase keys and a dataset name in `result_info`. Observed classification fields arrived as JSON arrays, cache flags as booleans, and byte fields as integers. The sample contained only second-formatted primary timestamps. Regression fixtures also verify 64-bit integers and nanoseconds.

| Windows benchmark | Upgrade and init | Import time | New rows | Main SQLite file growth |
|---|---:|---:|---:|---:|
| Copy with 175,233 historical Gateway events | 234 ms | 8.63 s | 62,100 | 27,676,672 bytes |
| 17,000,000 synthetic historical DNS events | 651 ms | 6.01 s | 62,100 | 0 bytes in this run |

Both simulations used 264 mock requests and 46,000 new DNS, 5,750 Network, 4,600 HTTP, and 5,750 session rows. The second run could reuse pages made available by dropping the former unique indexes. Its historical rows used synthetic abbreviated payloads. These figures measure one local run per scenario. A fresh schema also passed Prisma schema comparison with no differences.
