# CloudGate | SQLite DNS log scalability and optimization

**Status:** Implementation brief for an AI coding agent working on the existing CloudGate repository
**Target:** Windows-hosted Next.js / Node.js application, deployed using PM2
**Decision:** Retain SQLite; optimize the existing implementation rather than replace the database engine.

## 1. Agent mandate

Act as a senior backend engineer with experience in SQLite, Node.js, time-series data and production migrations. Read the repository and its existing instructions before changing code. Audit the implementation, establish a baseline, implement the applicable improvements below, test them, and document the deployment and rollback procedure. Do not merely produce recommendations when a safe, in-scope code change can be implemented.

This document is the source of truth for this optimization task. Existing functional requirements, security controls, and repository conventions remain in force. Examples in this document are illustrative: derive actual table names, field types, API contracts, and library calls from the repository, not from guessed schema or APIs. Do not make claims about existing code until you have inspected it.

## 2. Context and workload

CloudGate fetches Cloudflare Gateway DNS activity using the existing Cloudflare API integration and stores the results in SQLite. It runs on a Windows 11 mini PC (Intel N150, 16 GB RAM), alongside other self-hosted services. Local CPU, memory, disk I/O and maintenance overhead matter. The application is managed using PM2; inspect whether ingestion resides in Next.js, a separate backend, or another process before choosing implementation boundaries.

| Metric | Original workload | Updated planning scenario* |
|---|---:|---:|
| Existing records | 160,000 | 185,722 |
| Database size | Not supplied originally | 202 MB |
| Daily new records | 40,000 | 46,500 |
| Average inserts/sec | 0.46 | 0.54 |
| Retention | 365 days | 365 days |
| Annual retained rows | 14,600,000 | 16,972,500 |
| Estimated annual file size | Depends on schema | 18.46 GB |

*The updated scenario uses the values entered into the preceding storage calculator; these are planning inputs, not independently verified measurements. 18.46 GB is a decimal-unit linear extrapolation: `202 / 185722 * 16972500 / 1000`. Verify whether 202 MB represents the log database alone, all database tables, WAL files, or allocated space; extrapolate using actual measurements. The estimate is not a storage cap and excludes additional maintenance/backup headroom. Use approximately 17 million rows for the representative load test and consider a 20 million row stress test if practical. A rolling 365-day retention policy is mandatory; preserve the existing definition of one year if it intentionally differs and flag the discrepancy before changing behavior.

### Goals

- Sustain continuous ingestion without missing records, accidental duplication, or long application stalls.
- Keep existing log browsing and filtering responsive at full retention volume.
- Avoid repeated full-history scans for routine dashboard queries where exact summaries can serve them.
- Enforce retention efficiently and allow SQLite to reuse freed space.
- Preserve application behavior, existing log data and security boundaries through upgrades and restarts.
- Provide measurable performance evidence, not claims based on SQLite's theoretical maximum size.

### Non-goals / scope guardrails

- No PostgreSQL, DuckDB, ClickHouse, Redis, external queue, or new database server for this task.
- No monthly database sharding or partitioning unless later explicitly approved; one dedicated log database is the preferred target if separation is safe.
- No UI redesign, new dashboards, browser-history inference, new Cloudflare integrations, new access-management features, or unrelated refactoring.
- Do not drop fields, truncate logs, alter the existing supported filters or log semantics, or reduce retention to improve performance.
- Do not label DNS activity as browsing history or infer that a DNS query represents an intentional website visit.
- Do not change authentication, authorization, Cloudflare credentials, deployment topology, or existing backup retention without a demonstrated requirement and explicit approval for material changes.
- Avoid introducing dependencies when the existing SQLite driver and runtime are adequate. If a compatible driver upgrade is required for correctness, document and test it.
- Never run destructive migrations, large synthetic benchmarks, or aggressive maintenance against the live production database. Do not silently execute a production cutover.

## 3. Phase A: repository and database audit (required first)

Identify and record:

1. Node.js, Next.js, backend framework, ORM/query builder, SQLite driver and actual embedded SQLite version (`SELECT sqlite_version();`). The installed CLI version is not proof of the version loaded by Node.js.
2. PM2 ecosystem/process configuration, process count, ingestion schedule, overlapping job behavior, restart behavior, application working directory and persistent data directory.
3. Existing database files and ownership; table DDL, indexes, primary keys, constraints, foreign keys, triggers, migrations, timestamp storage and units, and relationship between DNS logs and core configuration.
4. Actual Cloudflare endpoint/dataset, fetch ordering, page/cursor handling, event identity, late arrivals, retries, deduplication and persisted ingestion watermark/checkpoint behavior. Verify any assumptions about API semantics against the implemented integration and official documentation.
5. All routes, services and scheduled jobs reading/writing logs. Identify the real dashboard metrics, query patterns, filter combinations, sort orders, pagination API, count queries, and data export behavior if already supported.
6. Actual log file size, WAL file size, page count, page size, freelist pages, current row count, date range, and distribution of domain/device/action values. Separate fixed-size application data from log growth in estimates.
7. Existing backup/restore workflow, retention implementation, maintenance procedures, test coverage and known production issues.

Read-only diagnostic examples (use the actual connection and names):

```sql
SELECT sqlite_version();
PRAGMA journal_mode;
PRAGMA synchronous;
PRAGMA busy_timeout;
PRAGMA page_size;
PRAGMA page_count;
PRAGMA freelist_count;
PRAGMA index_list('dns_logs');
```

Use `EXPLAIN QUERY PLAN` for real queries with representative filters, and record latency and resource usage on a safe copy. Avoid exhaustive production scans just to establish a baseline. Document whether each recommended improvement is already implemented, necessary, redundant or incompatible. Reuse existing good work.

## 4. Phase B: database boundaries and safe migration

Preferred logical layout (names are examples):

```text
<persistent-data-directory>/
  cloudgate.db        # core settings and existing configuration data
  cloudgate-logs.db   # DNS raw logs, log-specific ingestion state, summary tables
```

- If logs are already in a dedicated SQLite database, keep that design.
- If mixed with application settings, implement separation only after checking foreign keys, joins, transaction boundaries, existing backup tooling, and migration risks. Keep raw logs, their ingestion checkpoint and dependent summaries together where practicable so that related writes can commit atomically.
- In WAL mode, SQLite does not provide atomic commits spanning multiple attached database files. Do not split a transaction that requires all-or-nothing semantics without a correctness-preserving redesign. Do not add distributed transaction machinery. If separation cannot safely preserve behavior, keep a single database for now and report why.
- Use configurable, absolute Windows paths on a local SSD/NTFS, outside `.next`, build output, temporary folders and the Git working tree if appropriate. Do not use SMB/NAS shares for a live WAL database. Protect the data directory using existing OS permissions and service identity.
- Retain versioned schema migrations and ensure only one process applies them. Never reset production data on startup or create an empty fallback database when the expected path is missing after a deployment.

### Migration and cutover plan

Develop and test against a disposable snapshot. For production, prepare an explicit maintenance/cutover plan for operator approval:

1. Preflight: confirm disk space, database health, runtime compatibility, source/target paths, and recoverable SQLite-aware backup. Estimate how long the migration can take relative to the API's source availability window.
2. Pause relevant writers and readers as required. Ensure PM2 restarts cannot accidentally resume ingestion during migration. Use the real service ownership model.
3. Copy logs and necessary metadata using a safe migration method, preserving IDs, timestamps, nulls, payloads, and supported query semantics. Build required indexes and summaries using bounded work.
4. Validate row counts, oldest/newest timestamps, representative records, distinct identity counts where meaningful, and aggregate reconciliation. Run integrity checks; verify ingestion checkpoints and existing core application data.
5. Switch paths/configuration only after validation. Resume the application, catch up missing fetch windows with existing API constraints and verify ingestion and dashboard results.
6. Keep the original database and validated backup until the operator approves cleanup. Document how to roll back without losing new post-cutover logs; a simple revert to a stale snapshot is not sufficient once new ingestion has occurred.

Do not silently delete old log tables or files; final production cleanup requires approval.

## 5. Phase C: SQLite connection, concurrency and durability

### SQLite version safety gate

Before adopting or expanding WAL, verify the actual SQLite engine loaded by each relevant process. SQLite documented a rare WAL-reset corruption race affecting versions through 3.51.2. It was fixed in 3.51.3 and later, with backports in 3.44.6 and 3.50.7. Use a supported runtime containing the fix (or a verified vendor backport). Prefer a compatible maintained release. Verify the runtime after dependency changes, not only package versions. If this is blocked, report the risk and do not broaden WAL concurrency on an affected engine.

Official reference: https://sqlite.org/wal.html#the_wal_reset_bug

### Connection policy

Recommended starting settings, subject to driver/runtime verification:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA busy_timeout = 5000;
```

- Verify WAL mode was actually accepted. Set journal mode as part of controlled database initialization, not repeatedly on every HTTP request.
- Apply connection-specific settings on all applicable connections. Preserve foreign key enforcement where used. Verify ORM/driver behavior and its existing busy handler configuration.
- Prefer `FULL` durability initially. Do not switch to `NORMAL` without explaining the power-loss trade-off and obtaining approval for the durability change. Do not use `OFF` for journal or synchronous settings.
- SQLite has one writer at a time per database. WAL improves reader/writer coexistence; it does not enable parallel writers.
- Reuse managed connections in the Node.js server runtime. Do not access the database from the browser or Next.js Edge runtime. Do not create uncontrolled connections per request or hot reload.
- Serialize ingestion and retention writes within the existing process architecture. Ensure only one active scheduled ingestion owner across PM2 instances, restarts and development reloads. An in-memory flag is insufficient across processes; use a single designated worker or existing robust coordination if needed.
- Keep transactions short. Do not hold a write transaction across HTTP calls, sleeps, retry delays, or unrelated asynchronous work.
- Handle `SQLITE_BUSY` with bounded retries/backoff for retry-safe operations, preserving transaction semantics. Never retry indefinitely or swallow failures.
- Keep automatic checkpointing enabled initially; monitor WAL growth and checkpoint results. Avoid long-lived read transactions, especially during streaming/export. Consider manual checkpoints only when measurements show a need. Do not manually remove `-wal` or `-shm` files.
- Do not blindly tune cache size, mmap, temporary storage, page size or auto-vacuum. Measure on the target hardware and document trade-offs.

## 6. Phase D: ingestion correctness and throughput

Keep the existing Cloudflare API endpoint, data coverage, schedules and retry policies unless the audit demonstrates a specific defect. Do not increase API frequency just because the local database is faster.

- Fetch outside the transaction. Validate and map records using the existing schema and documented API behavior.
- Insert with prepared/parameterized statements in transactions, starting with roughly 1,000–5,000 records per batch. Tune against actual batch sizes, latency and WAL growth; a smaller API response need not be buffered to reach the target.
- Respect SQLite's bound parameter limits; prepared single-row statements executed repeatedly within one transaction are acceptable. No one-transaction-per-row ingestion.
- Deduplicate using a verified stable source event identifier or established correct identity rule. Scope uniqueness appropriately to source/account if necessary. Do not assume domain + time + device uniquely identifies a DNS event. Distinct legitimate queries can share these values.
- If the API exposes no reliable unique identity, document limitations, preserve legitimate multiplicity, and avoid silently adding a lossy unique constraint. Prefer verified pagination/watermark semantics. Do not claim exactly-once ingestion without evidence.
- Prefer targeted `ON CONFLICT` handling for the verified unique key rather than blanket `INSERT OR IGNORE`, which can hide unrelated constraint failures.
- Persist progress only after corresponding raw data and any transactional summary effects commit. Prefer colocating ingestion state with raw logs. A failed batch must not advance the checkpoint beyond durable data. Handle retry, overlap, late-arriving events, ordering and crash recovery without skipped intervals.
- Reject or report malformed records according to existing behavior; do not silently coerce timestamps or discard unknown values. Apply the retention boundary consistently to backfill and late arrivals.
- If a synchronous SQLite driver is already used, measure Node.js event-loop delay. Move genuinely heavy DB work into an existing backend worker or a bounded worker thread if needed; avoid building a new service without justification. A Promise wrapper alone does not make synchronous SQLite operations nonblocking.

## 7. Phase E: indexes and query optimization

Design indexes from actual WHERE predicates, ordering, joins, and cardinality. Suggested starting patterns (illustrative column names only):

```sql
CREATE INDEX idx_dns_time_id ON dns_logs(timestamp DESC, id DESC);
CREATE INDEX idx_dns_domain_time_id ON dns_logs(domain, timestamp DESC, id DESC);
CREATE INDEX idx_dns_device_time_id ON dns_logs(device_id, timestamp DESC, id DESC);
CREATE INDEX idx_dns_action_time_id ON dns_logs(action, timestamp DESC, id DESC);
```

Create only those justified by real queries. The time index supports retention and chronological browsing; domain/device/action indexes are conditional on the corresponding filters. Match index ordering and collations to existing query semantics. Reuse existing equivalent indexes. If `id` aliases SQLite rowid, the planner may already satisfy some tie-break ordering using existing indexes; verify before adding redundant indexes. Preserve indexes supporting uniqueness and integrity.

- Store and compare timestamps consistently in UTC using the existing sortable representation (integer epoch with documented unit, or fixed-width normalized UTC text). Do not change existing types without a lossless, tested migration.
- Use bounded time-range predicates (`timestamp >= ? AND timestamp < ?`) where the existing request provides a date range. Avoid wrapping indexed columns in functions or casts when equivalent bound values are possible. Do not silently narrow user-selected ranges.
- Select only fields needed by an existing list or metric; retain full detail functionality. Avoid unnecessary JSON parsing and per-row secondary lookups.
- Preserve case sensitivity, wildcard, search and category semantics. A leading-wildcard substring search is not automatically accelerated by a standard B-tree. If such a filter is expensive, benchmark and report it rather than silently changing its behavior or introducing FTS without approval.
- Use parameterized SQL and allowlisted sort fields; no string interpolation of untrusted inputs.
- Verify plans using `EXPLAIN QUERY PLAN` and timings with realistic cardinality. An intentional scan may be appropriate for some analytical queries; avoid unnecessary scans in routine interactive queries. Check index size and insert overhead before/after.
- Use `PRAGMA optimize` according to the actual SQLite version and connection lifecycle after schema/index changes and periodically where appropriate. Do not force repeated whole-table ANALYZE without evidence.

## 8. Phase F: server-side pagination and bounded queries

Never load millions of rows into Next.js memory or send them to the browser for pagination. Prefer keyset/cursor pagination for chronological browsing, especially at deep positions. A deterministic ordering must use a unique, stable tie-breaker.

Example for non-null timestamps and unique IDs:

```sql
-- First page (apply identical existing filters to both queries)
SELECT id, timestamp, domain, device_id, action
FROM dns_logs
WHERE timestamp >= ? AND timestamp < ?
ORDER BY timestamp DESC, id DESC
LIMIT ?;

-- Subsequent page
SELECT id, timestamp, domain, device_id, action
FROM dns_logs
WHERE timestamp >= ? AND timestamp < ?
  AND (timestamp, id) < (?, ?)
ORDER BY timestamp DESC, id DESC
LIMIT ?;
```

- Use the matching index and existing filter conditions; handle null ordering if present. For other supported sort orders, use corresponding stable cursors or retain compatible bounded offset behavior where necessary.
- Validate cursors, bind them to the same filter/sort context, cap page size using existing limits or a documented safe default, and fetch one extra row for `hasMore` if useful. Preserve authorization and tenant/account filters on every page.
- Preserve existing UI and API contracts. If existing controls require random page access or exact total counts, do not silently remove them; add backward-compatible cursor support where practical and document limitations. Coordinate any incompatible change with the owner.
- Avoid repeated expensive `COUNT(*)` where the same exact result can be obtained from maintained summaries. Do not replace exact counts with approximations without explicit approval. Preserve filter-specific count semantics.
- Define behavior for newly arriving and expiring logs during browsing. Keyset pagination is not automatically a point-in-time snapshot; test equal timestamps and concurrent inserts, and use a consistent upper-bound if the existing feature requires it. Avoid holding transactions open across HTTP requests.
- Existing exports, if present, should use bounded iteration/streaming and not accumulate the full year in memory. Respect existing access controls and output contracts.

## 9. Phase G: exact pre-aggregated analytics

Implement only for metrics already exposed by CloudGate and shown by profiling to benefit. Keep the existing dashboard UI. Raw DNS logs remain the source of truth. Candidate summary structures:

| Example table | Grain | Supports (only if already present) |
|---|---|---|
| dns_hourly_stats | UTC hour | Query volume and action trends |
| dns_daily_stats | UTC day | Daily totals and blocked/allowed counts |
| dns_domain_daily_stats | Day + existing domain identity | Top queried domains |
| dns_device_daily_stats | Day + existing device identity | Device activity |

These are examples, not mandatory table names or requirements to implement all four. Add dimensions only as needed by existing filters. Global hourly totals have at most 8,760 buckets per 365 full days (boundary buckets may add one); domain/device counts depend on cardinality. Do not build an unnecessary high-cardinality cube.

### Correctness requirements

- Use the same definition of a DNS record, action, domain, device, category and time zone as existing queries. Preserve unknown/null categories and action semantics; do not assume all actions are just allowed or blocked.
- Choose one consistent approach: (a) update exact summaries transactionally using only successfully inserted/deleted raw records, or (b) mark affected time buckets and rebuild them idempotently using indexed range queries, with durable progress and recovery. Do not combine conflicting incremental and rebuild logic.
- Retries and duplicate deliveries must not double count. Handle late arrivals and retention deletes. For a partially expired day/hour, recompute or decrement the affected bucket; do not retain counts for expired raw logs unless existing product semantics explicitly require historical aggregates beyond raw retention.
- Preserve results for arbitrary existing time ranges and filter combinations. For non-aligned ranges, use exact complete-bucket summaries plus raw edge intervals with no gaps or overlap. If dimensions are insufficient or metric is non-additive (e.g. distinct domains), use a correct query or a verified exact summary strategy; never add daily distinct counts to get annual distinct counts.
- Use UTC storage; honor the existing presentation timezone (including local-day grouping) rather than silently redefining the dashboard's day boundaries. Fall back to a correct query when bucket alignment cannot produce exact results.
- If using asynchronous aggregation, keep durable dirty-bucket state, define freshness semantics consistent with existing behavior, and fall back to raw queries or include the pending data correctly until summaries are complete. Do not quietly display stale or zero totals during backfill.
- Backfill existing history in bounded, resumable, idempotent work. Record progress; reconcile against independent raw queries. Ensure concurrent ingestion cannot be lost or counted twice during backfill. Build only the summaries actually used.

## 10. Phase H: 365-day rolling retention

Retain all records inside the approved rolling window. Compute the cutoff once per cleanup run, using a consistent UTC clock and timestamp units. For a rolling 365-day policy, cutoff is `now - 365 * 24 hours`; delete only timestamps strictly older than the cutoff. If the existing product defines a calendar-year policy, flag that before changing it.

Use an indexed, bounded deletion loop. Example:

```sql
DELETE FROM dns_logs
WHERE id IN (
  SELECT id
  FROM dns_logs
  WHERE timestamp < ?
  ORDER BY timestamp, id
  LIMIT ?
);
```

- Start with batches around 5,000 and tune based on measurements. Each batch has its own transaction. Use the actual primary key (including composite keys if needed) and preserve foreign key semantics.
- Schedule cleanup daily using the existing scheduler/worker; prevent overlapping runs and allow ingestion between batches. For a large overdue backlog, bound work per run and make it resumable, without silently leaving expired data indefinitely. Log cutoff, deleted counts, failures, duration and outstanding backlog where practical.
- Reconcile summaries with the deleted raw rows using the selected strategy. Ensure a retried or interrupted cleanup is safe. Test exactly at the cutoff and with late events outside retention.
- SQLite normally reuses freed pages; a file may remain near its high-water size. This is expected and not itself a defect. Do not schedule daily `VACUUM` or automatically switch auto-vacuum mode. Use full `VACUUM` only after measured need, sufficient space, backup and an approved maintenance window. Keep database and WAL sizes under observation.

## 11. Phase I: backup, recovery, observability and security

- Use the SQLite Online Backup API (or the driver's verified equivalent), or `VACUUM INTO` for a consistent snapshot where appropriate. Do not copy only the live `.db` file in WAL mode. Do not copy independent live DB/WAL files and assume they represent a consistent snapshot.
- Integrate with existing Windows backup automation. If using multiple DB files, ensure consistency across them when the application depends on coordinated state; quiesce writes if necessary. Retain the existing backup schedule/retention unless approved changes are needed. Verify restores against isolated copies. Never expose DNS history or credentials in source control, diagnostic fixtures or logs.
- Plan space for main file, indexes, WAL, migration copies, backup snapshots and occasional rebuilds. Approximately 37 GB (2 × the 18.46 GB planning estimate) is only an initial working-space illustration; it is not a guarantee that backup and migration operations will fit. Compute required space from actual sizes and operation-specific requirements.
- Reuse existing telemetry/logging rather than adding a new UI or monitoring stack. Record ingestion rows fetched/inserted/duplicates/failures where measurable, checkpoint lag, ingestion duration, database/WAL sizes, retention results, summary freshness, busy errors, and key query latencies. Log aggregate operational data without exposing sensitive domain names or credentials unnecessarily.
- Handle disk-full, permissions, schema mismatch, unavailable source, database corruption, and interrupted migrations explicitly; no silent database recreation or data loss. Stop advancing checkpoints after failed writes. Document recovery procedures.
- Preserve existing authentication/authorization and account/device scoping. Restrict any new internal methods, maintenance commands and test harnesses from public exposure. Use sanitized or synthetic data for tests.

## 12. Phase J: tests, benchmarks and acceptance criteria

Use the existing test framework and Windows-compatible commands. Keep CI tests lightweight; large-scale benchmarks must be explicit opt-in, target a separate disposable database, accept configurable row counts, and check available disk space before generating data. Do not call the live Cloudflare API to generate synthetic records. Stream/batch data generation rather than constructing millions of objects in memory.

### Test coverage

- Schema migration from a representative existing database, repeat execution/idempotency, failure/rollback, existing core data preservation, and verified restore.
- Fetch/ingest multiple pages and overlapping windows, retry after a failed transaction, restart/reload, invalid records, duplicate handling, legitimate identical-looking events, late arrivals, checkpoint recovery, and concurrent job prevention.
- Pagination first/middle/deep pages, equal timestamps, filter combinations, existing sorts, empty results, invalid cursor and concurrent inserts/deletes. Verify no unintended duplicates or omissions for stable datasets.
- Exact aggregate reconciliation against raw SQL, including late arrivals, duplicate retries, partial buckets, timezone boundaries, null/action semantics, distinct counts if used, partial retention and backfill restart.
- Retention cutoff boundary, expired events, multiple batches, interruption/resume, and concurrent reads/ingestion. Verify retained records are not deleted.
- Busy handling, concurrent dashboard and ingestion, simulated write failure/disk-full where safe, WAL growth/checkpoint behavior, graceful restart and authorization regression tests.

### Benchmark design

Run baseline and optimized queries on comparable data/hardware. Use the actual query patterns and realistic timestamps, record sizes, domain/device cardinality, action distributions, repeated values and data skew observed in the audit. Use seeded synthetic data or sanitized representative fixtures. Recommended scale steps:

| Stage | Records | Purpose |
|---|---:|---|
| Baseline | Current actual size | Reproduce existing behavior |
| Intermediate | 1,200,000 | Check early growth |
| Full retention | 14,600,000 minimum; prefer 16,972,500 | Primary design validation |
| Optional stress | 20,000,000 | Growth buffer, if resources allow |

Measure cold/warm runs separately where practical; describe methodology and run count. Measure p50/p95 latency for existing log list, common filtered queries, deep pagination, dashboard metrics, ingestion batches, and daily retention. Include simultaneous ingestion + reading. Record CPU/RAM, Node.js event-loop delay where relevant, disk sizes, WAL growth, and lock errors. Capture representative query plans. Compare results and resource costs, not just execution speed.

No absolute latency SLA has been provided by the owner. Propose measurable targets from the baseline and actual hardware, flag them as proposed, and report measured results rather than inventing success thresholds. At minimum, show that sustained ingestion exceeds observed demand with margin, routine interactive queries do not exhibit avoidable full-history work, data correctness is preserved, and maintenance remains bounded. Do not claim the production mini PC has been benchmarked unless tests actually ran there. If the full-volume test cannot be executed, state the precise blocker, highest tested scale, results and an exact reproducible command for the owner to run.

### Definition of done

- [ ] Existing repository/schema/API behavior audited and findings documented.
- [ ] SQLite retained; database separation implemented if safe, or exception justified.
- [ ] Actual SQLite runtime version verified; safe WAL policy and connection lifecycle validated.
- [ ] Ingestion uses bounded transactions and durable, correct checkpoint/retry behavior.
- [ ] Indexes justified by real plans and measured, with no unnecessary duplicates.
- [ ] Existing browsing uses bounded server-side queries; deep pagination improved where compatible.
- [ ] Existing expensive analytics optimized with exact summaries where justified; reconciled with raw data.
- [ ] Rolling 365-day cleanup is bounded, resumable and correct.
- [ ] Backup/restore and migration/rollback procedures tested on disposable data.
- [ ] Functional and security regressions checked; existing UI and unrelated features unchanged.
- [ ] Representative benchmark harness and actual results (or clearly identified unexecuted tests) delivered.
- [ ] Windows/PM2 deployment instructions, configuration changes and remaining risks documented.

## 13. Required agent deliverables and execution order

Follow the repository's own agent instructions and documentation conventions. Produce a concise audit/implementation plan first, then proceed with safe in-scope code changes and tests without repeatedly asking for confirmation. Stop for approval only when a destructive production operation, incompatible product change, credential access, or material architecture/scope decision is required. Do not treat this brief as authorization to modify live services or deploy.

Deliver in the repository:

1. Audit findings and architecture decision, including actual database schema/driver, changed query paths and why each change is justified.
2. Implemented code and versioned migrations, plus configuration examples if needed (no secrets).
3. Tests and an opt-in benchmark harness with documented Windows commands.
4. Measured before/after report, including data sizes and query plans, incomplete tests and assumptions.
5. Deployment, backup, restore and rollback instructions specific to the actual PM2 processes and repository. List any downtime requirements and post-deployment verification steps.

Final agent report must distinguish implemented vs already present vs deferred, summarize changed files and test results, and explicitly disclose unresolved risks, missing evidence, deviations from this brief, and choices made without user guidance. Do not manufacture benchmark numbers or claim production deployment occurred.

## 14. Official references

Consult these upstream documents alongside the installed driver/ORM documentation. Verify applicable version-specific behavior before changing production code.

- SQLite limits: https://sqlite.org/limits.html
- WAL and WAL-reset fix: https://sqlite.org/wal.html
- SQLite 3.51.3 release: https://sqlite.org/releaselog/3_51_3.html
- PRAGMA settings: https://sqlite.org/pragma.html
- Transactions: https://sqlite.org/lang_transaction.html
- Query planner: https://sqlite.org/queryplanner.html
- EXPLAIN QUERY PLAN: https://sqlite.org/eqp.html
- Row-value comparisons and scrolling-window queries: https://sqlite.org/rowvalue.html
- UPSERT: https://sqlite.org/lang_upsert.html
- VACUUM: https://sqlite.org/lang_vacuum.html
- Online Backup API: https://sqlite.org/backup.html
- Attached database transaction limitations: https://sqlite.org/lang_attach.html
- Cloudflare Gateway DNS dataset: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_dns/
- Cloudflare Gateway analytics: https://developers.cloudflare.com/cloudflare-one/insights/analytics/gateway/

**Architectural principle:** Optimize the workload, not the database engine for its own sake. Reconsider a different engine only if measured concurrency, analytics, backup/recovery or deployment requirements cannot be met with the optimized SQLite design. That migration is outside this task.
