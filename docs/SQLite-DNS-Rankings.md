# SQLite DNS blocking policy rankings

LOG-15 implements the first ranking optimization from the [SQLite optimization brief](CloudGate-SQLite-Optimization.md). It serves the existing Top blocking DNS policies result in the DNS and Overview tabs. Other rankings, filters, the Logs layout, and Cloudflare import settings use their existing paths.

## How it works

- The independent schedule `0 1,13 * * *` runs at 01:00 and 13:00 IST. On startup, CloudGate checks the most recent slot and resumes work when necessary. A persisted lease guards each account across restarts and competing processes. The ranking job reads local data and can run during a period with no successful Cloudflare imports.
- `GatewayDnsRankingHour` stores counts for every blocking policy in an account and UTC hour. A null count payload marks an hour whose events changed. The import marks hours only for inserted events. Retention marks hours only for deleted events. The markers and corresponding event changes commit together. Raw events remain the source of truth.
- `GatewayDnsRankingRefresh` holds the lease, raw-data revision, last completed slot, and snapshots for 24 hours, 7 days, 30 days, and 365 days. Refresh rebuilds at most six hours per transaction and yields between transactions. Committed hours remain available if the process stops mid-refresh. The job rebuilds only missing or invalidated hours and removes summary hours older than raw retention.
- A preset can reuse a snapshot when its requested range still selects the same stored events and the raw-data revision matches. Otherwise, the server merges clean, complete hours with exact counts from raw edges and dirty hours. Cold and widely invalidated ranges can use the raw query directly. Filtered and 90-day requests continue to compute on demand. The existing date controls offer fixed presets. Policy IDs and tie ordering follow the original ranking query. Policy display names still come from the existing labels endpoint.

The Logs page reflects the events CloudGate has stored. An independent refresh can correctly return an empty 24-hour ranking during an import outage. Import coverage and last-import times still describe the availability of source data.

## Upgrade and recovery

The additive `20261209000000_cache_dns_policy_rankings` migration creates two empty tables in the existing SQLite database. The migration preserves raw logs, application records, and import history. It leaves SQLite connection settings and the PM2 deployment model unchanged. Backfill starts after the app restarts. The existing queries can serve requests while backfill runs.

Use the repository’s [PM2 upgrade and recovery instructions](../memory-bank/release.md#update-from-settings-with-pm2). Keep the configured database path, deployed environment, and uploads. The updater takes a SQLite-consistent backup and migrates a copy before activation. For a manual archive upgrade, stop the CloudGate instance, take and verify a SQLite-consistent backup, then run `npm run db:init` with `DATABASE_URL` set to that installation’s intended database before starting the upgraded runtime.

After restart, check the PM2 log for `Refreshed DNS blocking policy rankings` and compare a preset ranking with its underlying filtered events. If the optimized path causes trouble, set `GATEWAY_DNS_RANKING_CACHE=false` and restart the same release. This switches ranking reads back to the original query and pauses background refresh while retaining the current database and its records. Remove the override to reenable it. The prior archive has no migration entry for the new tables. Its startup wrapper can reject the newer history. Use the updater’s rollback before admitting writes, or use the same-release bypass after new data is saved. Restoring an older backup after new writes would discard those writes.

## Reproduce the ranking benchmark

Run from a source checkout with the repository’s dependencies and generated Prisma client. The command uses a new disposable database on the chosen volume, checks free space before allocating data, and generates synthetic events in batches. It uses no existing database or Cloudflare credentials. The default volume is the operating system’s temporary directory.

```powershell
npm run prisma:generate
npm run benchmark:dns-rankings -- --rows 160000
npm run benchmark:dns-rankings -- --rows 1200000
npm run benchmark:dns-rankings -- --rows 16972500 --repeats 3
npm run benchmark:dns-rankings -- --rows 20000000 --repeats 3 --temp-root 'D:\Benchmarks'
```

Use an existing directory with enough free space for the final command. The benchmark compares the original raw DNS blocking-policy aggregation with a reusable preset and an exact rolling request shifted by 15 minutes. It verifies the resulting lists against raw SQL, reports disk size and initial and repeat refresh times, and prints first-run and warm p50/p95 timings. Its first-run values do not imply an empty operating-system disk cache. The harness times this ranking only. It records process CPU, peak RSS, and event-loop delay across the run, including the raw comparison queries.

On a disposable database, `EXPLAIN QUERY PLAN` showed the existing DNS account/time index on the raw query. The rolling summary path used the `GatewayDnsRankingHour` account/hour primary index and used the DNS account/time index separately for each raw edge. SQLite still sorts policy totals, but the rolling query can avoid visiting the raw rows covered by clean hours.

## Verification on December 9, 2026

The production build and all 228 tests passed. Lint reported 13 existing warnings. A fresh `db:init` database matched the Prisma schema, and an upgrade test applied the new migration twice, verified retained DNS rows, core configuration, and import history, and opened the pre-upgrade Online Backup snapshot successfully. The SQLite tests also exercise the independent schedule, an eight-day import gap, dirty and partial hours, duplicate and late inserts, failed write and prune transactions, competing owners, and interrupted refresh recovery.

The synthetic benchmarks ran on Windows x64 with an Intel Core Ultra 5 125H, 16 GB RAM, Node 24.22.1, and SQLite 3.53.2 in rollback journal mode. Warm medians are for a single DNS policy ranking. A shifted request can still reuse the stored ranking when no event enters or leaves its range.

| Synthetic rows | Preset | Raw median | Saved median | Shifted median |
| ---: | --- | ---: | ---: | ---: |
| 160,000 | 30 days | 558.88 ms | 1.41 ms | 1.57 ms |
| 1,200,000 | 24 hours | 251.78 ms | 1.82 ms | 11.93 ms |
| 1,200,000 | 30 days | 4,794.35 ms | 1.85 ms | 1.63 ms |
| 16,972,500 | 24 hours | 102.98 ms | 1.18 ms | 5.14 ms |
| 16,972,500 | 7 days | 671.25 ms | 1.46 ms | 5.13 ms |
| 16,972,500 | 30 days | 2,816.49 ms | 1.30 ms | 8.96 ms |
| 16,972,500 | 365 days | 112,170.11 ms | 1.40 ms | 92.44 ms |

The 1.2-million-row fixture took 7.56 seconds to build its summaries. A repeat refresh took 57 ms and the SQLite file used about 290 KB more space. The complete DNS rankings response still runs other raw aggregations. A separate parity spot check on a disposable copy of the local database with 161,691 DNS rows returned identical results with the feature enabled or disabled. The three full-response timings were 4.69–5.42 seconds with the raw path and 3.87–4.77 seconds with the optimization. This spot check shared the machine with synthetic data generation and measures backend functions without HTTP timing.

The 16.97-million-row fixture used 16.15 GB before the refresh. Its initial summary build took 126.3 seconds and added 4.09 MB to the database. A repeat refresh with no new writes took 128 ms. All four saved and shifted results matched their raw SQL comparisons. The full-volume run used three measured reads per path and two warm samples. For 365 days the warm p95 was 122.84 seconds raw, 1.76 ms saved, and 92.93 ms shifted. Peak RSS was about 293 MiB. The largest event-loop delay was about 123 seconds during a run that included synchronous full-history raw scans. Raw comparisons and other on-demand rankings can still stall the server at this scale. The 20-million stress run, concurrent import throughput, and production PM2 timing and downtime remain unmeasured.
