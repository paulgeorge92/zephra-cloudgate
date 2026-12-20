# Analytics prototype fidelity review — 19 December 2026

The screenshots in this directory are the **production React page**, rendered in an isolated browser preview with anonymous API fixtures. They demonstrate layout and interactions; they are not evidence of production analytics values. The original dark prototype remains in `../prototype/`.

| View | Current visual structure | Remaining difference from prototype |
| --- | --- | --- |
| Overview | Six KPIs, transfer trend, exclusive composition, six summary panels | Network Briefing is deferred. Unverified historical traffic remains unclassified. |
| Internet Activity | Six KPIs, route transfer chart, application ranking, heatmap | Internet-only categories, DNS domains, HTTP hosts and filters cannot be populated by current published aggregates. All-route Gateway rankings may contain private destinations, so they are not mislabeled as Internet activity. |
| Family & Devices | Member/device modes, four KPIs, trend, ranking table and heatmap | Observed connector identities are explicitly labeled; current contract does not prove family membership or WARP eligibility. |
| Cloud Services | Six KPIs, route distribution, application cards with saved logos, comparison table, attribution coverage | Origin hostname and endpoint evidence now supplement public hostname evidence across DNS, Network, HTTP and completed sessions. Historical consumption still requires verified mapping intervals; a service-only trend is not published. Current local app configuration is not retroactively assumed valid. |
| Security & Policies | Protection and policy modes, six KPIs, block trend, outcome breakdown, tables and rankings | No historical policy inventory for reliable no-match counts. Source-specific rankings remain separate; policy outcome filters have only supported contextual combinations. |
| Network Diagnostics | Four KPIs, six diagnostic summaries and destination table | Median and P95 remain deferred; existing averages, min/max, rates and counts are shown where measured. |

The existing backend cannot fulfill every prototype panel without extending the published aggregate grain and read contracts. Those changes must preserve historical attribution, exclusive byte reconciliation, revision consistency, and supported filters. This UI follow-up did not add raw-log queries or fabricated values. ANA-03 remains open until those data dependencies and interactions are resolved and checked against populated analytics.

Browser checks used Chrome at 1440×900, 768×1024 and 390×844. All six views rendered without runtime errors or page-level horizontal overflow. Screenshots here include six desktop views and representative 390-pixel Overview and Internet Activity views.
