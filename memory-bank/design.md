# Zephra CloudGate design

> Design snapshot: 2026-11-28. This covers both the visible product design and the backend/API design actually implemented.

## 1. Product design principles

Zephra CloudGate is designed as a single administrative console for a technically capable operator. It favors direct resource management, dense status information, explicit destructive confirmations, and Cloudflare terminology. The visual language is a dark operations console rather than a consumer application.

The principal domain split is:

- Local administration: setup, login, branding, users, local application projections, settings, notifications.
- Cloudflare control plane: tunnels, DNS, Access, Gateway, devices, logs, and R2.
- Host observability: CPU, memory, network, storage, uptime, and weather/location context.

## 2. Visual design system

Global design is defined in `src/app/globals.css` and configured through `components.json`.

| Token/pattern | Design |
| --- | --- |
| Base theme | Near-black background, white foreground, fixed orange/blue radial glows |
| Brand accent | Cloudflare orange `#f38020`; blue secondary `#1e73e8` |
| Panels | Low-opacity white, backdrop blur, subtle border, large radius, hover lift |
| Inputs | Dark translucent background, white text, orange focus border/glow |
| Primary action | Orange fill, dark text, orange shadow |
| Secondary action | Transparent/dark surface with white border |
| Status | Emerald success/online, red destructive/error, blue protected, orange WARP/private |
| Typography | Geist Sans and Geist Mono loaded by the root layout |
| Icons | Lucide React |
| Breakpoints | Tailwind responsive grids, with navigation changes at 768 px and 1280 px |

Reusable primitives include `Button`, Base UI-backed `Select` and `Modal`, `Pagination`, and `LoadingScreen`. Management screens use the shared navigation drawer on phones, an icon rail on tablets, and a labeled sidebar on desktop. Table regions scroll horizontally when needed. Dialog bodies scroll vertically within the viewport and leave the footer actions in view.

## 3. Application shell and navigation

`AppLayout` authenticates before rendering protected content and provides a scrollable main region. `Sidebar` uses the same links in each layout, including Dashboard, Users, Tunnels, Applications, Devices, Firewall, Policies, Reusable Lists, R2 Storage, Logs, and Settings, plus logout.

Firewall rule, Tunnel, Reusable List, Access Policy, and R2 bucket details, plus device cards, use the shared **Manage in Cloudflare** button. Pages supply the configured account ID and the resource ID or bucket name. The shared route switch builds the account-scoped link, which opens in a new tab. [Dashboard path reference](../docs/MEMORY_BANK.md#ui-context-and-route-inventory).

Server branding is stored as a JSON `ServerProfile` and used by setup, login, and the shell. Setup and Settings let the admin preview a file or URL, then save it with the profile. Removing the logo and saving restores the default icon. The login and sidebar also show that icon if the configured image cannot load.

## 4. Route and screen design

| Route | Primary experience | Data source |
| --- | --- | --- |
| `/` | Decide setup wizard versus login | Public setup status |
| `/login` | Compatibility login route | JWT/local storage |
| `/dashboard` | Greeting, resource counts, telemetry charts, storage, weather, notifications | SQLite, host OS, Cloudflare, external weather/IP APIs |
| `/users` | Paginated member/guest create, edit, delete | SQLite plus best-effort Cloudflare member sync |
| `/tunnels` | List/create/delete tunnels, install guidance/token | Cloudflare |
| `/tunnels/[id]` | Status, routes, ingress, token, rename | Cloudflare |
| `/applications` | Local and published cards with direct editing, app creation, live Access app and policy selection | SQLite and Cloudflare |
| `/applications/[id]` | App detail and prefilled editor with the same hostname and origin controls as Add Application, plus confirmation for changes to existing publication or protection | SQLite and Cloudflare |
| `/devices` | Device cards and recent-online calculation | Cloudflare |
| `/firewall` | Gateway rule list grouped by network/DNS/HTTP | Cloudflare |
| `/firewall/create` | Metadata-driven traffic/identity expression builder and rule settings | Local JSON plus Cloudflare metadata/lists |
| `/firewall/[id]` | Parsed, human-readable Gateway rule detail | Cloudflare plus local expression parser |
| `/policies` | Paginated Access policy table and delete | Cloudflare |
| `/policies/create` | Decision, include/require/exclude conditions, approvals and session settings | Cloudflare metadata |
| `/policies/[id]` | Policy detail, context resolution, attached applications | Cloudflare |
| `/lists` | Search/filter reusable lists and delete | Cloudflare |
| `/lists/create` | Typed list metadata and entries | Cloudflare |
| `/lists/[id]` | Edit metadata/items and delete | Cloudflare |
| `/buckets` | R2 bucket cards, create with name validation, empty-bucket deletion confirmation | Cloudflare |
| `/buckets/[bucket]` | Exact-key object browser, empty-folder actions, cancellable drag-and-drop uploads with byte progress, image and text previews, browser-native downloads, and confirmed public links | Cloudflare |
| `/logs` | Traffic overview, shared IST date range and action and user filters, hostname or domain grouping with event drill-down, session-scoped columns, filtered CSV export, event details, Fetch now, and a paginated import timeline. | Configured-account Gateway events, coverage, and history in SQLite, plus live Cloudflare policy and device names |
| `/settings` | Server profile/logo, admin account, Cloudflare, Gateway log schedule, SMTP, optional Telegram, and opt-in service alerts for published origins and tunnels | SQLite and Cloudflare import |

## 5. Core user flows

### Initial setup

The eight-step wizard collects the first administrator, Cloudflare account ID and global API credentials, Zero Trust team name, server profile, optional SMTP, verification results, and completion. The admin is created first and its JWT is stored so later guarded setup calls work. SMTP verification is currently a stub; Cloudflare credentials are actually checked.

### Authentication

Login posts email/password, stores `access_token`, and moves to the dashboard. Protected pages validate the token through `/auth/me`. Any API 401 clears the token and returns to `/`.

### Application publication

The modal gathers application identity, origin, and exposure. Public and Protected apps select one or more public hostnames and a tunnel. Protected apps require one reusable Cloudflare Access policy and show its name, decision, and all selected hostnames in the final review. The backend verifies Access protection before publishing ingress and DNS, then saves the SQLite record. Exposure type is the main status badge.

Private (WARP) deployment reviews the origin, selected tunnel, and optional reusable Access policy. The service checks effective private routing before applying changes, verifies any configured Access policy and destination, and provisions an IP or private hostname route as needed. Provisioning applies to the default virtual network for IP origins. The review explains the Cloudflare One Client traffic and hostname DNS requirements.

The Access section of Add and Edit can use all configured login methods or a selected provider list. Instant Auth appears when one provider is selected. Linking an existing Access app displays its current login methods and requires an explicit edit to apply new settings.

Add and Edit stage ordered reusable or app-only policies until the app is saved. Switching the type replaces existing attachments after confirmation. The reusable policy editor shows linked applications and shares the rule editor with app-only policies. Provider selectors outside the editor remain visible and are retained.

### Gateway firewall design

`firewall-config.json` provides the field/action/operator vocabulary. `wirefilter.util.ts` converts between UI condition blocks and Cloudflare wirefilter strings, handles sets, negation, `any(...)`, safe splitting, labels, and list-type inference. The create screen builds separate traffic and identity blocks, chooses rule layer/action, and supports settings such as block pages and notifications. Detail parses expressions back into cards with resolved category/list/application labels.

### Access policy design

The policy builder models Cloudflare's `include`, `require`, and `exclude` arrays. Condition types include everyone, email/domain, IP/list, group, country, login method, service token, and device posture. It also exposes allow/deny/bypass-style decisions, session duration, purpose justification, isolation, and approval groups.

## 6. Backend/API design

The target backend pattern is:

```text
HTTP request
  -> guarded feature controller
  -> feature service (validation/orchestration/mapping)
  -> PrismaService and/or CloudflareService
  -> RequestResponse<T>
```

Feature modules group controllers and services by domain. `PrismaModule` is global. `CloudflareModule` exports the shared adapter. Browser contract types live in `server/backend/shared/types.ts`; Cloudflare wire types live separately in `cloudflare.types.ts`.

The intended success envelope is:

```ts
interface RequestResponse<T> {
  success: boolean;
  result?: T | null;
  message?: string;
  result_info?: PaginationInfo;
}
```

The global error shape uses `response: null` instead of `result: null`. Existing endpoints sometimes nest a Cloudflare envelope inside `result`. New work should return one envelope layer and keep `src/lib/api.ts` typings synchronized.

## 7. State, loading, errors, and confirmation

- Screens use component-local state and explicit loading spinners.
- Empty states normally explain how to create or connect the first resource.
- Destructive user, application, policy, list, bucket, and item actions generally require modals.
- Some mutations refresh the complete resource list after success; some update local state optimistically.
- Errors range from polished modals to inline messages to console-only logging. The desired standard is an actionable inline/modal error using the API `message`, with controls re-enabled afterward.
- Search boxes on some screens are visual placeholders and are not always wired to filtering.

## 8. Backend behavioral design details

- `DashboardService` caches slow Cloudflare counts, interface data, disk data, and weather. Dashboard summary never waits for Cloudflare refresh.
- User Cloudflare synchronization is best effort: local writes remain even when remote mutation fails.
- Applications use compensating cleanup during creation, but updates/deletes are not yet symmetric with Cloudflare.
- Cloudflare import reconciles non-admin local users and applications, deleting local projections absent remotely.
- Cron stores an execution record before import and creates success/failure notifications.
- Configuration access supports legacy `config.json` migration and application-level duplicate cleanup.

The Users deletion dialog shows policy and list impacts before it explains the deletion options. Both actions require a successful preview. **Delete User and Clean Up** removes the displayed references before deleting the user, and **Delete User Only** preserves them. Cloudflare administrators remain protected. A policy requiring a manual edit disables the cleanup option.

## 9. Design constraints for new work

- Preserve the single-port, same-origin deployment and `/api/v1` namespace.
- Use the central API client; do not add page-local Axios instances.
- Use `JwtAuthGuard` for management endpoints and clearly justify any new public endpoint.
- Keep Cloudflare HTTP composition in `CloudflareService` or a deliberately introduced integration adapter.
- Use existing visual tokens/primitives and design loading, empty, error, success, and destructive states together.
- Treat remote mutation sequences as sagas: define idempotency, compensation, and partial-failure behavior.
- Do not present sample/static data as live operational data.

