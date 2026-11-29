# Changelog

All notable, release-relevant changes are recorded here. Dates use `YYYY-MM-DD`; entries are based on committed repository history unless marked **Unreleased**.

## Unreleased

### Added

- Edit the local administrator email and password in Settings after confirming the current password. Password changes sign out all sessions.
- Separate local administrator credentials from the Cloudflare directory. The same email can be used in both, and imports track renamed members by Cloudflare member ID.

### Fixed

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
