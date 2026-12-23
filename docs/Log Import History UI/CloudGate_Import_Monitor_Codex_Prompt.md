# CloudGate — Import History UI redesign

## Request and scope

Redesign the existing **Logs → Import history** interface. The current nested accordion structure makes it difficult to distinguish an import run, its whole-run dataset totals, and a single day's dataset details. This is a focused UI and interaction improvement, not an ingestion-engine redesign.

Use the centrally installed **zephra-design-system** skill and the established **Zephra UI 2.1 / Graphite Ember / Balanced Ambient dark theme**. Reuse existing CloudGate shell, typography, icon library, components and tokens. The attached images are the visual target:

- `CloudGate_Import_Monitor_Desktop.png` — selected import in a persistent master–detail layout.
- `CloudGate_Import_Monitor_Dataset_Detail.png` — focused drawer for one date/dataset cell.
- `CloudGate_Import_Monitor_Mobile.png` — full-width selected import view on mobile.

The example counts are transcribed from the supplied import screenshots; unknown daily counts are shown as dashes. **Never hardcode those values, labels describing a mockup, or the generic brand icon in production.** Use the actual API records, current brand assets, and real CloudGate navigation. Preserve the exact original metric definitions and status semantics; images establish visual organization rather than a new data contract.

## 1. Desktop master–detail layout

- Keep the existing Logs page and tabs. Within Import history, use a persistent run list on the left (approximately 280–340px, responsive) and selected run detail on the right. Do not add a new main navigation destination.
- Show import type (manual/scheduled), precise start time in IST, textual status and status color for each run. Include available summary counts, verification coverage, retry/skip indicators and requested range or elapsed duration when supported by the existing data. Do not fetch large detail payloads for every history entry solely to populate a badge.
- Highlight the selected run with a distinct amber border/accent. Select the newest running run by default if one exists; otherwise select the newest available run. Preserve a user's explicit selection across refresh/polling. Use stable import-run identity, not array index.
- Support status filtering, existing sorting/pagination/load-more behavior, empty history, and selection of any accessible run. Keep the existing live update mechanism; do not introduce overlapping polls or additional network calls per cell. Reuse an existing fetch/refresh mechanism.
- The selected run must have one clearly bounded detail workspace, separate from the next run. No nested full-width accordion expansion of import history rows.
- Ensure a long run list or large date range can scroll without losing the selected run, section headings or essential controls. Avoid awkward multiple nested scroll regions; preserve keyboard accessibility.

## 2. Selected import summary

Show the run type, status, requested IST date range and day count, started time, elapsed/completed duration, and last activity. Display a small, readable grid for fetched records, newly saved records, days verified, and last activity. Keep numeric values prominent. Use existing authoritative run-level totals where available; if deriving a total across datasets, label it as records across datasets (not unique requests, visits, sessions or people), verify its relationship with the source metrics, and do not double-count retries.

For a running import, present a single live status panel identifying the dataset, date, current stage, scan-through timestamp and known current dataset/day counts. The ratio of fetched to initial source count is only a progress reference, not proof that the same percentage has been verified. Initial source counts and actual fetched counts can differ; handle zero, unknown or changing denominators safely without false progress. Do not display fabricated percentages or ETAs.

## 3. Dataset totals — entire selected import

Place a clearly titled, distinct table immediately after the run summary. Scope is the entire selected run/date range. Use one row per supported dataset in existing order: DNS, Network, HTTP and Network sessions.

Columns:
- Dataset
- Initial source count (source count at initial counting stage)
- Fetched this run
- Newly saved
- Already stored
- Verified stored
- Ignored
- Days verified (verified/requested; also preserve counted/requested information where relevant)

Right-align numerical values, use tabular numerals, existing locale and consistent grouping. Use one subtle dataset color identifier: amber DNS, lavender Network, blue HTTP, teal Sessions, using appropriate design-system tokens. This dataset identity color is separate from status color. Do not replace counts with only percentages or sparklines. Show all counts, including genuine zero. Use a dash only for a value not available or not yet established, with accessible explanatory text. Preserve per-dataset differences in counted or verified days; do not imply all datasets cover the same interval if this is not true.

## 4. Daily breakdown — date × dataset matrix

Use a separate titled table, one row per requested IST day and four dataset columns. Each cell displays the selected metric count plus textual processing status. Make the currently processing cell and its day recognizable without confusing them with the selected run.

Provide a metric selector for the available daily fields: initial source count, fetched this run, newly saved, already stored, verified stored, and ignored. Do not offer a metric the actual contract cannot provide; explain any documented limitation. Numeric display must change correctly when the selector changes; statuses remain visible. A queued dataset can already have an initial count; queued is not equivalent to unknown or zero. Use the exact recorded count if available. Do not conflate full-day coverage with a partial or custom import window.

For long ranges, preserve chronological order, sticky header/date column where appropriate, and existing paging/virtualization patterns. No need for a separate API request for every matrix cell. Show text with color for all actual statuses, including running, queued, successful/verified, partial, failed, skipped and pending retry as applicable; preserve the backend's distinctions.

## 5. Day/dataset detail drawer

Clicking or keyboard-activating a matrix cell opens a focused drawer for that ONE import, date and dataset. Include:
- Exact dataset, date, status and attempt number.
- Source/initial count, fetched, newly saved, already stored, verified stored if available, ignored.
- Requested time boundaries, in Asia/Kolkata/IST, preserving the exact interval.
- Current stage, scan-through timestamp, last activity, completion timestamp, retry/skip reason and recorded errors where available.
- Any existing authorized detail or retry actions without changing their semantics. Do not add new destructive or mutating controls.
- A clear close/back action, Escape support, focus containment and focus restoration. On small screens make this a full-width detail panel.

Keep all previously available information accessible; moving technical details into the drawer is preferable to hiding or deleting them. Do not show fabricated values from design references.

## 6. Mobile and accessibility

At mobile widths, display the import list first; selecting a run navigates to full-width details with an explicit back action (preserving list position and selection). Stack the run summary in 2 columns. Dataset totals become compact labeled groups with primary counts prominent and secondary counts visible. Preserve day-by-dataset comparison with an adaptable matrix, with a sticky date column and contained horizontal scrolling if necessary at narrow widths; alternatively use a compact per-day layout that clearly labels every dataset and metric. No page-level horizontal overflow. Use accessible table headings, button labels, status text as well as color, high contrast, visible focus, and reduced motion support. Use precision and readability rather than decorative effects. Desktop and mobile reference images are illustrative, so adapt spacing to actual Zephra tokens and screen sizes without changing the hierarchy.

## 7. Guardrails and validation

- Reuse current import history APIs, types, state machine, scheduling, retry, count verification logic, existing fetch behavior, and database. No migration, ingestion change, background worker change, analytics-engine change, full-history raw query, unrelated redesign, or performance benchmarking.
- The same import and dataset/day selection must show exactly the same counts and timestamps as the current UI/data. Validate dataset totals and day-wise values against the actual import records, including retries, skipped days, partial coverage, complete imports and running imports. Confirm meaning of existing fields before creating a new derived display metric.
- Validate running, successful, failed, partial, queued, retry, skipped, empty, loading and error states. Test selecting an older run while a new one is processing; refresh must update the active run in place without unexpectedly switching selection or closing the selected detail.
- Verify at desktop, tablet, and mobile widths (including 320px and 390px), keyboard navigation and focus, and existing Logs page functionality. Run existing relevant tests, lint and build. Capture actual implementation screenshots in the three reference states. Avoid broad unrelated changes.

## Approval gate — stop before implementing

First inspect the existing import history components, API data contracts, available fields, current visual tokens and refresh/selection behavior. Present a concise implementation plan covering:

1. Current components and fields that will be reused.
2. Mapping of each displayed metric and status to the actual existing records/API fields, including any unsupported fields or ambiguities.
3. Proposed layout/components, responsiveness and interactions.
4. Any required API changes, with justification, risks and mitigations (default: no API changes).
5. Test and screenshot acceptance plan.

**Do not start implementation or change the application until I explicitly approve your plan.** Once approved, implement the redesigned Import history UI only, validate, report deviations from the visual references and wait for review before deployment. Keep progress concise and reuse existing project context.
