# Gate U1 review — Analytics UI

## Open the prototype

Open [index.html](prototype/index.html) in Chrome or Edge. It runs directly from disk with bundled CSS and JavaScript. No build, local service or connection to CloudGate is necessary. Use Appearance in the sidebar for Dark, Light and System. Preview scenarios at the bottom right are a review-only fixture control. All data and references are anonymous synthetic examples. The default scope covers 10–16 December 2026 in Asia/Kolkata, seven complete reporting days.

The main navigation retains CloudGate labels and layout. Navigation to unrelated management pages displays an isolated handoff preview; production uses the current routes. The Analytics controls are real local interactions. Preview file names and services are synthetic reference records, not additional production entities. The scope applies the owner-approved five-bucket classification, with current-only historic candidates retained in the unclassified bucket. Download and upload values use decimal units. Known bytes sum once per canonical synthetic session, separately from independent DNS/HTTP/Network observations. The fixture uses one deterministic set of sessions/events for each date and identity scope; period changes do not scale static values.

## Review walkthrough

1. Open Overview. Select last 24 hours, 7/30/90/365 days or a custom date range. Compare transferred bytes and the five composition buckets. Open the coverage disclosure.
2. Select a member then a device. Check dependent device choices. Reset restores seven days and all identities. The latest briefing always shows its own fixed all-member/all-device reporting period.
3. Internet Activity: switch ranking metrics, category/source, application and host filters. Sort and page rankings. Open an application, domain or heatmap cell and inspect the detail. Open the Logs investigation preview.
4. Family & Devices: switch Members/Devices; open observed identities and a registered inactive reference. Casey demonstrates falling back to a recorded email when the User name is blank. Unknown is a separate identity bucket.
5. Cloud Services: change service and route filters, inspect a configured service, its evidence, member/device and route breakdown. Open the unclassified and ambiguous composition buckets to examine evidence. Existing Application references supply names and aliases; the mark falls back to a neutral cloud if no logo is available.
6. Security & Policies: switch Protection/Policy Activity, change source/outcome/policy, inspect blocked domain/device/policy and matching Logs. Disabled policy is separate from an eligible no-match policy.
7. Network Diagnostics: open the secondary link at the bottom of the Analytics page. Select destination, close reason or event protocol. Inspect known averages, min/max, counts, cache rate and failure/code/reason lists. Percentiles are intentionally deferred as directed by the owner.
8. Use Preview scenarios to demonstrate loading, covered zero, partial, stale, unavailable, ambiguous, error and permission denied. Retry restores the complete synthetic read. Use reduced transparency to inspect solid material fallback.

## Screenshots and review evidence

[Visual review gallery](prototype/gallery.html) links each captured screenshot. All 6 views have desktop 1440px, tablet 768px and mobile 390px captures in both themes. Additional captures show subviews, drawers, 320px reflow, state scenarios and reduced transparency. See the generated [verification results](prototype/screenshots/verification.json). The gallery uses full-page captures for main views; fixed background/viewport elements can change at screenshot boundaries, so review the runnable browser for the primary visual baseline.

## Zephra design-system compliance

| Requirement | Prototype treatment | Evidence |
|---|---|---|
| Canonical token version | Exact copied `tokens.css` and reference primitives `components.css` from installed zephra-design-system v2.1.0. | Token validator output 78 opaque, 48 glass-composite, 72 ambient contrast pairs, zero errors. |
| Ambient and surfaces | One warm/cool/neutral radial canvas; 50% M1 cards, opaque charts/tables; bounded sidebar glass and floating drawer. | Both theme screenshots; reduced-transparency capture. |
| Color and typography | System Segoe UI stack, token-based sizes/geometry, semantic action colors, cyan/amber directional chart series, neutral unknown chart role. | Browser captures; no external assets or fonts. |
| Theme | Light, Dark and OS System selection, persisted in isolated browser storage. | Theme screenshots and reduced-effect state. Production theme integration needs U2 review because current CloudGate shell forces dark. |
| Responsive | Existing sidebar concept, tablet rail, mobile navigation; wrapping KPIs, filters and localized table/heatmap scrolling. | Browser document width checks at 1440/768/390 and representative 320. |
| Accessible controls | Native labeled selects/buttons, link labels, visible focus, native modal dialog, Escape and chart data disclosure. Table sort state and pagination bounds are explicit. | Browser keyboard checks; no formal accessibility certification or screen-reader testing. |
| Material fallback | Reduced transparency removes gradient and backdrop blur; touch/mobile use solid nav/drawer and retain inexpensive card tint. | Reduced-transparency screenshot, static CSS review. |

The functional scope of this prototype includes six Overview KPIs as approved. At narrow widths the tabs scroll internally, heatmap cells have a horizontally scrollable larger touch grid, and tables scroll within their labeled regions. The main view uses the existing CloudGate navigation labels and product mark convention. The prototype review controls are not part of the production design. Actual logo values in U2 will come from Server Profile/Application data.

## Implementation readiness and limitations

The separate [U1.5 Analytics Engine readiness plan](U1.5-Analytics-Engine-Readiness-Plan.md) includes the complete screen-to-API readiness matrix, mandatory and optional backend dependencies, proposed aggregate changes, migration and publication strategy, performance validation, rollback and risk register. The prototype deliberately exercises intended analytical capabilities that require those dependencies. No existing production source, schema, ingestion job, API or database has been changed by this initiative.

The static prototype calculates over a bounded synthetic fixture dataset only. Production must consume published aggregates and typed, validated APIs. Management-page handoffs and Logs investigation are isolated previews, with up to 25 matching example records; the existing production log viewer owns actual pagination, export, authorization and raw event details. The prototype's synthetic reference coverage is known by construction. Actual historical mapping validity, eligibility and source-level coverage require the approved backend implementation. Briefing is a coherent fixture report independent of the current filters. Median/P95 and advanced distributions are deferred per owner decision. The category selector is labeled event category because overlapping event incidence cannot drive exclusive bandwidth classification. Exact timestamp custom sub-day ranges depend on engine validation; current prototype supports date-only custom ranges and published 24-hour preset. Real touch hardware, screen readers, Firefox/Safari and actual contrast on all composited backdrops remain U2 verification work.

## Gate decisions requested

- Review and approve the clickable baseline and any layout or label changes.
- Separately approve or request revisions to U1.5, especially canonical historical mapping metadata, consolidated read contract and incremental aggregate changes.
- After U1.5 is implemented and validated, separately authorize U2 production UI integration. No deployment is included.

## Browser evidence summary

The Chromium verification exercise captures the six main views at three viewport widths in both themes (36 combinations). It also captures the additional subviews, individual detail drawers, coverage, all eight non-default data scenarios and reduced transparency. The test checks document horizontal overflow, 320px Overview reflow, a selected member reducing the eligible data, ranking metric switching, sorting and pagination, open detail/Logs handoff, Escape, modal Tab containment, full-year range, unique fixture session IDs and exact composition reconciliation. The browser run is a prototype test, independent of production CloudGate. A first browser pass found mobile overflow and a subsequent pass found a single-control modal focus escape. Both were corrected and rerun. The final browser log and screenshot gallery provide evidence; OS screen reader, physical touch and 200% zoom checks remain outstanding.

## Approved U1 amendment — dark production baseline

The owner approved the dark Graphite Ember prototype only for production. The isolated light and System modes remain design references. The revised prototype adds compact five-row summary pages, a View all/Show 10 interaction for longer lists, a secondary header Diagnostics action, human-readable source labels, stable source chart colours and labelled mobile chart scrolling. Theme architecture and unrelated production screens are unchanged. The development pipeline still requires U2 approval after U1.5 review.
