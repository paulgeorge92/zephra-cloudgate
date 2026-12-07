#!/usr/bin/env bash
set -euo pipefail

version=8.30.1
asset="gitleaks_${version}_linux_x64.tar.gz"
digest=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
scanner="$(mktemp -d)"
trap 'rm -rf -- "$scanner"' EXIT
curl --fail --silent --show-error --location --proto '=https' \
  "https://github.com/gitleaks/gitleaks/releases/download/v$version/$asset" -o "$scanner/$asset"
(cd -- "$scanner" && printf '%s  %s\n' "$digest" "$asset" | sha256sum -c -)
tar -xzf "$scanner/$asset" -C "$scanner" gitleaks

node scripts/check-release-files.js
"$scanner/gitleaks" dir --redact=100 --no-banner .

if [[ ${CLOUDGATE_PUSH_BEFORE:-} ]]; then
  before="$CLOUDGATE_PUSH_BEFORE"
  if [[ ! "$before" =~ ^[0-9a-f]{40}$ ]] || ! git cat-file -e "$before^{commit}" 2>/dev/null; then
    before="$(git merge-base HEAD "refs/remotes/origin/${CLOUDGATE_DEFAULT_BRANCH:-main}" || true)"
  fi
  if [[ "$before" =~ ^[0-9a-f]{40}$ ]]; then
    node scripts/check-release-files.js "$before..HEAD"
    "$scanner/gitleaks" git --redact=100 --no-banner --log-opts="$before..HEAD" .
  else
    node scripts/check-release-files.js HEAD
    "$scanner/gitleaks" git --redact=100 --no-banner --log-opts=HEAD .
  fi
fi
