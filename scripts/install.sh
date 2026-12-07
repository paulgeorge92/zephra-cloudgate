#!/usr/bin/env bash
set -euo pipefail
umask 077

# Usage ./install.sh [destination] [release tag] [owner/repository]
destination="${1:-$HOME/zephra-cloudgate}"
tag="${2:-}"
repo="${3:-paulgeorge92/zephra-cloudgate}"
fail() { echo "$*" >&2; exit 1; }
for command in node npm gh tar sha256sum; do
  command -v "$command" >/dev/null || fail "Install $command before running the CloudGate installer."
done
node -e 'process.exit(process.platform === "linux" && process.arch === "x64" && +process.versions.node.split(".")[0] >= 22 ? 0 : 1)' ||
  fail 'CloudGate requires Linux x64 and Node.js 22 or later.'
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail 'Choose a GitHub repository in owner/repository format.'
[[ ! -e "$destination" && ! -L "$destination" ]] || fail 'Choose a new installation directory.'
mkdir -p -- "$(dirname -- "$destination")"
parent="$(cd -- "$(dirname -- "$destination")" && pwd -P)"
destination="$parent/$(basename -- "$destination")"
if [[ -z "$tag" ]]; then
  tag="$(gh release view --repo "$repo" --json tagName --jq '.tagName')"
fi
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail 'Choose a tag in vX.Y.Z format.'
archive="zephra-cloudgate-$tag-linux-amd64.tar.gz"
stage="$(mktemp -d "$parent/.cloudgate-install.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
mkdir -- "$stage/payload"
gh release download "$tag" --repo "$repo" --pattern "$archive" --pattern SHA256SUMS --dir "$stage"
expected="$(awk -v file="$archive" '$2 == file { print $1 }' "$stage/SHA256SUMS")"
[[ "$expected" =~ ^[a-fA-F0-9]{64}$ ]] || fail 'The release checksum is missing or invalid.'
read -r actual _ < <(sha256sum -- "$stage/$archive")
[[ "$actual" == "${expected,,}" ]] || fail 'The release archive checksum does not match.'
tar -xzf "$stage/$archive" -C "$stage/payload" --no-same-owner --no-same-permissions
(
  unset GH_TOKEN GITHUB_TOKEN
  cd -- "$stage/payload"
  node -e 'const m=require("./release.json");process.exit(m.tag===process.argv[1]&&m.platform==="linux"&&m.arch==="amd64"?0:1)' "$tag"
  npm ci --omit=dev --no-audit --no-fund
  node scripts/release-runtime.js provision
)
mv --no-clobber -T -- "$stage/payload" "$destination"
[[ ! -d "$stage/payload" ]] || fail 'The destination appeared during installation.'
printf 'Installed %s to %s\nStart with %s/scripts/start.sh\n' "$tag" "$destination" "$destination"
