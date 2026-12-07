# Zephra CloudGate build and release

> Release snapshot: 2026-11-28. The current packaging paths are documented faithfully; blocking fresh-database gaps are called out explicitly.

## 1. Release architecture

The production artifact is one Node.js process. `dist-server/server/index.js` starts the custom Express host, initializes Nest on `/api/v1`, serves uploads, and delegates UI routes/assets to the compiled Next application in `.next/`.

Production needs writable persistent storage for SQLite and uploads. Cloudflare and external weather/IP calls require outbound HTTPS. Non-Windows deployments need `pwsh` only if a feature invokes the PowerShell helper.

Persist `UPLOADS_DIR` alongside SQLite so uploaded branding survives redeployment. Existing raster logos can still be served from the legacy `./uploads` directory. Replace any legacy SVG upload with a PNG, JPEG, or WebP file from Settings.

## 2. Required environment

| Variable | Required production behavior |
| --- | --- |
| `NODE_ENV` | Set to `production` |
| `PORT` | Unified HTTP port; default `3000` |
| `HOST` | Listen address; default `0.0.0.0` |
| `DATABASE_URL` | SQLite URL, preferably `file:./data/data.db` or an absolute persistent path |
| `UPLOADS_DIR` | Writable upload directory, preferably `./data/uploads` |
| `JWT_SECRET` | Strong random secret; never use the fallback |
| `ENCRYPTION_KEY` | Exactly 32 bytes; must remain stable for encrypted configuration |
| `CRON_CLOUDFLARE_24HR_LOGS` | Optional five-field schedule in `Asia/Kolkata`. The default `36 16 * * *` runs daily at 16:36 IST. |

`.env.example` is a placeholder only. Never commit the deployed `.env`.

For R2 multipart uploads, set `R2_S3_ACCESS_KEY_ID` and `R2_S3_SECRET_ACCESS_KEY` on the CloudGate server using an R2 token with Object Read & Write permissions for the selected buckets. Renew or rotate both values together and restart CloudGate after editing them. The existing Cloudflare credentials still serve uploads up to 300 MB, bucket management, and downloads.

## 3. Local development

```powershell
npm ci
npm run prisma:generate
npm run dev
```

`npm run dev` first runs `scripts/init-sqlite.js`, then starts `server/index.ts` under Node watch with `ts-node/register/transpile-only`. The watcher observes `server/`; Next handles frontend development behavior within the custom server. Default URL is `http://localhost:3000`.

Set `DATABASE_URL` in the shell, the app directory's `.env`, or the parent directory's `.env`. The launcher checks those locations in that order and defaults to `file:./data/data.db`. Both the initializer and the app receive the same value.

If startup reports a `NODE_MODULE_VERSION` mismatch for `better-sqlite3`, use the terminal with the same Node.js version as the dev launcher and run `npm --prefix node_modules/better-sqlite3 run install`. This runs only the SQLite addon's install script. Run `npm run dev` again once it finishes. Keep separate dependency installations if you regularly use different Node.js major versions.

Important: the initializer is currently incomplete for log/history/notification tables. Use a disposable database and apply the full Prisma schema/migrations when exercising those features.

## 4. Validation pipeline

For TypeScript/UI work:

```powershell
npm run lint
```

For server, Prisma, routing, configuration, or release work:

```powershell
npm run build
```

The build script performs:

1. `prisma generate --schema prisma/schema.prisma`
2. `next build`
3. `tsc -p tsconfig.server.json`

Backend tests are not wired into `package.json`; only a scaffold spec exists. A release must therefore record untested behavior explicitly and use focused manual/API smoke tests in addition to lint/build.

For database changes, create a disposable SQLite database, apply committed migrations from empty, exercise upgrade behavior where applicable, and run `npm run db:init` only as a separate initializer-compatibility check.

## 5. Database release requirement

The current Prisma schema includes `Notification`, which has no committed migration. For databases without Prisma history, `db:init` provisions the core application and identity tables. This legacy path omits traffic log, job history, and notification tables.

Development, portable, and Docker startup run the SQLite initializer against their configured database. For a standalone upgrade, set `DATABASE_URL` to the deployed database before running `npm run db:init`. On Windows a file URL such as `file:C:/path/to/data/data.db` makes the target explicit.

For a Prisma-managed database, package the entire `prisma/migrations` directory. The initializer validates the existing migration history and applies pending SQL in order. SQLite rolls back the schema, data, and history changes together if an upgrade fails. Unfinished migrations and history mismatches stop startup and must be reconciled before retrying.

For the admin identity upgrade, stop the app and back up SQLite first. The migration preserves the admin ID and password hash and moves linked Cloudflare membership into the directory. Conflicting legacy identities abort the migration so they can be reconciled before retrying. Sign in after the upgrade because earlier JWTs lack the session version. The application identity and cleanup migrations add metadata columns and preserve existing applications and their URLs.

The application rollback migration adds a standalone SQLite table and preserves existing rows. Keep the deployment's encryption key available across restarts so CloudGate can read pending recovery steps.

The Access grant email migration adds a delivery queue without modifying existing application records. Keep the same encryption key for stored SMTP passwords. The configured SMTP server must be reachable from CloudGate. Test the entered sender and encryption mode from Settings, then save the values for future grant emails. TLS selects STARTTLS and SSL selects implicit TLS.

## 6. Portable release bundle

`npm run release` runs `scripts/create-release.js`. If `.next` and `dist-server` both exist it reuses them; otherwise it runs the build. It recreates:

```text
release/zephra-cloudgate-<version>-<platform>-<arch>/
  .next/
  dist-server/
  public/
  prisma/
  scripts/init-sqlite.js
  package.json
  package-lock.json
  prisma.config.ts
  .env.example
  run.sh / run.ps1
  start.sh / start.ps1
  README_RUN.md
```

Risk: reuse is based only on directory existence, so stale build output can be packaged. For a trusted release, remove/rebuild generated output through the normal build process before `npm run release`, or improve the script to always build and record provenance.

First-run scripts install production dependencies, create `data/uploads`, run the incomplete initializer, and start. Start-only scripts call `npm start`. The bundle is a directory, not a signed archive or installer.

## 7. Docker release

The multi-stage `Dockerfile` uses `node:22-bookworm-slim`:

1. Dependency stage runs `npm install`.
2. Builder copies the repository and runs Prisma generation plus `npm run build` (which generates Prisma again).
3. Runner copies package metadata, all `node_modules`, `.next`, `public`, `dist-server`, Prisma, config, and scripts.
4. Container creates `/app/data/uploads` and starts with `node scripts/init-sqlite.js && node dist-server/server/index.js`.

Compose builds locally, publishes `${PORT}:${PORT}`, loads `.env`, supplies defaults, and mounts `./data:/app/data`.

Current Docker concerns:

- It ships development dependencies and the complete builder `node_modules`, increasing size.
- `npm install` is less reproducible than `npm ci`.
- Prisma generation is duplicated.
- No healthcheck, non-root user, resource limits, or read-only filesystem strategy is defined.
- Default JWT/encryption secrets are unsafe if operators fail to override them.
- Fresh schema provisioning is incomplete.

## 8. Production deployment checklist

1. Review `git status` and ensure source, schema, migrations, lockfile, docs, and version are intentional; exclude generated output and databases.
2. Update root and memory-bank changelogs plus the development activity log.
3. Verify `prisma/schema.prisma` and committed migrations are aligned.
4. Back up the production SQLite database and uploaded branding.
5. Run migrations against a disposable copy, then the approved production migration step.
6. Run `npm ci`, lint, build, and any available tests/smoke tests.
7. Confirm no `.env`, keys, tokens, database, uploads, or logs are in the artifact.
8. Generate strong `JWT_SECRET` and stable 32-byte `ENCRYPTION_KEY`; preserve the prior encryption key during upgrades.
9. Build the container or clean portable bundle from the validated source revision.
10. Start one instance against writable persistent storage.
11. Smoke test `/`, login, `/api/v1/auth/me`, dashboard, one Cloudflare read, upload serving, and notification/log tables.
12. Observe startup/cron errors and retain the previous artifact plus database backup for rollback.

## 9. Rollback

Application rollback means restoring the prior `.next`, `dist-server`, package/lockfile, and compatible dependencies, then restarting the one process. Database rollback is not automatic. Before any migration, make an offline or SQLite-consistent backup. If a schema/data migration is not backward-compatible, rollback must restore that backup together with the prior application.

Never change `ENCRYPTION_KEY` as part of rollback or redeployment unless encrypted configuration is deliberately reset.

## 10. Versioning and release notes

`package.json` currently reports `1.0.0`; there is no automated version/tag/publish pipeline. Until one exists:

- choose the semantic version deliberately;
- document committed features and known gaps;
- tag the validated Git revision;
- record artifact platform/architecture and checksums;
- record database migration requirements and rollback compatibility.

