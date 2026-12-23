# CloudGate release checklist

## While developing

- Commit and push each completed feature to `main`. Each branch push runs CI and stores the tested Windows and Linux packages as workflow artifacts.
- Use a short-lived branch when you need to back up unfinished work or isolate a change such as a database migration or a release workflow edit. Merge it once it is ready and CI passes.
- A release includes every change up to the commit you tag. If you want three features in one release, get all three onto `main` before creating the release commit.

## Publish a release from `main`

Run the PowerShell commands on your development machine from the CloudGate repository. This example goes from `1.0.4` to `1.1.0` for backward-compatible features. Choose a new version for each release. Use a patch bump for bug fixes and a major bump for breaking changes.

To run steps 1–5 automatically, first commit the source and release notes you want to ship, then run `npm run release:git -- patch` (or `minor` or `major`). The command requires GitHub CLI (`gh`) authenticated for this repository, Git push and tag permission, a clean `main` checkout, and network access to GitHub. It updates both package versions, commits and pushes the bump, waits for the CI push workflow on that exact commit, then pushes the tag and verifies the Publish release workflow and five release assets. It exits with an error if a command or workflow fails or times out. CI failure leaves the release commit on `main` without a tag; fix the cause and use a new version commit. A failure after tag push leaves the tag intact; inspect or rerun the tagged workflow instead of moving the tag.

1. **Sync `main` and check what will ship.** Confirm the working tree is clean and review the commits since the last release tag. Replace `v1.0.4` with the previous release tag.

   ```powershell
   git switch main
   git pull --ff-only origin main
   git status --short
   git log --oneline v1.0.4..HEAD
   ```

2. **Bump the version and push a release commit.** The npm command updates `package.json` and `package-lock.json`. Include the release history in `memory-bank/development-memory.md` before committing if you updated release notes there. [npm version documentation](https://docs.npmjs.com/cli/version/)

   ```powershell
   $ReleaseVersion = '1.1.0'
   $ReleaseTag = "v$ReleaseVersion"
   npm version $ReleaseVersion --no-git-tag-version
   git add package.json package-lock.json
   git commit -m "Release $ReleaseTag"
   $ReleaseCommit = git rev-parse HEAD
   git push origin main
   ```

3. **Wait for CI on the release commit.** On GitHub, open **Actions → CI** and confirm that the run for `$ReleaseCommit` is green. If it fails, fix the problem, push the fix to `main`, and record the new commit SHA after the fix passes. [CI runs](https://github.com/paulgeorge92/zephra-cloudgate/actions/workflows/ci.yml)

4. **Tag the commit that passed CI.** Use the same PowerShell session. If you opened a new session, set `$ReleaseTag` to the chosen tag and `$ReleaseCommit` to the full commit SHA from the successful CI run. Pushing this tag starts the publishing workflow. [Release workflow](../.github/workflows/release.yml)

   ```powershell
   git tag -a $ReleaseTag $ReleaseCommit -m "Release $ReleaseTag"
   git push origin "refs/tags/$ReleaseTag"
   ```

5. **Verify the published release.** Open **Actions → Publish release** and check the run for your tag. The current workflow rebuilds and smoke-tests both packages, then publishes automatically. On the release page, confirm that the Windows ZIP, Linux `.tar.gz`, `install.ps1`, `install.sh`, and `SHA256SUMS` are attached. [Publish release runs](https://github.com/paulgeorge92/zephra-cloudgate/actions/workflows/release.yml) · [GitHub Releases](https://github.com/paulgeorge92/zephra-cloudgate/releases)

## If publishing fails

- Open the failed job in **Actions → Publish release** and find the first failed step. For a temporary runner failure, rerun the failed jobs for the same tag. [GitHub rerun instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs)
- If a source change is needed, push the fix, validate it in CI, and use a new version tag. Keep release tags tied to the commits they originally identified.
- If the tag run is stuck after uploading and CI already tested the exact tagged commit, you can cancel the stuck run and draft a release for the existing tag. Before publishing manually, verify both CI archives against their checksums and confirm that their `release.json` manifests match the tag and commit. Attach the two verified archives, both installer scripts from the tagged commit, and a `SHA256SUMS` file covering all four assets. [GitHub release instructions](https://docs.github.com/en/repositories/releasing-projects-on-github/managing-releases-in-a-repository)

See the [build and release runbook](release.md) for installation, upgrades, and rollback. Windows production installs use the public release files through PowerShell.
