# Zephra CloudGate

Zephra CloudGate is a self-hosted administration console for Cloudflare Zero Trust and homelab services. It provides a dark-themed workspace for managing Cloudflare tunnels, applications, Access policies, Gateway rules and lists, devices, domains, R2 storage, imported logs, analytics, users, notifications and server settings.

Cloudflare remains the control-plane authority for tunnels, DNS, Access, Gateway, devices and R2. CloudGate stores local configuration, application metadata, administrator credentials, imported logs, analytics aggregates and notification history in SQLite.

## What the application provides

- Guided first-run setup for the local administrator, Cloudflare account and server profile.
- Application inventory with public tunnel hostnames, private/WARP origins, Access protection and origin monitoring.
- Tunnel, DNS, Access policy, Gateway firewall, reusable-list and device management through Cloudflare APIs.
- Device detail and device-profile management, including posture and live device information where supported by Cloudflare.
- R2 bucket browsing, folder creation, uploads, previews, downloads and safe deletion flows.
- Log Explorer ingestion for DNS, network, HTTP and Zero Trust network-session datasets, with import history, retry/recovery and retention controls.
- Background analytics, rankings, security insights and responsive dashboards backed by precomputed SQLite aggregates.
- Optional SMTP and Telegram notifications for access grants, import outcomes, weekly digests and service alerts.
- Version visibility and controlled release/update workflows suitable for Windows and PM2 deployments.

## Screenshots and product tour

The README follows the normal operator journey: sign in and inspect the dashboard, manage applications and Cloudflare resources, review storage and logs, then use Analytics for deeper historical insights.

### 1. Dashboard

![CloudGate dashboard overview](docs/Analytics%20UI/CloudGate_Analytics_Overview_Concept.png)

The dashboard is the first operational view for service health, system telemetry and recent activity.

### 2. Applications

![Application detail](docs/Analytics%20UI/prototype/screenshots/application-detail-dark.png)

Applications are where operators define public and private services, origins, hostnames, Access protection and availability monitoring. The create and edit flows are implemented in [src/components/applications](src/components/applications/).

### 3. Tunnels and public hostnames

Tunnel management connects Cloudflare tunnel ingress and public hostnames to local services. The related screens live in [src/app/tunnels](src/app/tunnels/).

### 4. Access policies

![Policy detail](docs/Analytics%20UI/prototype/screenshots/policy-detail-dark-1440.png)

Access policies define who can reach protected applications. The policy creation flow is implemented in [src/app/policies/create](src/app/policies/create/).

### 5. Firewall and Gateway policies

![Firewall and policy activity](docs/Analytics%20UI/prototype/screenshots/policy-activity-dark-1440.png)

Firewall screens manage Gateway rules, expressions, ordering and actions. The creation flow is implemented in [src/app/firewall/create](src/app/firewall/create/).

### 6. Reusable lists

Reusable lists provide shared email, IP, hostname, device and selector values for Cloudflare policies. Their screens live in [src/app/lists](src/app/lists/).

### 7. Devices

![Devices](docs/Analytics%20UI/prototype/screenshots/devices-dark-1440.png)

Device management provides fleet status, profiles, posture checks, device details and policy context.

### 8. R2 Storage

R2 storage provides bucket browsing, folder creation, uploads, previews, downloads and safe deletion. The repository does not currently contain an approved R2 screenshot or animated walkthrough, so the README does not present fabricated imagery.

### 9. Logs

The Logs workspace imports DNS, network, HTTP and Zero Trust network-session data, supports date-range imports and recovery, and provides import history and filtering. See [Log Explorer upgrade and recovery](docs/Log-Explorer-Upgrade.md).

### 10. Analytics

![Analytics overview on desktop](docs/Analytics%20UI/U3-Screenshots/analytics-populated-overview-1440x900.png)

![Analytics overview on mobile](docs/Analytics%20UI/U3-Screenshots/analytics-populated-overview-390x844.png)

![Services analytics](docs/Analytics%20UI/U3-Screenshots/analytics-populated-services-1440x900.png)

![Family analytics](docs/Analytics%20UI/U3-Screenshots/analytics-populated-family-1440x900.png)

![Security analytics](docs/Analytics%20UI/U3-Screenshots/analytics-populated-security-1440x900.png)

![Network diagnostics](docs/Analytics%20UI/U3-Screenshots/analytics-populated-network-diagnostics-1440x900.png)

Analytics is intentionally last: it summarizes imported history and background-generated aggregates after the operational resources and logs are configured. Additional responsive captures are available in [docs/Analytics UI/U3-Screenshots](docs/Analytics%20UI/U3-Screenshots/).
## Architecture at a glance

```text
Browser (Next.js App Router)
        |
        v
src/lib/api.ts  -- Axios client, JWT handling and typed API calls
        |
        v
/api/v1/* on server/index.ts
        |
        +--> NestJS feature controllers and services
        +--> Prisma + SQLite (local state, logs and analytics)
        +--> Cloudflare v4 APIs (control plane)
        +--> /uploads (server-managed assets)
```

The normal production entry point is `server/index.ts`, which hosts Next.js and NestJS on one port. Backend features follow a controller -> service -> Prisma/external integration structure under `server/backend/<feature>`. Prisma schema and migrations live under `prisma/`. Generated `.next/` and `dist-server/` output must not be edited manually.

## Requirements

- Node.js 22 or newer, 64-bit on Windows.
- npm.
- SQLite support through `better-sqlite3`.
- A Cloudflare account with the permissions required by the resources you intend to manage.
- Optional: PM2 for production process management; SMTP and Telegram credentials for notifications.

## Quick start (development)

```powershell
git clone https://github.com/paulgeorge92/zephra-cloudgate.git
cd zephra-cloudgate
npm install
Copy-Item .env.example .env
npm run db:init
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The setup wizard creates the first local administrator and verifies the configured Cloudflare account before enabling the management workspace.

For a Unix-like shell, use:

```bash
cp .env.example .env
```

## Configuration

Edit `.env` before starting the application. Never commit this file.

| Variable | Required | Purpose |
| --- | --- | --- |
| `PORT` | No | HTTP port; defaults to `3000`. |
| `HOST` | No | Bind address; defaults to `0.0.0.0`. |
| `DATABASE_URL` | No | Prisma SQLite URL; default is `file:./data/data.db`. |
| `UPLOADS_DIR` | No | Directory for managed logos and uploads. |
| `JWT_SECRET` | Yes in production | Secret used to sign local administrator sessions. |
| `ENCRYPTION_KEY` | Yes in production | 32-byte key used to encrypt Cloudflare, SMTP and Telegram secrets. Preserve it when upgrading. |
| `GATEWAY_DNS_RANKING_CACHE` | No | Enables cached DNS ranking snapshots; defaults to `true`. |
| `R2_S3_ACCESS_KEY_ID` / `R2_S3_SECRET_ACCESS_KEY` | No | Optional credentials for large multipart R2 uploads. |

Use strong, unique values for `JWT_SECRET` and `ENCRYPTION_KEY`. Changing either secret can invalidate sessions or make previously encrypted settings unreadable, so plan secret rotation and backups first.

## Build and run a production bundle

```powershell
npm ci
npm run build
npm run db:init
npm start
```

`npm run build` generates Prisma client code, builds Next.js and compiles the custom server to `dist-server/`. Run the application from the installation directory so relative SQLite and upload paths resolve consistently.

For PM2:

```powershell
pm2 start dist-server/server/index.js --name cloudgate
pm2 save
pm2 startup
```

Keep CloudGate's working directory and `.env` stable across releases. Back up the SQLite database and uploads directory before migrations or upgrades. See the release runbook for the full Windows/PM2 procedure.

## Development workflow

```powershell
npm run dev
npm run lint
npx tsc --noEmit
npm test
npm run build
npm run db:init
npm run prisma:generate
```

When changing persistent data, update `prisma/schema.prisma`, add a committed non-destructive migration and validate it against a fresh disposable SQLite database. Browser calls belong in `src/lib/api.ts`; shared request/response contracts belong in `server/backend/shared/types.ts`.

## Contributing

1. Read [AGENTS.md](AGENTS.md) and [docs/MEMORY_BANK.md](docs/MEMORY_BANK.md) before a non-trivial change.
2. Check [memory-bank/feature-backlog.md](memory-bank/feature-backlog.md) and use the existing task ID where applicable.
3. Follow the Zephra design system, dark Graphite Ember theme and responsive patterns.
4. Keep Cloudflare mutations behind authenticated NestJS APIs and preserve the `RequestResponse<T>` envelope.
5. Add or update tests, then run lint, TypeScript checks and the production build as appropriate.
6. Update [CHANGELOG.md](CHANGELOG.md) and [docs/DEVELOPMENT_ACTIVITY_LOG.md](docs/DEVELOPMENT_ACTIVITY_LOG.md) for meaningful changes.
7. Keep secrets, database files, uploads and generated build output out of commits.

## Security and data handling

Cloudflare API credentials, SMTP passwords and Telegram tokens are encrypted before storage. Local authentication uses a revocable JWT session for the singleton administrator. Do not paste credentials, JWTs, encryption keys, database files or raw production logs into issues or pull requests.

## Documentation and operational runbooks

- [docs/MEMORY_BANK.md](docs/MEMORY_BANK.md) — architecture and behavior reference.
- [docs/Log-Explorer-Upgrade.md](docs/Log-Explorer-Upgrade.md) — Log Explorer ingestion and recovery.
- [docs/Background-Analytics-Engine.md](docs/Background-Analytics-Engine.md) — analytics engine design and operations.
- [docs/Background-Analytics-Benchmark.md](docs/Background-Analytics-Benchmark.md) — analytics benchmark methodology.
- [CHANGELOG.md](CHANGELOG.md) — release and feature history.
- [memory-bank/release.md](memory-bank/release.md) — build, packaging, deployment and upgrade guidance.

## License

This repository is currently maintained as a private application project. Confirm the intended license with the repository owner before redistributing it.
