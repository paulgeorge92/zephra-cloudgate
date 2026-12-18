# Prompt to paste into Codex

Act as a Senior Software Architect, Frontend Architect, UX Designer and Performance Engineer for Zephra CloudGate. Your new assignment is the Analytics UI on top of the already assigned Log Explorer migration and Background Analytics Engine.

Read `START_HERE.md` in the supplied `CloudGate_Analytics_UI_Handoff` folder and follow its reading order. Read the UI specification and data mapping/attribution specification in full. Review the overview concept image. Reuse the architecture, data model, design and two earlier workstream specifications already available in your repository or prior task context only as needed to verify dependencies; they are intentionally not bundled again. Do not redo those assignments. Locate and read the existing centrally maintained `zephra-design-system` skill, including canonical tokens and reference materials. Use Zephra UI 2.1 Luminous Precision / Balanced Ambient unless a different revision is explicitly approved. Do not duplicate or modify the skill. Report if it cannot be found.

## CRITICAL: Gate U0, planning only

Do not begin implementation. You are authorized only for read-only repository inspection, technical/documentation research and planning. Do not create or modify code, prototypes, migrations, test/config files, dependencies, background jobs, data, Cloudflare settings, or run write-producing builds/tests/backfills, commit, push, deploy, use live credentials, or delegate implementation. Do not interfere with the previous ingestion/engine workstreams or interpret their approvals as permission for this one. Do not assume their work is complete. No production integration or prototype work until I explicitly authorize the relevant gate.

## Required architecture and data assessment

Inspect the actual repository, Prisma schema/migrations/initializer, NestJS services/controllers, Next.js pages/components, central API client, shared DTOs, actual analytics engine query/coverage contracts, application and user projections, scheduler and current uncommitted changes. Confirm actual paths, columns, types, IDs, API endpoints, filters, aggregate grain, publication revisions, authorization and existing tests. The snapshots are not proof of the current working tree. Identify implemented, pending, missing and incompatible contracts with file/symbol evidence; do not fabricate them.

The attribution specification is mandatory. Reuse existing `Application` and `User` tables, names, logos and stable identities. Identify managed services dynamically from verified hostname/AUD/private IP-port mappings; never hardcode Memora, Zephra Movies or other services, never infer an app solely from a tunnel ID, and never assign bytes twice. Keep unknown/ambiguous attribution explicit, service identity separate from routing, and internet app taxonomy separate from local applications. Use recorded email to resolve a nonblank `User.name` when normalized email matches; otherwise show email, then verified identity fallback or Unknown user. Do not group by display name or assume account-member IDs equal Gateway IDs. Resolve display labels without rebuilding historical facts. Use precomputed aggregate values and dynamic rankings, not full raw-history scans or stored top-N ranks. The UI must consume existing analytics contracts, not implement another ingestion/classification/aggregation engine. Missing backend capability is a dependency to plan and approve separately.

Scope: Overview, Internet Activity, Family & Devices, Cloud Services, Security & Policies, secondary Network Diagnostics, stored Network Briefing, supported filters, data freshness/coverage and existing log/management drill-downs. Public visitor analytics is separate and not approved for implementation. Do not invent live data, screen time, or external visitor metrics. Follow the canonical Zephra design system; preserve existing shell, theme preferences, reusable UI and unrelated functionality.

Challenge any proposed architecture or design decision that conflicts with actual repository evidence or would lead to unnecessary complexity, resource consumption, inaccurate data or poor UX. Present alternatives with technical justification, trade-offs, risk and impact. No silent deviations. Do not invent missing fields, endpoints or sample results as operational facts.

## Required deliverables before approval

Present one comprehensive, repository-specific plan satisfying the UI specification §18 and attribution specification §§11–12. Include:

1. Current-state assessment with exact repository evidence and workstream readiness.
2. Gap/dependency analysis, actual architecture and proposed module/route/component changes.
3. Source-to-physical-field mapping (dataset, local model/property/column, type, transformation, nullability, coverage, metric).
4. Reference mapping, normalization, lifecycle, historical validity and conflict handling, especially Application/AUD and User email/name resolution; exact service and internet app attribution and byte reconciliation logic.
5. Screen-by-screen KPI/chart/ranking/filter/drill-down to actual API/DTO/aggregate-grain matrix; capability, revision, coverage, supported filter combinations, pagination, missing fields and safe unavailable states.
6. Data fetching, caching, UI state, responsive layout, canonical Zephra design compliance, accessible charts, authorization and privacy strategy.
7. Interactive prototype plan for every approved screen and state using synthetic data; visual fidelity and production comparison method.
8. Phased implementation plan, expected files, dependencies, minimal proposed backend changes (separate approval), retention/rollback, regression testing and performance benchmark methodology.
9. Detailed repository-specific risk register: risk ID, cause, likelihood, impact/severity, mitigation, validation, residual risk and owner decision. Include attribution accuracy, shared destinations, missing fields, identity confusion, duplicate bytes, historical mapping, late arrival, coverage, SQLite load, privacy and concurrent workstreams.
10. All proposed deviations, unresolved decisions, exact scope of approval and validation scenarios (including M01–M30 from attribution supplement and F01–F38 from UI spec). Do not claim real-data validation unless explicitly authorized and performed; propose safe synthetic and bounded redacted validation steps.

## Mandatory stop

After presenting the plan, STOP. Wait for my explicit U0 approval before creating any prototype. U0 approval authorizes only U1: an isolated production-quality interactive clickable prototype using coherent synthetic data, all approved analytics views, filters, rankings, drill-downs, dark/light/system behavior, responsive layouts and realistic loading/error/coverage states. Present it and STOP again. Do not begin U2 production implementation until I explicitly approve that prototype AND authorize development. Production must match the approved prototype and use the actual analytics engine; request approval before any material deviation.

Conclude the current U0 response exactly:

"Analytics UI planning complete. No implementation changes have been made. Awaiting your explicit approval to begin the interactive prototype."
