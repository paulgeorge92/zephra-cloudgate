$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'release-runtime.js') start
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
