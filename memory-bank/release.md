# Zephra CloudGate build and release

## Runtime

CloudGate runs as one Node.js process. The compiled custom server in `dist-server/server/index.js` hosts NestJS under `/api/v1`, serves uploads, and passes UI traffic to the compiled Next.js application. SQLite and uploads need persistent writable storage. Cloudflare and enabled external integrations need outbound HTTPS.

| Setting | Portable installation default and use |
| --- | --- |
| `NODE_ENV` | `production` |
| `HOST`, `PORT` | `127.0.0.1`, `3000`. Adjust the listen address for the intended deployment. |
| `DATABASE_URL` | `file:./data/data.db`. Use a persistent absolute SQLite URL if the database lives outside the install directory. |
| `UPLOADS_DIR` | `./data/uploads`. Back up this directory with SQLite. |
| `JWT_SECRET`, `ENCRYPTION_KEY` | The installer generates random values. Preserve both during upgrades and keep the encryption key at exactly 32 bytes. |
| `CRON_CLOUDFLARE_24HR_LOGS` | Optional five-field default schedule in `Asia/Kolkata`. Settings can override it. |

Use `.env.example` for placeholders. Keep the deployed `.env` with the instance's protected configuration. For R2 multipart uploads, set `R2_S3_ACCESS_KEY_ID` and `R2_S3_SECRET_ACCESS_KEY` using an R2 token with Object Read & Write for the selected buckets. Restart CloudGate after rotating them. The main Cloudflare integration handles uploads up to 300 MB, bucket management, and downloads.

### Production server errors

CloudGate emits one-line JSON diagnostics to stderr. View them under the Windows account that runs PM2. Replace `cloudgate` with the process name from your ecosystem file.

```powershell
pm2 describe cloudgate
pm2 logs cloudgate --err --lines 100 --nostream
```

`pm2 describe` shows the error log file path. PM2 writes to its configured `error_file` or the service account’s default log directory. Use the PM2 log retention settings for that installation. For a live reproduction, run the log command without `--nostream`.

Open the failing request in the browser’s Network tab, copy its `X-Request-ID` response header, and find that value in the error log. Entries have `action` and may include `handler`, `route`, `httpStatus`, provider metadata, and `error.message`, `error.stack`, and `error.cause`. Scheduled tasks, delivery attempts, and the update worker include `jobId`. Routine request rejections use `warn`; operational failures use `error`. Credentials and request bodies are excluded, and malformed body or database validation errors omit excerpts of submitted values while retaining the diagnostic reason and available stack frames.

If IIS rejects a request before forwarding it, use the IIS log for the corresponding timestamp and request. For CloudGate’s PM2 updater, inspect the separate `cloudgate-update-<job-id>` worker log using the same command. [PM2 log management](https://pm2.keymetrics.io/docs/usage/log-management/)

## Development and local validation

Use Node.js 22 on x64 to match CI, which pins `22.23.5`. Use the same Node major version for dependency installation and launch so native modules such as `better-sqlite3` match the runtime. When updating a dependency with an install script, review the script and update its version in `package.json` under `allowScripts` for npm 12.

```powershell
npm ci
npm run prisma:generate
npm run dev
```

The dev launcher initializes SQLite first, then watches the server source alongside Next development mode. It resolves `DATABASE_URL` from the shell, the app directory's `.env`, the parent directory's `.env`, then `file:./data/data.db`. If the SQLite addon was built under a different Node version, run `npm --prefix node_modules/better-sqlite3 run install` under the same Node runtime used to start CloudGate.

```powershell
npm run lint
npm test
npm run build
npm run release -- out/release-local
```

The release command needs Git and Python 3. It runs Prisma generation, Next's production build, and a fresh TypeScript server compile. It writes a Windows ZIP or Linux tar.gz based on the build machine, plus a `.sha256` sidecar. It copies the necessary Next and server output, tracked Prisma and public assets, pinned dependency metadata, and runtime scripts. The included `release.json` records the tag, commit, dirty state, platform, architecture, and Node version. Use a new output directory for each attempt. For the local smoke test, run `npm run release:smoke -- <path-to-archive>` with the archive from the current operating system. The smoke test exercises checksum rejection, provisioning, existing-directory protection, SQLite initialization, the public setup API, and the built home page.

## Branch CI and tagged publishing

Use the [release checklist](release-checklist.md) to publish a version from `main`.

- Branch pushes run [CI](../.github/workflows/ci.yml). The shared workflow excludes tracked runtime and credential files and uses Gitleaks to scan the checked-out source and pushed commit range. The native Windows and Linux x64 jobs install from the lockfile, run the maintained tests, build native archives, and smoke-test fresh installs. The workflow verifies both digests before uploading the combined artifact.
- Version tags use the [publish workflow](../.github/workflows/release.yml). Update the root package and lockfile to the same stable version before creating the approved `vX.Y.Z` tag on the validated commit. The build checks that the checkout is clean and the tag resolves to that commit.
- Successful tagged runs publish the Windows ZIP, Linux tar.gz, `install.ps1`, `install.sh`, and `SHA256SUMS` to the GitHub Release. Only the publishing job has repository write permissions.
- The scan covers the working tree and each applicable branch push range. Review the older Git history under OPS-10 before a repository visibility change.

## Install a portable release

Install Node.js 22 or newer on a Windows or Linux x64 host. Release CI tests Node 22; newer runtimes should be checked with the native dependencies on the target host.

On Windows, open PowerShell in the parent directory where you want to create the `CloudGate` folder. The script downloads the latest published Windows release and its checksum over public HTTPS.

```powershell
irm 'https://raw.githubusercontent.com/paulgeorge92/zephra-cloudgate/refs/heads/main/scripts/install.ps1' | iex
.\CloudGate\scripts\start.ps1
```

For a named destination or a pinned release, pass arguments to the downloaded script.

```powershell
$installer = irm 'https://raw.githubusercontent.com/paulgeorge92/zephra-cloudgate/refs/heads/main/scripts/install.ps1'
& ([scriptblock]::Create($installer)) -Destination 'C:\Apps\CloudGate' -Tag v1.0.0
& 'C:\Apps\CloudGate\scripts\start.ps1'
```

On Linux, use GitHub CLI to download and run the Bash installer.

```bash
gh release download v1.0.0 --repo paulgeorge92/zephra-cloudgate --pattern install.sh
bash install.sh ./CloudGate v1.0.0
bash ./CloudGate/scripts/start.sh
```

The optional repository parameter is `-Repository owner/repo` on Windows and the third positional argument on Linux. Omit the tag to use the latest published release. The installers verify SHA-256 and verify the version and platform inside the archive before installing production dependencies. They generate secrets and initialize SQLite in a temporary directory, then move the ready installation into the requested destination. Select a new destination for a fresh installation. After starting CloudGate, open `http://127.0.0.1:3000` to complete setup.

## Data, upgrades, and rollback

Development, portable, and Docker startup use `scripts/init-sqlite.js`. It provisions a fresh schema, repairs known legacy schemas, and records the historical baseline for databases without Prisma migration history. It validates the recorded history and runs pending migrations together with their history updates in a SQLite transaction. Failed or unfinished migrations stop startup for diagnosis.

Stop the deployed process and take a SQLite-consistent backup before upgrading. Preserve its deployed `.env`, database, and upload storage. For standalone maintenance, set `DATABASE_URL` to the intended database and use `npm run db:init`. Validate schema and migration changes against a disposable database. Keep the previous archive and the matching data backup so rollback can restore both when a migration changes compatibility.

For the DNS ranking migration, see the [upgrade and recovery notes](../docs/SQLite-DNS-Rankings.md#upgrade-and-recovery). The same-release fallback preserves new writes if you need to disable the ranking cache after upgrading.

After starting a manual replacement, verify the home page, login, `/api/v1/auth/me`, one Cloudflare read, uploads, and expected notification and log behavior. Check the startup and scheduled job logs.

### Manual Windows upgrade from a downloaded ZIP

Use [manual-upgrade.ps1](../scripts/manual-upgrade.ps1) when the installed version cannot run the in-app updater. Download the Windows amd64 ZIP and `SHA256SUMS` from the same GitHub release. The already tagged v1.2.6 ZIP predates this script; copy the script separately to the production server for that upgrade. Future release ZIPs include it. Run it on the production server as the PM2 service account. It accepts Node.js 22 or newer without an upper version limit; release CI tests Node 22, so the script tests staged dependencies and the native SQLite addon before stopping the application. Its PowerShell help contains the full parameters, safety checks, and usage examples:

```powershell
Get-Help .\scripts\manual-upgrade.ps1 -Detailed
.\scripts\manual-upgrade.ps1 -Archive 'C:\Downloads\zephra-cloudgate-v1.2.6-windows-amd64.zip' -InstallPath 'C:\Apps\CloudGate' -EcosystemFile 'C:\Apps\ecosystem.config.js' -RecoverStuckUpdate
```

Replace the example version and paths. Omit `-RecoverStuckUpdate` unless the prior update is stuck in preparation with a stopped helper. If a CloudGate entry still exists in PM2, even with status `stopped`, omit `-EcosystemFile`; the script reuses that entry and skips an unnecessary second stop. If PM2 lost the entry, provide `-EcosystemFile` and the exact CloudGate app name through `-ProcessName` when it differs from `cloudgate`. The script never invokes first-install provisioning. It verifies the release checksum and manifest, prepares production dependencies, asks for confirmation, stops only the selected CloudGate PM2 entry when running, copies local data and configuration, migrates the copy, switches folders, and checks PM2 plus the direct HTTP endpoint. It retains the previous installation and its database beside the new one. If the configured SQLite database is outside the installation, stop and arrange a separate coordinated upgrade; the script does not modify external database files. Preserve both folders until the new version, data, logs, uploads, and background jobs have been checked.

### Update from Settings with PM2

Install a release that includes OPS-08 through the regular deployment process first. Open **Settings → Updates** and check the running version and latest public stable release under **Software version**. Select **Install update** and confirm **Install and restart**. Development, Docker, and unmanaged installations can check versions from the same screen and update through their existing deployment process.

In-app updates require a native Windows or Linux x64 release, Node.js with npm, `tar`, and a single PM2 fork identified by its CloudGate installation directory and Node entry point. The PM2 service account needs write access to the installation, its parent directory, and the database directory. It also needs outbound HTTPS to public GitHub release assets, the npm registry, and Prisma's binary download host. Allow disk space for the staged release, retained runtime files, and SQLite copy. Release downloads use anonymous HTTPS without GitHub CLI or a GitHub token.

Add this entry to the `apps` array in your existing `ecosystem.config.js` and set `cwd` to the CloudGate installation. `shutdown_with_message` lets PM2 request a graceful shutdown on Windows.

```js
{
  name: 'cloudgate',
  cwd: 'C:/Apps/CloudGate',
  script: './scripts/release-runtime.js',
  args: ['start'],
  exec_mode: 'fork',
  instances: 1,
  watch: false,
  shutdown_with_message: true,
  kill_timeout: 10000,
}
```

The worker checks the archive against `SHA256SUMS`, validates its layout and manifest, and installs dependencies while CloudGate is online. It then stops only the identified PM2 process, backs up SQLite, applies migrations to the copy, and checks the copy before switching. The installer keeps `.env`, uploads, and unrelated files in place. On restart it verifies the running version and its access to the local setup and admin records. A failed migration or startup check triggers recovery of the previous release and database.

The updater retains files and a recovery journal in `.cloudgate-update-*` beside the installation. Database originals are retained in `.cloudgate-db-<job-id>` beside the SQLite file. The separate PM2 worker log is available via `pm2 logs 'cloudgate-update-<job-id>' --lines 100`. If the worker stopped unexpectedly and recovery is incomplete, consult that log and run the recorded worker under the same service account, using the matching job directory and job ID.

```powershell
node 'C:\Apps\.cloudgate-update-<installation-id>\<job-id>\server\backend\updates\worker.cjs' 'C:\Apps\CloudGate' '<job-id>' recover
```

Use the prior release and its database backup together for manual recovery. Keep the retained files until you have checked the deployed version and verified your backup. A recovery run requires the update worker to have stopped.

For an update launched by v1.2.1 whose isolated worker exits before preparation starts, the job may remain stuck at `preparing` because its copied worker is missing the relative logging module. Confirm that the PM2 update helper is stopped and inspect its log first. If the saved state still has `stopRequested: false`, run recovery using the original installed `dist-server/server/backend/updates/update-worker.js` with the installation root, job ID, and `recover` argument. This marks the job failed while leaving the running installation intact. Do not remove the update state or retained backup by hand.

## Background analytics upgrade

The analytics engine adds two SQLite migrations. The first creates durable work state and aggregate tables; the second creates observations. Both are additive and retain existing Gateway logs. The release updater applies them to its SQLite backup copy before switching versions. For a manual deployment, stop the app, take a SQLite-consistent backup, deploy the new release, run `npm run db:init` with the production `DATABASE_URL`, then restart the single PM2 process. Do not edit either migration after it has been applied.

The first startup scans retained raw dates and queues background builds. This can take time and needs free disk space for derived tables and the backup. Logs Overview shows published, queued and failed dates. Use **Pause analytics** to stop new builds while keeping raw log ingestion and the existing log views available. Resume or rebuild a bounded date range there after resolving an error. See [engine behavior and limits](../docs/Background-Analytics-Engine.md).

## Docker

The separate Dockerfile uses Node 22 on Debian. Compose builds the image locally, loads `.env`, maps the configured port, and persists `./data` at `/app/data`. The container initializes SQLite before starting the custom server. Production Compose update and amd64 verification are tracked under OPS-09.

### Gate U1.5 analytics upgrade

The additional migration `20261217010000_analytics_mapping_readiness` creates derived historical application mapping metadata and marks old definition-1 partitions dirty. The previous raw logs and publications remain stored. New analytics reads wait for definition-2 publication. Back up the production SQLite database using the existing updater or SQLite backup API and verify free disk space before an approved upgrade. First startup uses the existing worker to rebuild retained date partitions in the background. Historical service attribution remains unknown until verified evidence exists. The mapping review endpoint provides a read-only candidate review and a separate explicit preview/confirmation operation; use confirmation only for an owner-verified historical interval. Do not execute this process automatically.

Rollback must include a compatible migration set. Older installers reject unknown migration history, so use a rollback package with the current migration files and compatible prior application code, or the documented pre-upgrade backup recovery when the owner accepts the recovery point. Preserve post-upgrade raw records and arrange replay/reconciliation before restoring an older backup. No table drop is required for an application rollback. Refer to [U1.5 completion report](../docs/Analytics%20UI/U1.5-Completion-Report.md) for the validation and storage measurements.
