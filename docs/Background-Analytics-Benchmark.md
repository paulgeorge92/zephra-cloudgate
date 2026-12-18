# Background analytics benchmark

Run the disposable benchmark from a source checkout with generated Prisma Client:

```powershell
node scripts/benchmark-background-analytics.js data/data.db
node scripts/benchmark-background-analytics.js --synthetic 17000000
node scripts/benchmark-background-analytics.js --synthetic-dense 120000
```

The first form uses SQLite's backup API to copy the selected database into a temporary directory. The second creates synthetic DNS facts in a new temporary SQLite database, with 35 user labels, 120 device labels, 40 policy IDs, mixed Allow/Block decisions and varying hostnames over 360 days. The dense option places the synthetic facts within one day. All forms migrate and build only the temporary database, reconcile raw and derived DNS counts, run `quick_check`, sample the aggregate ranking query and exact 24-hour interval, and remove the temporary directory. The multi-day fixture also measures two exact long-range API queries against raw SQL counts. The script checks available disk space before synthetic generation. It does not change the source database or call Cloudflare.

## Measurements on 2026-12-17

Benchmark host: Intel Core Ultra 5 125H, 18 reported logical CPUs, 16 GiB RAM, Windows x64, Node 24.22.1, SQLite 3.53.2. These are wall-clock measurements on this development machine, not the intended N150 production server. Timing includes local Prisma query execution and serialization but excludes HTTP and browser rendering. Cache state was not isolated beyond reporting the first query separately.

| Input | Dates | DNS parity | Build total | Daily build p95 | Query samples | SQLite before → after |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Local copy | 5 | 163,427 = 163,427 | 4.384 s | 1.229 s maximum | 54.26, 8.43, 7.22, 8.17, 6.92 ms | Not comparable; source already had derived tables |
| Synthetic | 360 | 1,200,000 = 1,200,000 | 112.434 s | 400 ms | 526.15, 370.32, 383.02, 339.5, 332.57 ms | 503.9 MB → 2,181.4 MB |
| Synthetic | 360 | 17,000,000 = 17,000,000 | 671.057 s | 3,294 ms | 1,021.43, 393.06, 388.16, 371.14, 367.49 ms | 7,167.5 MB → 11,396.2 MB |

The 17 million record run produced 86,400 daily core rows and 3,878,255 dimension rows. Its maximum daily build was 5,655 ms. All 360 partitions published, the source and derived DNS event counts reconciled exactly, and SQLite `quick_check` returned `ok`.

With the exact-range code, a disposable 120,000-row dense DNS fixture put all rows in one 24-hour interval. The worker counted all 120,000 rows exactly and took 1,848.64 ms for the boundary calculation; the measured daily builds took 674 and 1,534 ms. SQLite `quick_check` returned `ok`. A separate 120,000-row fixture spread across 360 dates produced 119,775 rows in the selected non-midnight long range. Both exact API samples matched that raw count and took 800.03 and 692.04 ms, including worker startup and Prisma query execution. These runs did not measure HTTP transport, concurrent imports, or all four datasets at scale.

## Interpretation and limits

The wide dimension table added approximately 4.23 GB to the 17 million row synthetic database. This is material storage overhead, so the production host needs headroom for a full backup, aggregates, and SQLite temporary/WAL files. Cardinality matters: the 1.2 million row fixture was relatively sparse per day and produced 1,372,766 dimension rows, while the 17 million row fixture repeated the same hosts and identities more often. The script reports actual row counts and bytes; do not extrapolate a fixed compression ratio.

The 365-day ranking query met the one-second target on warm runs on this machine and exceeded it by 21 ms on the first run. The benchmark contains only DNS events, with no HTTP, Network or session corpus at similar scale. It does not measure concurrent import, PM2 load, event-loop delay, production N150 hardware, API transport, browser rendering, or all member/device filter combinations. Those remain deployment checks. No percentile latency result was fabricated for those paths.

## Gate U1.5 multi-source measurements (2026-12-17/18)

See [U1.5 completion report](Analytics%20UI/U1.5-Completion-Report.md#performance-and-resource-utilization) for actual 365-day, four-source prototype-compatible API and concurrent worker measurements. Reproducible command: `node scripts/benchmark-analytics-readiness.js 1200000` (the denser category fixture was run with `365000`). All source counts reconciled. The denser fixture demonstrated substantial dimension storage growth and a 365-day ranking p95 of 1.424 s, above the one-second target. These are development-host measurements, not a full-scale production readiness claim.
