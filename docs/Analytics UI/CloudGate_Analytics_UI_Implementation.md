# CloudGate | Analytics UI implementation specification

**Status:** Proposed UI scope; planning authorized only; production development NOT authorized  
**Handoff revision:** 17 December 2026; repository-specific attribution supplement included  
**Audience:** Codex, acting as senior frontend architect, UX designer and full-stack integration engineer  
**Design standard:** Zephra UI 2.1, Luminous Precision / Balanced Ambient (`zephra-design-system` skill; use owner-approved installed revision)  
**Companions:** `CloudGate_Background_Analytics_Specification.md`, `CloudGate_Log_Explorer_Migration.md`, `Zephra_UI_2.1_Branding_Guidelines.md`, `CloudGate_Analytics_Overview_Concept.png` (visual concept only)

## 0. Mandatory approval gates: read before taking action

**Handoff precedence:** Read `START_HERE.md` and `CloudGate_Analytics_Data_Mapping_and_Attribution.md` with this file. The mapping supplement defines the specific Application/User reuse, session attribution, identity/label resolution and mapping lifecycle requirements; it supersedes earlier generic mapping suggestions. The previously supplied `architecture.md`, `datamodel.md`, `design.md` (already available in the existing repository/context) are snapshots to verify against the actual repository. The earlier ingestion and background engine documents are companion contracts only for this UI assignment. No directive in them authorizes restarting or changing those workstreams. No backend gap may be silently filled by the UI. Public visitor analytics is a separate planning option only; no new data source or feature is approved. The canonical centrally maintained Zephra skill is the design authority.

**Do not start implementation.** The present request authorizes read-only discovery, documentation review and planning only. The earlier ingestion and analytics-engine assignments are separate workstreams. Their approvals do not authorize this UI work. Do not interfere with work in progress or assume it has finished. This file defines intended behavior, not permission to change the repository.

| Gate | Authorized activity | Required deliverable and stopping condition |
|---|---|---|
| U0: assessment and planning | Read-only repository and design-system inspection; documentation review; non-mutating evidence collection | Present the repository-specific implementation plan, API/component/filter capability matrix, proposed scope, risks/mitigations, dependencies, test plan and unresolved decisions. STOP and wait for explicit owner approval of the plan and permission to create the prototype. |
| U1: clickable UX prototype | Only after U0 approval. Create an isolated, interactive browser prototype using synthetic fixtures, the canonical design skill and approved scope. No production code integration, DB migrations, live-data calls or changes to deployed behavior. | Present every approved screen and responsive/theme/state variant, demonstrate interactions, supply preview instructions, visual comparisons, and deviations. STOP and wait for explicit approval of the prototype and authorization for production development. |
| U2: production implementation | Only after both U0 and U1 approvals and explicit authorization to develop. Implement the approved plan and approved prototype using real analytics contracts. | Execute approved tests, compare production with prototype, report changes, results, limitations, and rollout/rollback instructions. Obtain further approval for material deviations. Do not deploy or change live Cloudflare settings without appropriate authorization. |

Before U0 approval: no source, prototype, test, migration or config file creation/modification in the repo; no dependency installation, write-producing builds, tests or jobs; no DB writes, fetching private logs with live credentials, changing permissions, commits, pushes, deployments or delegated implementation. Read-only commands and static inspection are permitted. Do not mistake asking a question, reviewing the design, receiving this file, or approving one point for gate approval. If a planning deliverable needs code or write-producing benchmarking, propose it for the appropriate approved phase. Planning report can be delivered in chat; do not write it into the repo unless separately authorized. Respect unrelated uncommitted changes. No forced checkout, reset or stash of another workstream.

At U0 completion conclude exactly: **"Analytics UI planning complete. No implementation changes have been made. Awaiting your explicit approval to begin the interactive prototype."** Do not proceed to U1 automatically. At U1 completion conclude: **"Interactive analytics prototype complete. Production implementation has not started. Awaiting your explicit approval of the prototype and authorization to begin development."**

## 1. Product context and boundaries

CloudGate is a personal Zero Trust administration and observability application for Zephra Cloud. Only family members enroll in the organization's WARP deployment. Some services have public hostnames that anyone can access. The four account-level Gateway datasets observe traffic inspected/proxied by Gateway, not all public visitors or total household/router traffic. WARP bypasses, disconnected devices and unsupported inspection paths may be absent. Unknown identities are not evidence of anonymous public visitors. A Zero Trust seat alone is not observed usage.

The existing Log Explorer migration imports `gateway_dns`, `gateway_network`, `gateway_http` and `zero_trust_network_sessions`. A separate background analytics engine is intended to normalize/classify/correlate and precompute hourly/daily metrics, rebuild affected partitions, and expose lightweight filtered queries. Existing schedule is daily, importing a fixed previous 24-hour window; use actual configured time, not a guessed cron time. Historical retention is one year according to existing policy. Environment is Windows/Node/Next.js/SQLite on a resource-constrained Intel N150 mini PC with 16 GB RAM; verify actual code and runtime. Raw logs, reference data and analytical aggregates already have their own approved implementation workstreams. Reuse the existing analytics service, endpoints and authorization; do not reimplement ingestion, scheduling, classification, aggregation or persistence as part of UI. Identify missing contracts and propose smallest necessary adapters or separately approved dependencies. Do not silently expand backend scope.

### 1.1 Goals

- Provide a concise daily overview of observed family traffic, consumption, service utilization, protection and coverage.
- Give meaningful drill-downs into internet applications/domains, family members/devices, Zephra services, policy enforcement and historical diagnostics.
- Read precomputed analytical values and stored observations through the existing engine; allow dynamic rankings by date/member/device/metric without full-history raw scans.
- Maintain visual consistency with Zephra UI 2.1 and the existing application shell. Preserve current navigation, identities, existing modules, permissions and behavior outside Analytics.
- Distinguish zero, unavailable, partial, stale and unclassified. Do not claim live monitoring, actual website visits, screen time, infection or risk scores.

### 1.2 Proposed scope to confirm at U0

| Scope item | Priority |
|---|---|
| Overview, Internet Activity, Family & Devices, Cloud Services, Security & Policies | Core |
| Global date/member/device filters, contextual supported filters, custom ranges, coverage/status, drill-down to existing logs and policy manager | Core |
| Application rankings, source-specific domain/host tables, member/device and service details | Core |
| Activity heatmaps, persisted network briefing, secondary Network Diagnostics | Included extended scope, subject to supported engine outputs |
| Public visitor analytics | Separate conditional planning option only, outside core implementation; see section 12 |
| Screen time, productivity scoring, risk scores, arbitrary health scores, live traffic, unrelated redesign, new AI services | Excluded |

Do not add a new standalone bandwidth page: bandwidth is integrated across Overview, Internet, Family and Cloud Services. Do not recreate the existing log viewer or policy manager. Preserve their own routes and features. No redundant primary navigation items, new theme preferences, arbitrary notification rules, or new admin actions unless approved. No new functionality solely because a mockup depicts a control.

## 2. Required repository and skill assessment (U0)

Inspect the actual project structure; identify exact file paths and versions, not hypothetical module names. Review existing analytics routes, pages/layouts, components, styling/tokens, chart/table libraries, request client, URL/filter state, loading/error components, responsive behavior, theme switch, accessibility, role checks and drill-down destinations. Identify existing analytics features and filters and plan preservation or explicit replacement. Inspect current engine's actual published read APIs, DTOs, schemas, coverage and revision semantics, response sizes, tests, engine status, identity/reference mappings and supported grain. Read companion specs for intended contracts; distinguish spec from implemented reality. Use redacted or synthetic samples only unless owner separately authorizes live-data inspection. Do not assume endpoint names or field spelling, availability, response shape, session attribution coverage, or all analytics features being available.

Locate the owner's centrally maintained `zephra-design-system` skill via configured Codex skill discovery. Read SKILL.md, canonical tokens JSON, generated CSS, reference sections, responsive/accessibility and component material guidance; inspect relevant bundled HTML/screenshot previews. The approved design direction is Zephra UI 2.1 Balanced Ambient. If installed skill differs, identify revision, conflicts and owner-approved precedence, do not silently choose an older version or invent approximations. Do not copy a new independent skill into the project or modify the shared skill; propose consumption of its canonical tokens via existing integration. If skill unavailable, report blocker and request exact path/version before claiming compliance. Review the standalone branding guidelines if available; token JSON controls numeric values. The mockup is not a token authority.

Required U0 evidence: existing module inventory and route map; current screenshots/visual reference if safely available; actual API capability and filter matrix; missing fields/coverage; UI component reuse matrix; proposed file changes and dependencies; existing performance baseline if read-only evidence exists; compatibility issues and risk register. Explicitly report whether engine development is incomplete or whether a proposed view is blocked. Do not run data backfills or trigger analytics jobs to test this UI during U0.

## 3. Visual system: Zephra UI 2.1

Use canonical skill assets and existing theme preference (Light/Dark/System). Do not invent new colors or derive theme by inversion. Exact values below are reference examples from 2.1; use canonical JSON/generated CSS in the prototype and production and confirm installed version.

| Role | Graphite Ember dark | Champagne Mist light |
|---|---|---|
| Ambient base | `#0C0E12` | `#F1F1EF` |
| Warm radial field | `#49301F` | `#E9C9B0` |
| Cool radial field | `#21374D` | `#C4D8E7` |
| Neutral radial field | `#24232A` | `#E3E1DA` |
| M1 card glass | `#11131680` | `#FFFFFF80` |
| M1 edge / rim | `#FFFFFF20` / `#FFFFFF19` | `#FFFFFFC9` / `#FFFFFFE6` |
| M1S opaque surface | `#111316` | `#FFFFFF` |
| M2 nav glass | `#111316A6` | `#FFFFFFA6` |
| Text / secondary / muted | `#F3F4F6` / `#BFC6CF` / `#A3AEBB` | `#20252B` / `#46515C` / `#465460` |
| Border / control border | `#292D33` / `#84919F` | `#D8DAD8` / `#626E78` |
| Primary / on-primary | `#FA8B36` / `#1B110B` | `#AC4309` / `#FFFFFF` |
| Link / accent | `#FFAB69` / `#55CBE7` | `#8B3307` / `#08748B` |
| Success / warning / danger | `#5FDCAB` / `#F4C66F` / `#FF8295` | `#116B4D` / `#805000` / `#B42338` |

M0 is one root canvas with canonical stationary warm/cool/neutral radial fields, not a gradient per card. Use exact gradient shapes/stops from skill. Keep wrappers transparent. M1 translucent KPI/entity/ranking/simple panels use prescribed border, rim and shadow, NO per-card backdrop blur. Dense charts and tables are solid M1S; navigation M2 uses canonical 16px blur and 115% saturation within approved bounds; strong overlay materials per skill. Follow visible glass-surface limit, reduced-effects and mobile rules. Do not add animated gradients, noise/photos, decorative particles, neon, arbitrary glow or competing CTA colors. No new background selector. Preserve approved logos and use existing marks for services; placeholder outline icon and text only if no asset available. Do not invent final product logos.

Use Segoe UI/system sans stack, tabular numerals, sentence-case headings, one H1 per screen, 4px grid, 14px cards, 10px controls, 18px dialogs, standard 40px controls (32px dense where appropriate), minimum touch target from skill (44px), coherent outline icon family, explicit accessible labels. Use canonical chart categorical palette in order unless semantic mapping requires otherwise; stable series colors, labels and patterns/dashes, not color alone. Cyan is data accent; amber for main actions/selected navigation per tokens, danger indicates confirmed block/failure with explicit labels, warning is attention, success means verified healthy/completed. Do not color member activity as live status. Text must remain readable over ambient materials; contrast target WCAG 2.2 AA, focus tokens, keyboard and reduced motion. Use local fonts/assets and existing component libraries where possible.

### 3.1 Visual reference and prototype fidelity

`CloudGate_Analytics_Overview_Concept.png` shows intended desktop hierarchy: left app shell, analytics tabs and filters, compact KPI row, bandwidth trend and composition, three ranking panels, protection and briefing. Use it as visual direction only: generated image is not an exact data fixture, logo asset, full navigation contract, pixel-perfect token reference or evidence of live values. Some plotted values/labels in the illustration are not numerically reconciled; do not copy them. In the actual prototype use internally consistent fixtures and labels (e.g. other internet rather than all internet when services are excluded). The approved browser prototype becomes the production UI baseline, superseding this concept image for layout and interaction. No material divergence without owner review. Live data, genuine empty states and accessibility corrections are expected differences; document them. Avoid rebranding other CloudGate screens.

## 4. Navigation, shell, filters and presentation contracts

Within existing Analytics route/module, expose five primary tabs (Overview, Internet Activity, Family & Devices, Cloud Services, Security & Policies). Network Diagnostics is secondary, accessible via a clearly labeled link/menu and relevant drill-down; not a duplicate primary app navigation. Link to existing Logs from cards/detail views and preserve existing primary nav. Choose actual route structure during U0, using existing routing patterns; do not assume the mockup sidebar order is correct. Tabs/filters accessible by keyboard, tab state reflected in URL or existing shareable state conventions; Back restores view, scroll and applicable filters. Keep primary app shell and theme switch.

### 4.1 Global controls

- Date presets: latest imported 24h, last 7/30/90 covered reporting days, one-year/365-day preset per existing retention convention, custom date range. Propose seven fully covered reporting days as initial Overview default unless existing product preference differs; confirm at U0. Show actual start/end, reporting timezone (verify configured setting, expected Asia/Kolkata) and coverage. Latest 24h means last fully imported and published schedule window, not live now minus 24h. Default full-day presets exclude incomplete calendar days or clearly label partial coverage. Custom date-only includes local full dates; exact times if engine supports. Do not round boundary hours or silently truncate retention. Server validates boundaries. Never render pre-session historical dates as zero bandwidth.
- Member: All permitted members, known identities, unknown identity when supported. Device options dependent on chosen member and selected scope; reset invalid device selection with explanation. Show registered versus observed identities distinctly. Unknown must not be identified as external visitor. Preserve selected authorized filters across views only when supported. Scope-changing state should update all applicable cards consistently.
- Contextual controls: app/category/domain/metric (Internet); member/device and OS if supported (Family); service/route (Cloud Services); policy/action/category/dataset (Security); destination/protocol/reason (Diagnostics). Do not expose a filter that cannot affect its intended metric. Show unsupported controls as unavailable with reason or omit pending approval. Do not silently drop filters or present an all-user aggregate under a selected user. Clear/Reset resets defaults. For complex filters, follow approved grain and bounded query path; don't add massive aggregate cross-products.
- Tables: deterministic server-side sorting/pagination; show range/count if available; maintain filters on drill-down. Default ranking Top 5 on Overview, Top 10 on detailed screen, View all if paginated endpoint supports; actual max per engine. Sort on raw numeric values, format later; stable tie breaker per engine. Ranking must occur after selected filters/aggregation. Do not sum daily ranks or fetch only daily top-N. Show share denominator in tooltip; top-N subtotal is not total. Where identities are missing include unknown/unclassified outside rankings as appropriate.
- Date and metric controls request corresponding backend data; prototype must implement meaningful stateful synthetic behavior, not decorative controls or scaled totals pretending to be history. Production: cancel/ignore obsolete requests; retain previous published result only with explicit stale/updating indication; never display old-filter values as new-filter values. No continuous refresh loop with daily ingestion; use existing job/status events or modest on-focus/explicit refresh to fetch newly published analytics, not run ingestion. Do not add a rebuild or sync action unless existing authorized operation and approved integration.

### 4.2 Common layout and states

Desktop: responsive 12-column content grid inside existing shell, canonical spacing/gaps, use available horizontal width; charts at usable dimensions. Six KPI cards fit in one row only if readable and consistent with skill card minimum; otherwise wrap to 3/2 columns. Tablet simplify nav and use 2–3 columns; mobile single/2-column KPI grid where labels fit, stacked plots, filter drawer and scrollable accessible table or prioritized card list. No horizontal page overflow at 320 CSS px; allow data table overflow within controlled container if necessary. Respect coarse pointer and reduced-effects treatment, no mobile decorative blur/glow. Test at actual shell widths including 1440/1920 desktop, 1280 laptop, 768 tablet, 390 and 320 mobile; do not force all cards into first viewport at expense of legibility.

Common states: initial skeleton with stable geometry; updating; complete/no events (zero); partial (known subtotal with coverage); unavailable (reason, dash not zero); stale (publication time); error (retry read request, no false success); permission denied; unsupported filter; no matches; unclassified; no comparison baseline. Provide accessible text alternative or underlying table for charts, keyboard tooltips, axis labels/units, readable legends, localized number/time formatting, no invented fallback values. Use consistent decimal GB (1 GB = 1e9 bytes) or existing approved binary convention explicitly. Preserve full integer precision per engine; never parse large byte values through unsafe JS Number. Show counts/units with enough precision and tooltip for exact value. Comparison delta only when equal-duration comparable covered scope and nonzero baseline; otherwise "new activity"/unavailable. Avoid % changes from zero. Chart gaps for missing dates, zero only for known covered interval.

## 5. Overview screen

Goal: answer everyday questions without forcing users into more screens. Proposed desktop hierarchy: header and data coverage strip; tab/filter row; six KPI cards; trend (8 columns) and composition (4); three ranking panels (4 each); compact device ranking where space allows or below; protection and briefing (6 each); drill-down links to details. Use M1 KPI/ranking and solid M1S charts/tables, preserve sidebar. Details below fold are fine. Do not create dozens of standalone cards for raw counts.

| KPI / component | Definition and source | Visualization and behavior |
|---|---|---|
| Data transferred | Known valid session download + upload; partial if either direction missing | Large total and directional subvalues; link to Internet/consumption details without losing scope |
| Other internet consumption | Exclusive classified internet bytes not attributed to configured cloud services | KPI and composition segment; tooltip distinguishes from routing |
| Cloud service consumption | Exactly-one-service attributed session bytes | KPI, link Cloud Services |
| Active family members | Exact distinct observed known family IDs, not sum daily counts | Active count; denominator only if configured eligible population and temporal meaning available; link Members |
| Active devices | Exact distinct known observed device IDs | Count/registered denominator only when verified; link Devices |
| Blocked events | Recorded DNS + HTTP + Network block events, not unique attempts | Count, optional eligible threat-category subcount, link Security |
| Network activity | Completed-session upload/download by reporting interval | Line/area chart; default daily for full days, hourly for latest 24h if available, metric toggle for separate DNS/HTTP/network/session counts when supported; clear units and coverage |
| Traffic composition | Mutually exclusive other internet / Zephra services / unclassified; reconcile to measured total | Donut or compact stacked bar; legend absolute values and shares; partial known subtotal clearly marked; include unknown |
| Top internet applications | Attributed session bytes or selected DNS/HTTP/network incidence | Horizontal Top 5, metric selector and View all; link app details; indicate attribution coverage, no invented bytes |
| Family consumption | Member-level session bytes | Horizontal Top 5 with unknown bucket; link member profile; no online claims |
| Top devices | Device-level session bytes | Compact ranked list with value and link |
| Top cloud services | Exactly-one-service attributed bytes | Top 5 with approved icon, label, usage; link service details |
| Protection summary | DNS/HTTP/network blocks separately; threat-category blocks subset | Compact counts, most matched block policy if supported; link Security and filtered records |
| Network briefing | Persisted engine observations | Up to 3 prioritized items, evidence and detail link; full list drawer when supported |
| Data freshness | Source coverage, ingestion and publication timestamps, revision | Status strip with details disclosure; no live indicator |

Secondary metrics: DNS event/query count, HTTP event/request count, Gateway network event count, completed session count, distinct domains/apps/hosts, average daily usage; place in metric selector, chart header or appropriate detail views, not all as main KPIs. Event vs request terminology follows verified canonical grain. Never sum all sources as total unique requests. Byte chart grouped by session end, not true interval throughput; tooltip explains this. If long sessions cross time periods, do not spread bytes across hours in UI.

## 6. Internet Activity screen

Scope: external internet category as supported by engine, excluding confidently mapped self-hosted services where classification supports it. Do not assume all DNS/HTTP events can be classified by the same session-based service dimension. If event-level classification unavailable, label source scope accurately (e.g. all Gateway DNS events), do not call it internet-only. Unknown attribution stays visible. Layout: KPI strip; consumption trend and category ranking side by side; application ranking primary wide panel; DNS domains and HTTP hosts separately; activity heatmap and optional detail sections. Use source-specific names.

| Metric / insight | Visualization, source and interaction |
|---|---|
| Internet bytes, download/upload, average per covered day | KPI/stacked bars from session aggregates and service classification; average only over known covered dates |
| Unique queried domains, HTTP hosts, identified applications | Exact distinct normalized keys within explicitly labeled source/filter scope; no daily distinct summation |
| Top application, top DNS domain | Summary of selected ranking metric, not “most used” without metric |
| Daily/weekly activity | Session byte trend, DNS/HTTP/network event trend toggles, distinct axis units |
| Application rankings | Switch attributed bytes / DNS queries or events / HTTP requests or events / network events; label multi-label incidence; include unclassified and coverage; rank by selected metric, show name and value, optional associated member count if supported |
| DNS domain rankings | Paginated table: normalized query domain, DNS count, block count, category, observed members/devices where supported; separate host grouping if registered-domain rollup approved, not invented |
| HTTP host rankings | Paginated table: HTTP host, request/event count, block count, categories, observed devices if supported; optional URL details only in authorized existing logs |
| Category activity | Ranked horizontal bars by selected source incidence; do not use pie/treemap for overlapping labels unless approved exclusive mapping |
| Activity heatmap | Day/hour grid using hourly counts from supported source and identity scope; selected period/week pattern labeled; session bytes attributed to end hour only if selected; no screen time |
| Newly observed domains/apps | Persisted observation or supported engine query with retained-history/coverage qualifier, no claim of first-ever visit |
| Client/browser types, countries, HTTP methods | Lower-priority conditional details only if existing engine contract and approved scope support them; do not introduce new ingestion fields, public telemetry or maps solely for this |

Application detail drawer or route: selected app and metric, classification confidence/coverage, daily trend, related domains, members/devices, service or category context, blocks and filtered log link. If attribution ambiguous, do not assign full session bytes to multiple apps; show unknown/ambiguous bucket. Categories can overlap; show matches and explicit denominator rather than implying exclusive percentages. UserAgent is not evidence of actual human browsing. Do not produce URL browsing history or screen time.

## 7. Family & Devices screen

Use Members/Devices subview with shared component patterns. Mandatory display rule: when the recorded email uniquely matches normalized `User.email`, display nonblank `User.name`; otherwise display recorded email; when both email and verified identity are unavailable show Unknown user. Use stable identity keys rather than names for filters and aggregates. Resolve labels in the API using batched existing User lookups, without rebuilding facts for a rename. See the attribution supplement §8 for precedence, historical and privacy rules. Summary: total eligible registered identities (with current population qualifier), observed members and devices (distinct), total measured bytes, unknown identity bytes. Member cards/list: existing display name or approved masked identity, avatar/initial placeholder, total upload/download, share of eligible measured bytes, observed device count and last observed event. Show registered inactive members neutrally, not as offline/disconnected. Device table/cards: name/type/OS only from actual reference data, associated observed member, total bytes, direction, last observed time, block counts where supported. Preserve distinction between registration vs physical devices; use canonical IDs not display labels. Do not expose device ownership assumptions.

Member and device detail view: total bytes and directions, average daily consumption, exact distinct active devices for member, DNS/HTTP/network/completed session counts, identified applications, service usage and blocked events; daily/monthly trend, top application ranking, DNS/HTTP rankings, service list, policy match list, activity heatmap and diagnostic summary. Respect metric/filter grain. If a shared device appears across members, show observed associations, not definitive ownership. Last observed timestamp uses event/end time, not ingestion. Clicking row preserves context and opens detail; member/device detail filters scoped accordingly. Provide authorized raw log link. Protect private details from other members; apply server-side authorization before returning aggregate or raw identity data; follow existing role permissions, not just hide UI.

## 8. Cloud Services screen

Use the existing `Application` table as the primary service reference (`Application.id`, `name`, `logoUrl`, normalized `publicUrl`, `destinationType`, `destinationUrl`, `accessAppId` with verified AUD resolution). Use verified existing CloudGate resource/app/service mappings and analytics engine classification as defined in the attribution supplement; no new logo or duplicate service editor. Example names: Zephra Movies, Memora, Zephra Files, CloudGate, RDP, SMB, SSH; only display actually configured services or explicit unknown buckets. Service identity independent of routing: a family member accessing a public service hostname through Gateway can be attributed to that service even with internet routing. Public external visitors without Gateway are not part of these totals. Do not identify a service solely from a shared tunnel ID; use verified explicit app IDs/hostname/IP-port mapping as engine defines.

| Metric / insight | Presentation |
|---|---|
| Total attributed service bytes, upload/download | KPI strip and trend |
| Services accessed | Distinct attributed service keys; configured count if meaningful |
| Active members / devices | Exact known distinct observed IDs across service scope; unknown separately |
| Recorded sessions / HTTP events | Separate counts, not unique visits |
| Highest consuming service | Name and measured bytes, not a proxy for popularity/time |
| Failed connections | Eligible documented TCP errors only; no live health status |
| Service cards | M1 grid with approved mark, name, bytes, share of classified service total, member/session count, drill-down |
| Service comparison and trend | Horizontal ranking, daily stacked upload/download; optionally compare selected services if engine supports |
| Route distribution | Private vs internet vs unknown routing, independently of service identity; do not label it public visitor traffic |

Service detail: identity, selected-period total/directions, daily trend, members/devices and count, associated sessions/HTTP events, last observed activity, route distribution, eligible failures/reasons, tunnel info if verified, link to existing service management and filtered raw log viewer. Unclassified sessions stay separate; show attribution coverage. For a configured service with complete coverage and no attributable traffic show zero observed; if missing classification/source coverage show unavailable or partial rather than zero. Never imply application uptime, media watch time, uploaded photo count or file transfer count from network session facts.

## 9. Security & Policies screen

Two secondary views (Protection and Policy Activity). KPI cards: total block events; per-layer DNS/HTTP/network; documented threat-category block subset; distinct devices with blocks; policies with recorded matches and no recorded matches when complete policy history/coverage allows. Use existing firewall policy management links, not duplicate editing. Respect recorded policy name/action at event time vs current configuration. Do not present policy hits as effectiveness scores or unique security incidents.

| Insight | Visualization and semantic requirements |
|---|---|
| Block trend | Stacked event-count bars by layer with total explicitly events across layers |
| Outcome breakdown | Per-dataset action distribution, block rate = known block decisions / eligible known outcomes; unknown counts separate; no generic DNS non-Allow = block rule |
| Threat-category blocks | Deduplicated events with documented categories, separate from ads/content filtering; no proof of infection |
| Most blocked domains and HTTP hosts | Separate ranked tables; include count, applicable source, category and policy if supported |
| Blocked categories | Horizontal bars; overlapping matches marked, no exclusive composition without mapping |
| Top blocking/matched policies | Table: historical/current name as defined, dataset, action, matches, observed devices if supported; deterministic sorting |
| Policy match history | Trend by policy/source/outcome; include known coverage and effective dates |
| No recorded matches | Review list only for eligible policy/history and complete covered period; distinguish disabled/new/deleted/unknown; zero matches not evidence of redundancy |
| Repeated blocks / affected devices | Ranked list and persisted observations; no risk scoring or person blame |
| Detailed investigation | Filtered existing log viewer, relevant policy detail, member/device evidence subject to permission |

Policy detail drawer: selected policy and dataset, current config link, recorded actions and match counts, historical name, trend, affected identities/destinations, top categories and link to matching logs. DNS `ResolverDecision` is mapped by engine; HTTP/Network `Action`; policy identifier links only if valid. Session egress rules are routing rather than firewall policy; do not include them in enforcement KPIs. Do not trigger edits, auto-blocks or user notifications. Show recorded block events as such, not as confirmed attacks.

## 10. Secondary Network Diagnostics and existing log investigation

Diagnostics is historical troubleshooting, not live router/host monitoring. Use KPI strip, latency trend, reason breakdown, status distribution and destination table. Metrics: median and P95 DNS response, cache hit rate over known eligible flags, DNS result codes (NXDOMAIN distinct from SERVFAIL/REFUSED; generic failure rate only with approved definition), client TCP/TLS and origin TLS handshake measurements (median/P95 only if supported exact/estimated method), rule processing duration if supported, TCP close reasons and eligible error counts/rates, HTTP status distributions (4xx/5xx from Gateway, not automatically origin failures), protocol/port distribution, tunnel utilization and session duration distribution where supported. Percentiles not averaged from daily percentiles; estimated histograms labeled resolution/method; show sample counts/known missing; zero not substitute for no measurement. Separate normal, timeout, failure and unknown reasons. No network health score, no speed test, no live status or duplication of Zephra Cloud Monitor.

Click diagnostic row to filtered existing log view. Analytics uses existing Logs module with date/identity/source/entity filters passed only if supported by actual routes. Preserve server pagination, permission gates and bounded queries. Session detail may show exact validated SessionID-linked network/HTTP records; heuristic DNS candidates clearly separate and labeled approximate, never guaranteed causal link. Preserve history/back navigation. If route or filter is missing, plan an approved small adapter; no new duplicate log explorer. Raw URLs/referrers, IPs and event details are sensitive; expose only through existing authorized views, redact according to policy, do not add unapproved exports. No external telemetry or sharing of family data.

## 11. Network briefing and freshness presentation

Consume stored deterministic observations from the published analytics engine; do not compute new anomaly rules in the frontend or call an LLM. Use up to three on Overview, with a detail drawer for additional observations if supported. Each item has title, concise evidence, time window, comparison baseline, severity, scope, coverage and a supported contextual drill-down. Order by engine severity/recency with stable ties. Example observation types: significant consumption change, leading app/service, newly observed domain/app within retained history, repeated blocks, documented threat-category events, inactive eligible device (no activity, not offline), policy without recorded matches, latency degradation, connection errors, stale or incomplete processing. These are display contracts, not authorization to change existing rule thresholds. Use approved engine rule versions and evidence. No fabricated or duplicate observations; if no applicable observations, show quiet empty state. If unavailable due to coverage or unsupported filter, explain rather than asserting all is healthy. Daily briefings are evaluated for their stored window/scope; do not imply they are recomputed for arbitrary filters. Either query matching published observations or label briefing as latest network-wide report independent of selected range and keep it visually distinct; decide at U0. Do not show unauthorized member-level evidence.

Coverage strip: use actual latest successful ingestion time, latest publication time, range and analytics revision; show per-dataset coverage in disclosure, and distinguish ingestion failure from aggregation failure. If processing in progress, continue serving consistent previous revision with explicit timestamp. If one source is partial, present affected metrics as partial with known intervals; unaffected complete metrics can remain complete. Never mix revisions across dashboard cards silently. On new revision, update applicable results coherently. Never say all four are synchronized unless metadata establishes it for selected scope. No live indicators, fake progress, auto polling that triggers computation, or status badges implying connected WARP devices.

## 12. Conditional decision: public visitor analytics

Public visitor analytics is outside the current four-dataset implementation. If considered, treat it as a **separate planning option**, not permission to expand the production UI or create new ingestion. The four Gateway datasets cannot reliably observe anonymous non-WARP access to public hostnames. Do not invent external visitor counts, derive them from unknown Gateway identities, infer visitors from Access seat status, or call all public-hostname traffic external-only.

At U0, explicitly present two choices for owner approval: (A) proceed with Gateway analytics only and defer public traffic; (B) commission a separate Public Traffic view and its independently scoped data integration. For B, perform read-only feasibility research (no live API calls, billing changes, dataset activation, permissions or implementation): examine current Cloudflare GraphQL Analytics API and zone HTTP request analytics/Log Explorer documentation, account/zone and plan eligibility, dimensions including hostname, sampling/retention/limits and pricing, credential permissions and privacy. Inspect any existing supported zone analytics service in CloudGate. Propose a separate architecture, data contracts, storage/refresh approach, scope, cost and dependency estimates, risks and approval path. Potential metrics **only when verified**: HTTP request volume per public hostname, edge transfer bytes, HTTP statuses, country and bot dimensions; visitor estimates only if definition and data support it. State whether traffic includes family, external users and bots, and whether distinction is possible. Do not combine totals with Gateway bandwidth because of overlap. No named public visitor identities from anonymous data. Public Access authentication logs alone do not capture all bypass/anonymous traffic. If owner approves B, obtain explicit approval of the separate backend/data plan and its UI prototype before actual implementation. No placeholder production tab or fake public metrics. This condition takes precedence over the earlier visual scope list for public visitor analytics only; all other engine scope restrictions remain.

## 13. Analytics API integration and performance

### 13.1 Ownership boundaries

Use the new analytics engine's published query service as the authoritative source. Frontend handles presentation, user interaction, number/date formatting, appropriate chart data shaping and bounded display state, not reclassification or aggregation of millions of records. Do not query SQLite directly from browser, call Cloudflare directly from UI, expose API credentials, invoke background jobs from GET requests, or fetch whole raw datasets for rankings. Reuse actual authenticated server routes. No new cron, engine rebuild or infrastructure. If a metric isn't supported, report missing contract and propose either a bounded existing query or defer it; do not quietly implement a replacement engine. Changes needed to existing service are dependencies for approval, not automatic scope.

### 13.2 Required API capability matrix

Produce at U0 a row for **each KPI, chart, ranking, filter, observation and drill-down** in sections 5–12: screen/component, metric key and definition, actual endpoint/module/file, request parameters, supported dimension/grain, coverage metadata, response fields/types/units, pagination/sorting, authorization, expected row count and estimated payload, unsupported combinations/fallback, evidence/status (implemented / pending / missing), tests and dependency/approval needed. Include actual API response examples from sanitized fixtures or existing tests, not invented production response schemas. Companion engine spec section 10 is intended contract; verify actual implementation. No frontend assumptions about field names. If multiple endpoints share publication revision, use coherent versioning or existing snapshot contract; propose minimal changes if unavailable.

Expected semantic metadata, mapped to actual DTOs: range start/end, reporting timezone, dataset and metric coverage/status, last ingestion and publication, revision, known/missing measurement counts, unit, applicable filters, attribution coverage/method, pagination and sort. Distinguish request success from data completeness. A 200 response with no rows is not automatically zero if coverage is missing. Respect server roles and account/identity scope. Preserve integer precision and nullable values. For exact non-midnight ranges the backend must merge disjoint complete buckets with exact boundary results before ranking; do not approximate by summing daily ranks or calendar-day totals. If not supported, disclose limitation and request approval.

### 13.3 Frontend request lifecycle and performance targets

Reuse project's existing data-fetching approach and chart library if fit. Avoid adding dependencies unless justified in U0. Query only active tab's needed data; lazy-load heavy detail views; parallelize independent lightweight reads with a bounded strategy, not one API call per chart point or entity. Avoid N+1 requests. Use shared filter state and consistent normalized query keys (range, timezone, member, device, metric/context, authorization scope and revision). Use existing client cache if suitable; invalidate when new analytics revision or relevant scope changes; do not leak prior user's results after logout/role change. Cancel/ignore stale results on rapid filter changes; show clear loading/error and retain coherent state. Debounce search; server-side paginate tables; use lightweight charts and accessible alternatives. Do not add continuous animation, huge DOM/SVG or unnecessary full-history browser memory usage. Responsive chart sampling/downsampling must preserve truthful peaks and totals or be clearly documented; prefer engine's appropriate grain.

Acceptance targets inherited as proposals from background spec (not measured guarantees): overview and standard 7-day ranking API p95 <300 ms; 30-day ranking <500 ms; 365-day ranking <1 s; full dashboard p95 <2 s on intended local access path; no material degradation during background processing. U0 define test setup, network/device, representative volume (previous estimate 61k raw rows/day incl assumed sessions, 22.265M/year, not actual telemetry), cold/warm cache, sample count, existing baseline and concurrent workload. Measure API and UI render separately, request count, payload, memory, responsiveness and correctness. Test 24h exact windows, 7/30/90/365 days, filtered scopes and drill-down. Do not promise targets before benchmarking; identify gaps, tune query shapes and UI first. Caches/rollups only with approval and measured need. Never load all raw logs or circumvent engine filters to meet a speed target.

## 14. Prototype deliverables and fidelity (U1 only)

After explicit U0 approval, build an isolated clickable browser prototype, using the actual approved design-system skill tokens and component behavior. Reuse actual app shell visuals when permitted, but use synthetic anonymous data and isolated state; no live API, real logs, credentials, production route registration or data writes. Owner approves prototype location/tool at U0; do not introduce a production dependency just to preview. Supply runnable preview instructions and screenshots for desktop/mobile, Light/Dark/System behavior. Include Overview, Internet Activity, Family & Devices (members/devices and detail), Cloud Services (cards and detail), Security & Policies (both subviews and policy detail), secondary Diagnostics, briefing detail, coverage disclosure and existing-log drill-down interaction concept. Include conditional Public Traffic only if separate scope explicitly approved. Prototype must cover every approved feature and each approved control must respond to clicks/keyboard with realistic coherent fixture state (tabs, date/member/device filters, ranking metrics, pagination, sorting, details, back, reset, chart selection, status/error/empty states). Do not use scaled numbers as simulated period queries; fixtures should aggregate coherent records across selected windows and preserve distinct identities/unknown buckets. Label all preview data synthetic. No fake production success, placeholder controls that do nothing or UI elements outside scope.

Include high-fidelity desktop screenshot for every top-level screen, representative tablet/mobile sizes, both themes, drawers and key error/partial states; review typography, contrast, spacing, tab order, canonical materials, chart legends/axes/units, tabular alignment, focus and touch targets. Compare against concept PNG and skill references; document intentional differences. No approximation of canonical tokens. Preserve existing product marks. Run skill validation scripts in permitted isolated context; if unavailable, report and propose manual validation. Provide inventory of screens, interactions, metric-to-component mapping and fixture scenarios, explicit unresolved gaps, accessibility checks and visual deviations. STOP at U1 for approval. Approved browser prototype is production baseline; do not redesign during production integration. Data length/empty/loading/accessible behavior differences are legitimate only when documented; any material layout, color, typography, chart, navigation or scope deviation returns for owner approval before proceeding.

## 15. Production implementation sequence (U2 only)

1. Reconfirm finalized engine/API contract and clean boundaries with ongoing ingestion/engine work; revalidate U0 assumptions. Freeze approved prototype and scope; identify revision and baseline screenshots.
2. Integrate route shell, tabs, filter state, shared layout and canonical tokens through existing app architecture. Do not change global unrelated components except approved necessary reuse.
3. Implement typed query adapters, coverage/formatting utilities, authorization checks and shared KPI/chart/ranking/table/detail components; connect to verified analytics endpoints. Use existing backend tests or sanitized fixtures for contract validation.
4. Wire Overview and Internet Activity, then Family & Devices and Cloud Services, then Security & Policies and Diagnostics/briefing. Reuse components; no new engine-side computation without approval. Keep old behavior until replacement ready if approved rollout plan requires it.
5. Connect existing log/policy/service drill-down routes and verify filters, authorization, browser history, keyboard and mobile interactions.
6. Validate all states, figures, coverage, responsive themes, performance and accessibility against approved prototype, fix approved scope defects. Do not remove old APIs/modules unless confirmed unused and approved.
7. Present implementation report, test evidence, before/after images, deviations, measured performance, unresolved issues and rollback/deployment instructions. Do not deploy automatically. Public integration separate if approved.

Use smallest compatible changes. If approved plan is blocked by missing backend capabilities, stop affected work and report dependency; do not invent data or change API semantics silently. No schema, retention, migration, scheduler, credentials, billing, Cloudflare settings or production data change without separate explicit approval. Do not alter existing personal/family privacy or role boundaries. Rollback should restore previous analytics UI and route behavior without undoing independent ingestion/engine work or deleting data. Propose compatible rollout mechanism during U0; don't add feature flag infrastructure unnecessarily.

## 16. Required risk assessment

The following is a starting list. U0 must provide repository-specific evidence, severity, likelihood, impact, owner, mitigation, validation and residual risk for each applicable risk, plus discovered risks. Do not just restate this table.

| Risk | Mandatory mitigation / validation |
|---|---|
| Engine still in progress / incompatible DTO | Inspect actual contract, identify blockers and plan sequencing; no simultaneous conflicting modifications; contract tests before U2 |
| Analytics UI reintroduces raw scans | Trace endpoint query path, inspect plans/measure; standard dashboard only reads approved aggregate queries |
| Data coverage interpreted as zero | Typed status and per-metric coverage; test missing historical session data vs covered zero |
| Bytes counted repeatedly across joins | Engine authoritative session attribution; reconcile total and exclusive composition; no client-side sum across app matches |
| Public traffic confused with family Gateway scope | Scope labels and separate decision/data source; no external identity assumptions or sum overlapping totals |
| False distinct counts or misleading rates/percentiles | Use engine exact distinct and numerator/denominator; percentile method labeled; tests for repeated users across dates |
| Misleading time range | Show actual UTC-derived local boundary and timezone; verify exact 24h non-midnight ranges; no live current-day inference |
| Filter ignored or stale response | Capability matrix, cancellation/response identity, scope-safe cache, state tests |
| Inconsistent publication across cards | Revision/snapshot coordination, preserve last coherent result with status; test mid-refresh |
| Sensitive family activity disclosure | Server authorization, scope cache keys, redaction, no live prototype data; negative permission tests |
| Visual drift from Zephra | Canonical skill tokens, prototype approval, visual regression review, no ad hoc themes or glows |
| Dense charts inaccessible/mobile overflow | Responsive and keyboard tests, table alternatives, color+labels, contrast, reduced effects |
| Overloaded server during job | Bounded queries/lazy loading, benchmark concurrent analytics worker, no extra cron or polling |
| Existing UI/route regressions | Inventory old functionality, verify navigation, existing log/policy workflows and backward compatibility |
| Dependency and bundle bloat | Reuse libraries; justify and approve any additions; measure load/render |
| Missing design skill | Report blocker and version, obtain owner-approved canonical source, no claim of compliance |
| Misleading concept image | Use coherent fixtures; prototype baseline; review numeric labels, totals, actual navigation and semantic colors |
| Prototype differs from production | Capture baseline and side-by-side evidence, owner approval for material deviations |
| Rollback conflicts with other workstreams | Isolate changes, preserve data and independent engine/ingestion, no destructive git operations |

## 17. Acceptance tests and completion criteria

U0 must map each test to the actual component/API, fixtures and automation/manual approach. U1 uses synthetic fixtures; U2 tests actual approved integration with safe test data. No test requiring writes or live credentials before authorized gate. Proposed minimum scenarios:

| ID | Scenario / expected result |
|---|---|
| F01 | Existing app nav and Analytics tabs work; no duplicate top-level nav or unrelated feature removal |
| F02 | Date preset changes actual range and all applicable data; 24h uses latest published window |
| F03 | 365-day range, custom local date boundaries, partial day and retention limits handled honestly |
| F04 | Member/device filters are dependent; invalid selection handled; no global KPI under member filter |
| F05 | Unsupported filter combinations explicitly unavailable; no unlimited fallback |
| F06 | Ranking metric switches DNS/HTTP/network/bytes with labels, correct ordering, tie handling and no stale unit |
| F07 | Top-N share uses full eligible denominator; long-range rank computed from values not rank positions |
| F08 | Domain and HTTP host lists separate; sort/pagination preserve filters |
| F09 | Active member/device distinct across multiple days; unknown preserved; inactive does not mean offline |
| F10 | Total transfer directions reconcile when complete; missing direction shows partial not exact |
| F11 | Service identity independent of route; known public service hostname via WARP attributed only if verified |
| F12 | Exclusive composition reconciles with measured bytes; unclassified remains visible |
| F13 | Ambiguous application session not assigned full bytes to multiple apps; coverage disclosed |
| F14 | Category incidence overlaps labeled; no misleading pie percentage |
| F15 | Block totals per source correct; non-Allow DNS result not blindly block; threat subset not double-counted |
| F16 | Policy with no matches, disabled/new/deleted policy and current/historical names handled correctly |
| F17 | Diagnostic rates use eligible known denominator; DNS result code categories accurate |
| F18 | Median/P95 valid method or unavailable/estimated label; no average of daily percentiles |
| F19 | Session bytes attributed to end time; long session not treated as throughput or screen time |
| F20 | Member/device/app/service/policy details preserve filters and provide authorized log navigation |
| F21 | Existing log viewer handles bounded query, pagination, exact vs heuristic correlation, Back restoration |
| F22 | Network briefing uses persisted evidence, correct window/scope, empty and unavailable states |
| F23 | Successful covered zero differs from historical unavailable, partial dataset, stale and failure |
| F24 | Analytics processing shows prior coherent revision; after publish all relevant panels reflect consistent new data |
| F25 | Rapid filters, aborted/late requests, page navigation do not show stale results as current |
| F26 | API timeout/error, retry read, permission denied and loading skeleton handled accessibly |
| F27 | Unauthorized member/raw URL/identity request denied server-side; cache not shared between roles |
| F28 | No public visitor metrics fabricated from Gateway data; separate feature only if approved |
| F29 | Dark/light/system use canonical tokens; no local approximations; existing theme preference preserved |
| F30 | Mobile/tablet/desktop layouts meet skill rules and no page overflow at 320px |
| F31 | Keyboard-only tab/filter/drawer interactions, focus restore, accessible labels, chart alternatives |
| F32 | WCAG contrast, color-independent chart legend/semantic states, reduced-motion/effects and touch targets |
| F33 | Prototype every approved control functional with coherent synthetic fixtures; no production writes |
| F34 | Production visual comparison against approved prototype and skill, deviations documented/approved |
| F35 | Routine requests use aggregates; no raw full-history scans/browser ingestion; measure payload/request count |
| F36 | Representative 7/30/90/365-day and 24h performance, identity filters, concurrent job tests measured |
| F37 | Existing CloudGate app features, other routes, settings, logs/policy operations unaffected |
| F38 | Rollback restores previous UI without data loss or interfering with engine/migration |

U2 complete only when approved scope implemented, all mandatory tests executed or explicitly marked blocked with reason, results and evidence supplied, open defects disclosed, no unapproved changes, actual performance and coverage measured, production visual comparison reviewed. Do not claim success based solely on compilation or screenshot. Do not substitute synthetic production metrics when integration fails.

## 18. Mandatory U0 report (present before any implementation)

In addition to this section, the report must satisfy the attribution supplement §§11–12: actual physical field mapping, reference lookup contract, service/user attribution capability matrix, mapping lifecycle, validation plan and additional M01–M30 cases. The report must distinguish actual implemented capability from planned or missing capability. Do not duplicate work on the engine. If mapping/attribution is not ready, list it as a dependency with separate approval.

Provide a comprehensive, repository-specific planning report in chat, organized as follows:

1. Executive summary and precise scope (core, extended, deferred, conditional Public Traffic choice).
2. Current-state findings with actual file paths, versions, routes, components, styling, skill location/version, existing features, and evidence. Distinguish observed facts from assumptions; report unavailable repository elements.
3. Status/dependency analysis for the separate Log Explorer and analytics-engine workstreams; actual API readiness, blocking features and proposed sequencing. No reimplementation.
4. Screen-by-screen feature/KPI/visualization inventory with actual API/DTO/metric/filter/coverage/authorization mapping (section 13.2); note exact vs conditional vs unsupported. Include existing feature preservation matrix.
5. Proposed UI architecture, route map, component inventory and reuse, data-fetching/state/cache/error/revision handling, responsive layout and drill-down design. Justify decisions against actual codebase; challenge specification where better alternatives exist.
6. Zephra design-system compliance strategy with canonical skill/tokens, theme/material rules, accessibility and how existing shell is preserved.
7. U1 prototype plan: location, tech approach, screen list, interactions, fixture scenarios, state/theme/breakpoint coverage, fidelity validation and review deliverables. No creation yet.
8. Public Traffic separate feasibility and recommendation per section 12; data-source options, entitlement/cost uncertainty, overlap/privacy, requested decision and separate approval path.
9. U2 production implementation plan with phases, dependencies, exact expected created/modified files, API changes requiring approval, scope boundaries and rollback/deployment approach.
10. Performance and resource strategy with measurable benchmark plan, acceptance targets and database access implications; no unmeasured claims.
11. Security/privacy and accessibility strategy, coverage/metric correctness rules, existing authorization preservation.
12. Detailed risk register: ID, cause, likelihood, impact/severity, mitigation, validation, residual risk, owner/decision required; include schedule/dependency and regression risks.
13. Test matrix, test environments and acceptance criteria, visual comparison method, and what constitutes done.
14. Proposed deviations: original requirement, alternative, rationale, benefits/trade-offs, impact, performance/cost and approval needed; list unresolved questions and decisions explicitly.
15. Approval request: summarize exactly what U0 approval would authorize (prototype only), what is not authorized, and production approval requirement. Use mandatory stop sentence in section 0.

U0 is not a design-build mandate. Do not write even a scaffold or prototype before owner approval. Do not assume a missing field or unavailable API can be supplied later without consequence. The agent is expected to challenge the proposed UI and implementation approach with evidence, not agree automatically. Once the report is presented, STOP and await approval.

## 19. References

Internal source hierarchy: approved owner decisions and gate restrictions; current approved Zephra design-system skill (canonical tokens/usage); approved interactive prototype for visual/interaction baseline after U1; this UI specification for proposed functional scope; `CloudGate_Background_Analytics_Specification.md` for metric/coverage/aggregation contracts; `CloudGate_Log_Explorer_Migration.md` for source/persistence contracts; actual repository and official documentation for verified implementation capabilities. Conflicts are reported for decision, not silently resolved. None of the companion documents authorizes this new development work.

Official references for field and API validation (check current documentation in U0 when relevant; no new Cloudflare ingestion work implied):

- Gateway DNS: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_dns/
- Gateway Network: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_network/
- Gateway HTTP: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/gateway_http/
- Zero Trust Network Sessions: https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/account/zero_trust_network_sessions/
- Gateway activity logs: https://developers.cloudflare.com/cloudflare-one/insights/logs/dashboard-logs/gateway-logs/
- Log Explorer: https://developers.cloudflare.com/observability/logs/log-explorer/
- Log Explorer pricing: https://developers.cloudflare.com/observability/logs/log-explorer/pricing/
- Conditional public traffic feasibility only: https://developers.cloudflare.com/analytics/graphql-api/ and https://developers.cloudflare.com/logs/logpush/logpush-job/datasets/zone/http_requests/
- Cloudflare access user reference: https://developers.cloudflare.com/api/zero-trust/access/users/methods/list/
- SQLite query planner (for integration review, not frontend direct access): https://www.sqlite.org/queryplanner.html
- Accessibility: https://www.w3.org/TR/WCAG22/
- Next.js official docs (verify actual installed version): https://nextjs.org/docs

## 20. Final intent

A compact, accurate, responsive family network intelligence experience with the Zephra visual identity; backed by existing daily background analytics, not raw-log ranking on demand. The concept image is inspiration, canonical skill is the visual authority, the approved prototype is the production UI baseline. The current task ends at the U0 planning report and waits for explicit owner approval. Actual development requires both approvals. No exception by delegation, inferred approval, or earlier workstream authorization.
