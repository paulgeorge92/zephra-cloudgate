# Analytics analytical-value and correctness review

Status: proposal only — no implementation changes made.

## Executive assessment

The current workspace is a second log browser. It exposes useful published aggregates, but most cards repeat event counts, simple rankings and raw-entity drill-downs already available in Logs. The revised product should answer operational questions: what changed, what consumed bandwidth, which configured service is affected, which household identity needs attention, and what action should follow.

## Findings and root causes

### Bandwidth discrepancy

The development database was checked read-only for the IST seven-day interval 11–17 December. `CloudflareNetworkSession` contains 28,745 valid sessions with 467,909,565 upload bytes and 1,458,332,508 download bytes. `AnalyticsDailyCore` contains the same session count and byte totals; its service dimension reconciles exactly to `unknown:service`. Therefore the aggregation formula is not inherently reducing 1.36 GiB to 28.1 KB.

The most likely explanation for the reported UI value is scope mismatch or an old/stale published revision: the Analytics resolver chooses the latest contiguous complete seven-day period, while Logs can use a different relative range. “Last 7 days” is not a stable identifier. The UI must display and compare the exact half-open UTC/IST bounds and publication revision used by both surfaces. A diagnostic response should expose raw session totals, published session totals and the selected period hash so a mismatch is immediately observable. A second possibility is a client/API payload from an older build; this must be ruled out by recording the response values and revision in browser diagnostics.

### Eligible sessions without managed service consumption

All 28,745 sessions are currently `unknown:service`. `AnalyticsApplicationMapping` contains only provider mappings whose validity starts after the selected historical period. The historical matcher correctly refuses to apply a current hostname or Access application retroactively. This is a correctness safeguard, but the UI currently presents “eligible” without explaining that eligibility is not attribution.

The revised UI must separate completed sessions, attribution candidates, verified managed-service bytes, current-configuration-only candidates and unknown bytes. `unknown:service` must never be rendered as a configured service.

### Unclassified traffic

The exclusive service dimension is deliberately reconciled across five buckets (`configured`, `other:internet`, `other:private`, `ambiguous:service`, `unknown:service`). Unknown bytes mean insufficient historical evidence, not internet traffic. The current composition card is technically exclusive but not actionable because it lacks evidence reason, affected destinations and a mapping-review action.

### Private and Cloudflare infrastructure in Internet Activity

`readAnalyticsInternet` intentionally returns DNS/HTTP/Network event rankings in addition to exclusive session bytes. Those event rankings are all-Gateway incidence, not internet-only traffic. The UI presents them under Internet Activity, so private destinations and provider infrastructure appear to be internet consumption. The data contract must label these as “Gateway events (all routes)” or remove them from the Internet consumption view. Exclusive Internet bytes must come only from session dimensions classified `other:internet`; private routes and configured services must be excluded.

### WARP connector identities in Family

The core identity keys are taken directly from provider `userId`, email and `deviceId`. There is no member eligibility classification. WARP connectors and service identities therefore appear in member rankings. The source fields needed to distinguish them are available (`userId`, `email`, `deviceId`, `deviceName`, `onrampType`, `offramp`, route and local `User` directory). The revised Family view must classify human directory members, provider-only identities, connector/service identities and unknown identities; it must not aggregate by display name.

### Duplicate or misleading labels

Current dimensions include host, domain, application, service, internetApplication and composite host/application keys. They are rendered with generic titles and provider keys. Policy labels can fall back to IDs; service keys can be `unknown:service`; DNS domains and HTTP hosts are shown together without explaining scope. Ranking cards should have metric-specific names, stable labels and a definition/coverage legend. Composite keys should be decoded server-side, not displayed as raw JSON or IDs.

### Charts

`Trend` is a proportional bar strip with no axis, units, legend or zero/partial markers. It is not sufficient for comparing periods or identifying changes. Charts should include explicit IST date/hour labels, units, series legends, complete/partial markers and accessible table fallbacks.

## Data lineage and proposed insight inventory

| View and insight | Source fields / existing aggregates | Calculation | Limitation | User value |
|---|---|---|---|---|
| Overview: period comparison | `AnalyticsHourlyCore`, `AnalyticsDailyCore`, publication scope/revision | Current period vs immediately preceding equal period; absolute and percentage deltas for events, blocked events, upload/download, completed sessions | Comparison is only valid when both periods have complete compatible coverage | Shows what changed instead of repeating totals |
| Overview: coverage and attribution health | `AnalyticsPartition`, `GatewayLogExplorerWindow`, `AnalyticsState`, service dimensions | Published/dirty/failed counts, source coverage, verified/unknown/ambiguous bytes | Does not infer missing historical mappings | Makes data trust and next action explicit |
| Overview: actionable briefing | Existing `AnalyticsObservation` plus comparison results | Rank observations by severity and confidence; include evidence period and affected entity | Existing observations are only transfer change, repeated block and top local service | Gives a concise “what needs attention” summary |
| Internet: exclusive consumption | Session `bytesSent`, `bytesReceived`, `offramp`, resolved FQDN/SNI/origin, service evidence; `AnalyticsDailyDimension` service/internetApplication | Only `other:internet` session bytes; top domains/apps by bytes; exclude private/configured/unknown | Historical mappings without verified intervals remain unknown | Identifies actual external bandwidth consumers |
| Internet: route split | Session `offramp`, tunnel/replica/egress IDs and service bucket | Internet/private/configured/ambiguous/unknown bytes and session counts | Route semantics depend on provider fields | Explains where traffic is routed, not just what hostname appeared |
| Services: managed consumption | Application table (`id`, `name`, `logoUrl`, destinations), mapping validity, service dimensions | Verified application bytes/sessions; current-only and unknown candidates shown separately | Requires provider/owner mapping evidence for historical attribution | Shows which CloudGate-managed app consumes resources |
| Services: mapping review queue | `AnalyticsApplicationMapping`, `unverifiedCandidate`, affected report dates | Group candidate app, destination and historical interval; owner-confirmation workflow remains controlled | No automatic validity inference | Turns “unclassified” into a safe remediation list |
| Family: human activity | Normalized email/user keys, User table, device fields, session/event aggregates | Human members only; connector/service/provider-only identities separate; period deltas and top destinations | WARP eligibility and household identity are not fully provider-defined | Provides contextual family activity without polluting member rankings |
| Family: per-member context | Existing user/device rankings and session destination/route dimensions | Member bytes, active devices, top external domains, private services, blocked events and change vs previous period | Unknown identity fallback remains explicit | Explains who/what changed and supports investigation |
| Security: protection outcomes | DNS/network/HTTP action, policy IDs/names, categories, threat evidence, blocked devices/users | Allow/Block/Bypass/Override breakdown, top blocking policies/categories, change vs prior period, affected entities | Historical policy inventory may be unavailable | Identifies policy impact and likely remediation |
| Security: no-match/unknown evidence | Existing `protection`, action and threat-evidence dimensions | Separate recorded threat evidence, no-listed-threat and unknown evidence | Does not fabricate Cloudflare taxonomy | Avoids overstating threat detection |
| Diagnostics: reliability | Session close reasons, TCP outcomes, handshake/rule timings, network protocol/port | Failure rate, top failure reasons, average/min/max supported by stored measurements, affected route/device/app | Median/P95 remain deferred | Points to connector, origin or policy failures |
| Diagnostics: route health | `offramp`, tunnel, replica, egress rule and destination dimensions | Failure rate and bytes by route/resource; drill to Logs/resource management | Provider resource labels may be stale | Gives an operator a concrete next action |

All values must include exact period, source coverage, revision and attribution state. No raw-log scan is allowed from dashboard requests.

## Revised visual mockups (dark Graphite Ember)

### Shared header

```text
Network intelligence                  [Run analytics] [Rebuild range] [Refresh]
11–17 Dec 2026 · Asia/Kolkata · Revision … · 7/7 published
Status: 0 pending · 0 failed · last publish … · [Pause/Resume]
```

`Refresh` only reloads published results. `Run analytics` queues pending/dirty/eligible failed partitions and returns immediately. `Rebuild range` opens a confirmation dialog showing dates, estimated partitions and warning that existing publications will be replaced atomically.

### Overview

```text
[Events] [Blocked] [Download] [Upload] [Completed sessions]
Current period        Previous period        Δ / Δ%
Traffic trend (events, bytes; IST axis; legend; partial markers)
Actionable briefing (severity, evidence, affected service/member, Open logs)
Attribution health: Managed | Internet | Private | Ambiguous | Unknown
Top changes: services · members · devices · policies (View all)
```

### Internet Activity

```text
Exclusive Internet consumption (bytes)     Route split
Top external applications/domains (bytes)  Period comparison
Gateway events (separate, clearly labelled) [optional drill-down to Logs]
```

### Services

```text
Managed services by verified bytes/sessions
Unverified candidates requiring owner review
Mapping coverage timeline and affected historical dates
Service detail: destinations, users/devices, failures, Logs and Application links
```

### Family

```text
Human members | Provider-only | Connectors | Unknown
Member change cards (bytes, blocked, top destinations, active devices)
Member detail drawer with route split and investigation links
```

### Security

```text
Blocked / allowed / bypass / override · change vs previous period
Top blocking policies and categories with names and counts
Affected members/devices and evidence confidence
Policy detail drawer → Firewall and filtered Logs
```

### Network Diagnostics

```text
Failure rate · completed sessions · average timings
Top close reasons / TCP outcomes / protocols / routes
Affected services, devices and destinations
Diagnostic detail → filtered Logs, Tunnel, Device or Application
```

Charts require legends, units, labelled IST axes and an accessible tabular alternative.

## Processing controls proposal

Reuse the existing `AnalyticsService` lease, `AnalyticsPartition`, `AnalyticsRun`, pause state and worker. Extend the existing Logs controls rather than creating a second engine:

- `Run analytics`: authenticated `POST /logs/analytics-run`, queues only pending/dirty and retryable failed partitions, resets retry timing safely, calls `wake()`, returns `202` with queue counts and current run status.
- `Rebuild range`: retain `POST /logs/analytics-rebuild`, but require explicit confirmation in Analytics and Logs UI; it invalidates the selected dates and returns immediately.
- `Refresh`: only reloads published API responses and status; never calls enqueue/rebuild.
- Status contract: counts for pending/dirty/running/failed/published, current run, last successful publication, paused state, progress (`processed/queued`) and last error.
- Duplicate protection: account-wide lease plus an enqueue guard so an already running run does not create a second job. Multiple requests may coalesce dirty dates but never run concurrent SQLite workers.
- Automatic processing: successful Log Explorer imports continue to mark affected dates dirty and wake the same worker. Retryable failures remain bounded with existing exponential retry.
- Authorization/error handling: protect all mutating actions with `JwtAuthGuard`, return established envelopes, reject invalid ranges and paused state with actionable errors, and keep UI polling status rather than holding the request open.

## Implementation phases (after approval)

1. Correctness contract and diagnostics: expose exact scope, revision, route classification and attribution state; add reconciliation tests for Logs versus Analytics.
2. Backend aggregate/read extensions: comparison periods, service/mapping health, human/connector identity classes, route/security/diagnostic insight queries. Reuse existing tables and add no permanent per-session table.
3. Processing controls: add Run Analytics status endpoint and guarded enqueue semantics; reuse worker lease and rebuild range.
4. Analytics UI redesign: six views, shared status/actions, labelled charts, actionable drawers and Logs/resource links.
5. Disposable regression fixtures and populated browser validation; no production migration/backfill until separately approved.

## Risks and mitigations

- **Incorrect historical attribution:** preserve validity intervals, show verified/current-only/unknown separately, require owner confirmation.
- **Bandwidth double counting:** use canonical selected sessions and reconcile every service bucket to session totals.
- **Internet/private leakage:** enforce route bucket in byte queries; label all-event rankings separately.
- **Connector identity contamination:** classify identities before Family aggregation; retain provider-only bucket.
- **Period mismatch:** return exact bounds and revision in every response and show them in the header.
- **SQLite contention:** one account lease, bounded worker batches, short read transactions and immediate `202` controls.
- **Stale/partial data:** show coverage and publication status on every view; never convert unavailable to zero.
- **Overly broad dashboard scope:** all ranking and detail queries remain aggregate-backed and paginated.

## Decisions requiring approval

1. Approve the revised insight-first six-view scope and the removal/relabelling of all-event rankings from Internet consumption.
2. Approve connector/provider-only identity classification in Family.
3. Approve exposing mapping-review candidates without automatically confirming historical intervals.
4. Approve the Run Analytics action and status contract described above.
5. Confirm whether “previous period” should be the immediately preceding equal IST interval or the previous complete published interval when coverage differs.

No implementation changes have been made.
