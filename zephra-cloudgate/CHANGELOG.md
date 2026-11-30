# Changelog

All notable, release-relevant changes are recorded here. Dates use `YYYY-MM-DD`; entries are based on committed repository history unless marked **Unreleased**.

## Unreleased

### Added

- Open Edit Application directly from an application card and refresh the list after saving.
- Edit or delete public hostnames from a remotely managed tunnel. Preview DNS changes and affected applications, and optionally delete CloudGate records that use only the selected hostname.
- Import DNS-backed public tunnel hostnames with or without Cloudflare Access. Group hostnames by origin and use the matching Access app name or the origin as the application name.
- Edit an existing application from its details page. Save changes to its origin, exposure, public hostnames, tunnel, or Access while keeping the CloudGate application ID.
- Create a private Cloudflare Access app from a Local application and optionally attach a reusable policy. The create wizard loads Access apps and policies directly from Cloudflare.
- Create local application records with an optional link to an existing Cloudflare Access application. Imports preserve local records and their metadata.
- The user deletion preview offers a separate **Delete User Only** action that preserves policy and list references.
- Users can preview affected Cloudflare policies and email lists before confirming deletion. CloudGate removes eligible references before deleting membership and protects Cloudflare administrators.
- Preview, upload, replace, or remove the server logo in setup and Settings. Uploaded logos accept PNG, JPEG, or WebP files up to 2 MiB.
- Edit the local administrator email and password in Settings after confirming the current password. Password changes sign out all sessions.
- Separate local administrator credentials from the Cloudflare directory. The same email can be used in both, and imports track renamed members by Cloudflare member ID.

### Fixed

- Preserve application names and logos edited in CloudGate during Cloudflare imports, including intentionally cleared logos.
- Use shared dropdown controls in Edit Application and show the same protocol, IP address, and port fields as Add Application for IP origins.
- Management APIs now require verified setup as well as local-admin authentication. The setup wizard remains available until verification completes.
- Use the same SQLite database for development initialization and the running server when `DATABASE_URL` is set in `.env`.
- Resume interrupted first-run setup with the existing local administrator and continue to Cloudflare configuration.
- Require Cloudflare to authenticate the email and Global API Key and return the matching account before first-run setup can complete.
- Show Cloudflare verification error details and connection failures on the setup screen.

### Documentation

- Added a developer memory bank, repository instructions, and an activity log to make architecture and maintenance context durable.
- Added a structured `memory-bank/` covering architecture, UI/backend design, data model, release operations, consolidated feature history, and development guardrails.

## 2026-06-28

### Added

- Cloudflare 24-hour log import scheduling, persistent import history, and notification support.
- SQLite models and migrations for Cloudflare DNS, network, HTTP logs, and import history.
- Release-bundle generation and an architecture/TDD reference document.

## 2026-06-26

### Changed

- Consolidated the frontend and NestJS API into a single-port custom Node server.

## 2026-06-07

### Added

- Initial Zephra CloudGate application and repository configuration.

### Changed

- Refined ignored development and generated files.
