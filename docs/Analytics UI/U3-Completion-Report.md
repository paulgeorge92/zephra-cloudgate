# Gate U3 — Final Analytics Acceptance

Date: 2026-12-18

## Summary

Gate U3 validation is complete for the development environment. The approved dark Analytics workspace was validated against the production bundle at five viewport sizes, the unavailable-value defect was corrected, and the current development database failure was diagnosed. No production database, backfill, mapping confirmation or deployment was performed.

## Defects resolved

### Unavailable analytics rendered as zero

`src/app/analytics/page.tsx` now treats an unavailable scope as unavailable, not as a valid zero. Overview, Internet Activity, Services, Security and Diagnostics KPI cards render `—` until a published measurement exists. Partial scopes retain known values and display coverage. The coverage panel now distinguishes last log import from last analytics publication and explains when no complete publication exists.

### Mobile analytics overflow

Analytics cards and composition rows now have zero-safe intrinsic sizing and mobile wrapping. The responsive harness found and verifies no horizontal overflow at 320px and 390px widths.

### Development publication failure diagnosis

Read-only inspection of `data/data.db` found raw records (DNS 418,198; Network 44,230; HTTP 28,840; Sessions 29,413), but 17–18 December partitions were failed. Server diagnostics identify `P2021: main.AnalyticsApplicationMapping does not exist`. The committed additive migration `20261217010000_analytics_mapping_readiness` creates that table and queues dirty rebuilds. A disposable copy was migrated successfully and worker builds produced rows; scopes remain stale where source coverage is incomplete. The first Log Explorer window also records an explicit coverage gap, so it must not be represented as zero.

## Browser evidence

The existing responsive-browser harness was run against the production bundle with temporary `playwright-core` and installed Chrome. It verified 31 management routes at 320, 390, 768, 1024 and 1440 pixels, including Analytics, Logs, detail drawers, filters, keyboard/touch interactions, responsive navigation and overflow checks. No browser page errors or failed stylesheets were reported.

Screenshots (synthetic fixture data is used by the harness; these are production-bundle UI screenshots, not prototype images):

- [320 × 640](U3-Screenshots/analytics-320x640.png)
- [390 × 844](U3-Screenshots/analytics-390x844.png)
- [768 × 1024](U3-Screenshots/analytics-768x1024.png)
- [1024 × 768](U3-Screenshots/analytics-1024x768.png)
- [1440 × 900](U3-Screenshots/analytics-1440x900.png)

The harness was adjusted only to select the active Settings tab panel when hidden panels are retained in the DOM; this is test infrastructure, not product behavior.

## Integration and regression evidence

- `npm test -- --runInBand`: 251/251 passed, including disposable SQLite migrations, analytics worker publication, coverage, attribution, revision consistency and API contracts.
- `npm run lint`: 0 errors, 13 pre-existing warnings.
- `npm run build`: passed after allowing Next.js to retrieve its declared Google font assets.
- The backend analytics tests exercise actual service/API reads against disposable SQLite fixtures. Browser route mocks remain limited to the responsive harness; a fully authenticated browser session against a populated disposable server is not claimed as completed.

## Deferred functionality

`ANA-04` records Network Briefing and percentile diagnostics as deferred. Existing `AnalyticsObservation` supports coverage-gated, structured observations (transfer change, repeated block and top local service) and is a suitable future foundation, but it does not currently provide the narrative/network-wide briefing contract. No briefing or percentile aggregation was implemented in U3.

## Production-class performance validation

Intel N150 validation is waived for this release at the user's direction and is recorded as a known limitation. Existing U1.6 disposable measurements are not presented as N150 evidence.

## Development migration and populated-data verification

A timestamped backup (`data/data.db.u3-backup-20261218-221309`) was created before running `npm run db:init`. The additive migration completed without deleting records. The existing worker then processed dirty partitions; the selected seven-day window (11–17 December) is published with complete four-dataset coverage. Direct authenticated calls to the development API returned published revisions and populated results for Overview, Internet, rankings, member/device/service entities, Security and Diagnostics. The six views were opened against those actual APIs and populated screenshots were captured:

- `U3-Screenshots/analytics-populated-overview-1440x900.png`
- `U3-Screenshots/analytics-populated-internet-activity-1440x900.png`
- `U3-Screenshots/analytics-populated-services-1440x900.png`
- `U3-Screenshots/analytics-populated-family-1440x900.png`
- `U3-Screenshots/analytics-populated-security-1440x900.png`
- `U3-Screenshots/analytics-populated-network-diagnostics-1440x900.png`

The scheduled worker continues to process dirty partitions in bounded batches. Log ingestion marks affected partitions dirty and wakes the analytics worker; subsequent processing publishes a new revision without requiring a dashboard-triggered rebuild. Production deployment remains unexecuted.

## Controlled production deployment plan (not executed)

1. Stop CloudGate/PM2 and copy the SQLite database plus WAL/SHM files to a timestamped backup; verify a checksum and test opening the backup read-only.
2. Install the release without replacing `.env`, uploads or the database.
3. Run the normal additive `db:init` migration sequence; do not use destructive reset/push commands.
4. Start CloudGate and monitor analytics worker status, partition errors and publication revision. Allow dirty partitions to rebuild incrementally.
5. Review the controlled historical application-mapping preview; confirm intervals only with owner approval.
6. Run smoke tests for login, dashboard, Logs, Analytics, applications and R2. Refresh must read published analytics only.
7. If migration or publication fails, stop the service, preserve diagnostics, restore the verified backup and previous release, then retry only after the cause is resolved.

## Remaining risks

Analytics storage expansion, long-range cold-query latency, 17–20 million-row performance on Intel N150, and incomplete historical Log Explorer coverage remain open risks. Current development data also requires the additive migration and worker processing before populated Analytics periods can be shown.

**Gate U3 recommendation:** development validation is complete, but production readiness is conditional on the outstanding Intel N150 mixed-dataset benchmark and the controlled migration/backfill/mapping review. No production deployment is authorized by this report.
