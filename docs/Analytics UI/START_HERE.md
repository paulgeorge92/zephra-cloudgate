# CloudGate Analytics UI | Final Codex handoff

**Date:** 17 December 2026  
**Current assignment:** U0 read-only planning for Analytics UI  
**Production development:** NOT authorized

## 1. What to do

Read the new UI and mapping specifications in this package and the owner's centrally maintained `zephra-design-system` skill. The owner has already assigned the Log Explorer migration and Background Analytics Engine separately. Your current assignment is to plan the Analytics UI consuming those workstreams, including verifying application/user/service attribution contracts. Do not redo earlier assignments, modify their source, or assume they are complete. Respect concurrent changes.

## 2. Reading order and authority

| Order | File | Role |
|---:|---|---|
| 1 | `START_HERE.md` | Current scope, authority, approval gates |
| 2 | `CloudGate_Analytics_UI_Implementation.md` | Revised primary UI specification: screens, KPIs, interactions, API integration, design, tests and gates |
| 3 | `CloudGate_Analytics_Data_Mapping_and_Attribution.md` | New repository-specific mapping and attribution specification; explicit Application and User reuse and email/name behavior |
| 4 | `architecture.md`, `datamodel.md`, `design.md` (already available in the existing repository/context) | Owner-supplied snapshots of existing CloudGate; verify current repository before implementation |
| 5 | `CloudGate_Background_Analytics_Specification.md` | Previously assigned engine contract; reference only for this assignment |
| 6 | `CloudGate_Log_Explorer_Migration.md` | Previously assigned ingestion/field contract; reference only for this assignment |
| 7 | `CloudGate_Analytics_Overview_Concept.png` | Synthetic overview visual direction; not production spec or actual analytics |
| 8 | Existing centrally maintained `zephra-design-system` skill | Canonical Zephra UI 2.1 (or owner-confirmed revision), tokens, materials, component and accessibility guidance |

`CODEX_PROMPT.md` is the execution prompt to paste into Codex. It is not a separate implementation workstream. Only the new UI workstream files are bundled here. The earlier migration and engine specifications and architecture/data model/design documents have already been supplied to Codex; reuse them from their existing repository locations or prior task context when relevant. Do not expect duplicate copies in this folder or repeat the earlier workstreams. If an essential contract cannot be recovered, report that specific gap during U0. The design skill is intentionally not duplicated in this package. Resolve it using existing Codex skill discovery; if missing or revision differs, report the blocker and ask for the canonical location/version.

### Precedence and reconciliation

- This document and the prompt establish authorization: U0 planning only. Earlier specifications cannot override this gate, even if they contain implementation instructions or have existing approvals for other tasks.
- The revised UI specification defines product scope and interaction behavior. The attribution supplement refines mapping, identities, lifecycle and data accuracy. In those areas its specific requirements supersede earlier generic suggestions (notably duplicate service/user catalogues and assumed mappings).
- The checked-out source, schema and verified provider contract establish actual implementation facts. Snapshots and earlier specifications are evidence of intended/documented behavior, not proof that an endpoint or field exists. Report conflicts and propose decisions rather than changing requirements silently.
- Canonical skill tokens/guidelines govern design; the approved clickable prototype becomes visual/interaction baseline after U1. The PNG is inspiration only. Do not reproduce mockup numbers, extra controls or hypothetical routes as production facts.
- Public visitor analytics is not part of the four-dataset production scope. If discussed at U0, identify a separate optional data-source proposal with cost, feasibility and approval, not an implementation requirement.

## 3. Non-negotiable product requirements

Use five primary analytics views (Overview, Internet Activity, Family & Devices, Cloud Services, Security & Policies), secondary Network Diagnostics, stored Network Briefing, supported filters and drill-downs into existing logs/management views. Actual engine support determines availability. Preserve current app shell and all unrelated behavior. Use existing single SQLite persistence and background aggregates; no full-history raw scans during dashboard load or fixed-rank storage.

Self-hosted services are dynamically identified from existing `Application` records and verified provider metadata. Use stable `Application.id`, existing name/logo, public hostname aliases, verified Access audience and private destination matching; retain ambiguous/unknown cases. Do not duplicate the service catalogue or hardcode app names. Session byte totals are measured only from verified canonical Network Session facts; each eligible fact belongs to exactly one service bucket. Separate service identity from route and internet app taxonomy.

User display: if recorded email uniquely matches normalized `User.email` and `User.name` is nonblank, show name; otherwise show recorded email. With no email or verified identity show Unknown user. Group/filter by stable identity, never display names. Do not assume account-member ID equals Gateway UserID. Resolve presentation without rewriting historical facts on a rename. Protect family activity with actual server-side authorization.

Only family members use the organization's WARP. Public hostname access by an outside visitor without Gateway is not captured by these four datasets. Use explicit observed/partial/stale/unavailable states and no invented public visitor statistics or screen time.

## 4. Approval gates

| Gate | Allowed work | Mandatory stopping point |
|---|---|---|
| U0 (now) | Read-only repository and documentation analysis, implementation planning, risk and mitigation assessment | Present detailed repository-specific plan, actual data/API/attribution matrices, dependencies, proposed scope, design and prototype plan, tests, risks, mitigations and unresolved decisions. STOP. |
| U1 (only after explicit U0 approval) | Isolated, production-quality interactive prototype using coherent synthetic fixtures, canonical design tokens, all approved screens/interactions/themes/responsive states | Present prototype and deviations; STOP. No production integration. |
| U2 (only after explicit prototype approval AND authorization to develop) | Implement only approved plan/prototype and approved integration changes | Test, benchmark, compare prototype/production, report results and risks. Return for approval before material deviation. No deployment or live Cloudflare changes without authorization. |

Before U0 approval, do not create/modify source, prototypes, migration/test/config files, install dependencies, mutate data, execute jobs/backfills, invoke live credentials, run write-producing builds/tests, commit, push, deploy, or delegate implementation. Read-only investigation and static analysis allowed. Report evidence in chat; writing a plan file to repository requires separate permission. This gate does not cancel independent existing assignments; it constrains this new task. Do not use concurrent work as permission to modify overlapping files.

At end of U0 say: **Analytics UI planning complete. No implementation changes have been made. Awaiting your explicit approval to begin the interactive prototype.**
