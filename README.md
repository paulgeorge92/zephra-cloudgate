# Zephra CloudGate

CloudGate is a self-hosted control panel for a Cloudflare Zero Trust account and the services behind it. It combines Cloudflare resource management, a local application catalogue, traffic logs, analytics and host monitoring in one web application. Cloudflare remains the source of truth for its resources; CloudGate uses SQLite for local configuration, imported events and calculated analytics.

![CloudGate screen tour](docs/cloudgate-tour.gif)

*Actual CloudGate pages captured in a browser with anonymous demo data. The slideshow follows the main navigation and includes the Create Application, Create Access Policy and Create Gateway Policy forms. Analytics uses the existing populated application capture.*

## How CloudGate helps

CloudGate gives a homelab or small-team operator one place to publish an application, attach Access protection, review tunnel and device state, investigate Gateway traffic, and manage R2 objects. It keeps the local application name and icon alongside Cloudflare configuration, warns about dependencies before destructive operations, and records import and analytics progress so missing data is visible.

## Modules

### Setup and administrator

The first-run wizard creates the local administrator, verifies the Cloudflare account ID, email and Global API Key against Cloudflare, then configures instance branding and optional notifications. The local administrator signs in with a password; Cloudflare directory users do not become CloudGate administrators. Settings later manages the profile, credentials, Cloudflare connection, notifications, log schedule and software updates.

### Dashboard

The landing screen combines local server CPU, memory and network telemetry with service and Cloudflare status. It is intended for a quick operational check before opening a specific resource. Weather uses the configured location.

### Users

The directory brings Cloudflare account users into the local view. Before deletion, CloudGate checks memberships, Access policies and reusable lists, shows the dependencies, and prevents deletion of a Cloudflare administrator account. The confirmed deletion flow can clean references first or remove only the user.

### Tunnels and DNS

The Tunnels area shows tunnel details and public hostnames. Operators can edit or delete a published hostname with a preview of affected applications and Access resources. CloudGate manages DNS records it owns; broader public-domain administration remains in Cloudflare.

### Applications

Applications are CloudGate's local catalogue of services. Add and Edit support local-only entries, published tunnel hostnames and private/WARP origins. Forms specify the origin, hostname or route, Access application and policies, login methods, name and icon. Import reconciles Cloudflare Access applications and tunnel hostnames while preserving local presentation fields. Origin monitoring can alert on confirmed outages. Deletion previews Cloudflare dependencies and cleans up only resources CloudGate can verify it owns.

### Access policies

Policies define who may reach protected applications. The editor supports Include, Require and Exclude selectors, policy order and reusable policy references. It preserves Cloudflare fields it cannot edit and blocks deletion while applications still depend on a policy.

### Firewall and Gateway rules

Firewall screens manage DNS, HTTP and Network Gateway rules. The expression editor resolves supported Cloudflare Wirefilter expressions into visual conditions, with rule action and order controls. Reusable lists can be referenced by rules; unsupported expressions remain visible without unsafe conversion.

### Reusable lists

The Lists area manages shared Cloudflare values used by Access and Gateway rules. Preview checks show policies and other references before deleting a list or changing entries, so an edit does not silently break a dependent rule.

### Devices

Devices show fleet and live connection details where Cloudflare provides them, including platform, version, user, policy and network status. Device Profiles and Posture Checks have view/create/edit/delete workflows. Device detail actions include revocation and deletion with confirmation.

### R2 Storage

The R2 browser lists buckets, objects and folders. It supports directory and file drag-and-drop uploads, large multipart uploads when optional R2 S3 credentials are configured, previews, downloads and verified empty-bucket deletion. Folder markers let empty folders remain visible.

### Logs

Logs imports DNS, Network, HTTP and Zero Trust Network Sessions from Cloudflare Log Explorer. Operators can fetch a selected date range, cancel a running manual import, inspect per-day and per-dataset progress, retry incomplete work and filter imported records. Scheduled imports and recovery preserve completed windows. The Logs workspace also exposes background analytics controls such as Run Analytics, Pause and Rebuild Range.

### Analytics

Analytics reads published aggregates built from imported logs. It provides Overview, Cloud Services, Family and Devices, Internet Activity, Security and Policies, and Network Diagnostics views. Coverage and publication status distinguish measured values from missing data. Historical application attribution is verified separately from matches against current configuration.

### Notifications and settings

Email and optional Telegram delivery cover configured import results, Access grants, weekly summaries and confirmed application or tunnel outages. Settings contains server branding, administrator security, Cloudflare integration, notification settings and update controls.

## Quick start

### Development on Windows

Use Node.js 22 or newer on x64. Node 22 is the CI baseline; use the same Node version for dependency installation and runtime because `better-sqlite3` is native.

```powershell
git clone https://github.com/paulgeorge92/zephra-cloudgate.git
cd zephra-cloudgate
npm ci
Copy-Item .env.example .env
```

Edit `.env`. Replace `JWT_SECRET` and `ENCRYPTION_KEY` with private values before using real credentials. Keep the encryption key at exactly 32 bytes and retain it across upgrades.

```powershell
npm run dev
```

The development launcher initializes SQLite and applies committed migrations before starting the server. Open [http://localhost:3000](http://localhost:3000) and finish the setup wizard. Cloudflare credentials are entered in the wizard, not committed to the repository.

### Install a published release

On a Windows x64 host with Node.js 22 or newer, choose an empty destination directory and run the published installer:

```powershell
$installer = irm 'https://raw.githubusercontent.com/paulgeorge92/zephra-cloudgate/refs/heads/main/scripts/install.ps1'
& ([scriptblock]::Create($installer)) -Destination 'C:\Apps\CloudGate'
& 'C:\Apps\CloudGate\scripts\start.ps1'
```

The installer downloads the latest published release, verifies its checksum, installs dependencies, generates initial secrets and initializes SQLite. Open `http://127.0.0.1:3000` to configure the administrator and Cloudflare account. To install a specific release, add `-Tag vX.Y.Z`. For existing installations, backup, upgrades, PM2 and rollback, use the [release guide](memory-bank/release.md).

### Contribute

Read [AGENTS.md](AGENTS.md) and [the current implementation notes](memory-bank/development-memory.md#current-implementation-notes). Check the [feature backlog](memory-bank/feature-backlog.md) before starting work. The browser API boundary is `src/lib/api.ts`; feature APIs live under `server/backend/`, and persistent models and migrations under `prisma/`.

```powershell
npm run lint
npx tsc --noEmit
npm test
npm run build
```

Add tests for behavior changes and validate schema changes against a disposable SQLite database. Never commit `.env`, database files, uploads, build output or credentials.

## Project references

- [Release history](memory-bank/development-memory.md#release-history)
- [Architecture](memory-bank/architecture.md)
- [Data model](memory-bank/datamodel.md)
- [UI and backend design](memory-bank/design.md)
- [Feature backlog](memory-bank/feature-backlog.md)
- [Release and upgrade guide](memory-bank/release.md)
