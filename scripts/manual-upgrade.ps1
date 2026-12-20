<#
.SYNOPSIS
Safely upgrade an existing Windows CloudGate installation from a downloaded release ZIP.

.DESCRIPTION
Run this script on the production server in PowerShell as the account that runs PM2.
Download the Windows amd64 ZIP and SHA256SUMS from the same published GitHub release.
The script checks the checksum and manifest, installs dependencies in a sibling staging
folder, stops only the named CloudGate PM2 app, copies its .env and local data, migrates
the copied SQLite database, then switches the folders and restarts CloudGate.

The existing installation is retained beside the new one as a rollback copy. No old
files or databases are deleted. The script supports a SQLite database inside the
installation and uploads inside or outside it. It stops with an explanation if the
database is external, since that requires a different, coordinated copy-and-switch.
Do not use scripts/install.ps1 or release-runtime.js provision for an upgrade.

.PARAMETER Archive
Full path to zephra-cloudgate-vX.Y.Z-windows-amd64.zip.

.PARAMETER InstallPath
Full path to the existing CloudGate installation directory.

.PARAMETER Checksums
Full path to the release's SHA256SUMS file. Defaults to SHA256SUMS beside Archive.

.PARAMETER ProcessName
The CloudGate entry name in PM2. Defaults to cloudgate.

.PARAMETER EcosystemFile
Full path to ecosystem.config.js. Required if PM2 lost its process list.

.PARAMETER RecoverStuckUpdate
Recover a prior update only when its saved state is preparing, stopRequested is false,
and its update helper is no longer running. Use for the v1.2.1 missing-module failure.

.EXAMPLE
Get-Help .\manual-upgrade.ps1 -Detailed

.EXAMPLE
.\manual-upgrade.ps1 -Archive 'C:\Downloads\zephra-cloudgate-v1.2.6-windows-amd64.zip' `
  -InstallPath 'C:\Apps\CloudGate' -EcosystemFile 'C:\Apps\ecosystem.config.js' `
  -RecoverStuckUpdate

After completion, verify login, Settings > Updates, Logs, Analytics, R2, and PM2 logs.
Keep the printed rollback folder until the installation and data have been checked.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)] [string] $Archive,
    [Parameter(Mandatory = $true)] [string] $InstallPath,
    [string] $Checksums,
    [string] $ProcessName = 'cloudgate',
    [string] $EcosystemFile,
    [switch] $RecoverStuckUpdate
)

$ErrorActionPreference = 'Stop'

function Invoke-Checked([string] $Command, [string[]] $Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE." }
}

function Get-ChildPath([string] $Root, [string] $Path) {
    $rootPath = [System.IO.Path]::GetFullPath($Root).TrimEnd('\', '/')
    $fullPath = [System.IO.Path]::GetFullPath($Path)
    $prefix = $rootPath + [System.IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Data path is outside the installation: $fullPath"
    }
    return $fullPath.Substring($prefix.Length)
}

function Get-Pm2Entries {
    $output = (& pm2 jlist | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the PM2 process list.' }
    if (-not $output) { return @() }
    return @($output | ConvertFrom-Json)
}

foreach ($tool in @('node', 'npm.cmd', 'pm2')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Install $tool and run this as the PM2 service account." }
}
Invoke-Checked 'node' @('-e', 'const v=+process.versions.node.split(".")[0];process.exit(process.platform==="win32"&&process.arch==="x64"&&(v===22||v===24)?0:1)')

$app = (Resolve-Path -LiteralPath $InstallPath).Path.TrimEnd('\', '/')
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$archiveName = [System.IO.Path]::GetFileName($archivePath)
if ($archiveName -cnotmatch '^zephra-cloudgate-(v\d+\.\d+\.\d+)-windows-amd64\.zip$') {
    throw 'Choose a published Windows amd64 CloudGate release ZIP.'
}
$tag = $Matches[1]
if (-not $Checksums) { $Checksums = Join-Path (Split-Path -Parent $archivePath) 'SHA256SUMS' }
$checksumsPath = (Resolve-Path -LiteralPath $Checksums).Path
$pattern = '^(?<hash>[a-fA-F0-9]{64})\s+\*?' + [regex]::Escape($archiveName) + '$'
$hashes = @(Get-Content -LiteralPath $checksumsPath | ForEach-Object {
    $match = [regex]::Match($_, $pattern)
    if ($match.Success) { $match.Groups['hash'].Value }
})
if ($hashes.Count -ne 1) { throw 'SHA256SUMS must contain exactly one checksum for this ZIP.' }
$actualHash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash
if ($actualHash -ine $hashes[0]) { throw 'The downloaded ZIP does not match SHA256SUMS.' }

foreach ($file in @('.env', 'package.json', 'scripts/release-runtime.js', 'dist-server/server/backend/updates/update-worker.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $app $file))) { throw "The installation is missing $file." }
}
if (-not (Test-Path -LiteralPath (Join-Path $app 'node_modules/dotenv'))) {
    throw 'The existing installation is missing node_modules/dotenv; inspect it before upgrading.'
}
$configCode = 'const fs=require("fs"),path=require("path");const r=process.argv[1];const d=require(path.join(r,"node_modules","dotenv"));const e=d.parse(fs.readFileSync(path.join(r,".env")));process.stdout.write(JSON.stringify({database:e.DATABASE_URL||"file:./data/data.db",uploads:e.UPLOADS_DIR||"./data/uploads",port:e.PORT||e.FRONTEND_PORT||"3000"}))'
$config = (& node -e $configCode $app | Out-String) | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not read the installation data paths.' }
if ($config.database -notmatch '^file:(.+)$') { throw 'DATABASE_URL must be a local SQLite file URL.' }
$databasePart = $Matches[1]
if ([System.IO.Path]::IsPathRooted($databasePart)) {
    throw 'The SQLite database is outside the installation. This script will not migrate an external database automatically.'
}
$databasePath = [System.IO.Path]::GetFullPath((Join-Path $app $databasePart))
$relativeDatabase = Get-ChildPath $app $databasePath
$dataDirectory = Split-Path -Parent $databasePath
$relativeDataDirectory = Get-ChildPath $app $dataDirectory
$firstDataPart = ($relativeDataDirectory -split '[\\/]')[0]
if ($firstDataPart -in @('.next', 'dist-server', 'node_modules', 'prisma', 'public', 'scripts')) {
    throw 'The database is inside release-owned files; move it to persistent data storage first.'
}
if (-not (Test-Path -LiteralPath $databasePath)) { throw "SQLite database not found: $databasePath" }

$uploadsPath = [System.IO.Path]::GetFullPath((Join-Path $app $config.uploads))
$uploadsInside = $false
$relativeUploads = $null
try {
    $relativeUploads = Get-ChildPath $app $uploadsPath
    $uploadsInside = $true
} catch {
    if (-not [System.IO.Path]::IsPathRooted($config.uploads)) { throw }
}
if ($uploadsInside -and ($relativeUploads -split '[\\/]')[0] -in @('.next', 'dist-server', 'node_modules', 'prisma', 'public', 'scripts')) {
    throw 'Uploads are inside release-owned files; move them to persistent storage first.'
}

if ($EcosystemFile) { $EcosystemFile = (Resolve-Path -LiteralPath $EcosystemFile).Path }
$entries = @(Get-Pm2Entries)
$cloudGateEntries = @($entries | Where-Object { $_.name -eq $ProcessName })
if ($cloudGateEntries.Count -gt 1) { throw "PM2 has multiple entries named $ProcessName; resolve this before upgrading." }
if ($cloudGateEntries.Count -eq 0 -and -not $EcosystemFile) {
    throw 'PM2 has no CloudGate entry. Supply -EcosystemFile so the script can start only CloudGate after switching.'
}

$parent = Split-Path -Parent $app
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$stage = Join-Path $parent ".cloudgate-manual-stage-$stamp"
$previous = Join-Path $parent ".cloudgate-manual-previous-$stamp"
if ((Test-Path -LiteralPath $stage) -or (Test-Path -LiteralPath $previous)) {
    throw 'The stage or rollback folder already exists. Try again with a new timestamp.'
}
Write-Host "Verified $archiveName ($tag) against SHA256SUMS."
Write-Host "Preparing release in $stage"
New-Item -ItemType Directory -Path $stage | Out-Null
Expand-Archive -LiteralPath $archivePath -DestinationPath $stage
$manifest = Get-Content -LiteralPath (Join-Path $stage 'release.json') -Raw | ConvertFrom-Json
$buildId = (Get-Content -LiteralPath (Join-Path $stage '.next/BUILD_ID') -Raw).Trim()
if ($manifest.tag -cne $tag -or $manifest.version -cne $tag.Substring(1) -or
    $manifest.platform -cne 'windows' -or $manifest.arch -cne 'amd64' -or
    $manifest.dirty -ne $false -or $manifest.commit -cne $buildId) {
    throw 'The release manifest, platform, or build ID does not match the ZIP. The existing installation is untouched.'
}
Push-Location $stage
try {
    Invoke-Checked 'npm.cmd' @('ci', '--omit=dev', '--no-audit', '--no-fund')
    Invoke-Checked 'node' @('node_modules/prisma/build/index.js', 'generate', '--schema', 'prisma/schema.prisma')
} finally { Pop-Location }

Write-Host "Existing installation: $app"
Write-Host "Database to copy: $relativeDatabase"
Write-Host "Previous release retained at: $previous"
$answer = Read-Host 'Type UPGRADE to stop CloudGate, migrate a database copy, and switch releases'
if ($answer -cne 'UPGRADE') { throw "Cancelled. The prepared folder is retained at $stage." }

$stopped = $false
$switched = $false
try {
    $workerModule = Join-Path $app 'dist-server/server/backend/updates/update-worker.js'
    $stateDirectory = (& node -e 'process.stdout.write(require(process.argv[1]).stateDirectory(process.argv[2]))' $workerModule $app | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the prior update state.' }
    $stateFile = Join-Path $stateDirectory 'state.json'
    if (Test-Path -LiteralPath $stateFile) {
        $state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        if ($state.phase -notin @('completed', 'failed')) {
            if (-not $RecoverStuckUpdate -or $state.phase -cne 'preparing' -or $state.stopRequested -ne $false -or
                $state.plan.root -ine $app) {
                throw 'An update job is still active or needs recovery. Inspect its state; this script only recovers a stopped preparing job with -RecoverStuckUpdate.'
            }
            $helper = @((Get-Pm2Entries) | Where-Object { $_.name -eq "cloudgate-update-$($state.id)" -and $_.pid -gt 0 })
            if ($helper.Count -gt 0) { throw 'The update helper is still running. Wait for it or inspect its PM2 log.' }
            Invoke-Checked 'node' @($workerModule, $app, $state.id, 'recover')
            Write-Host 'Marked the interrupted preparation as failed. The installation is unchanged.'
        }
    }

    if ($cloudGateEntries.Count -eq 1) {
        Invoke-Checked 'pm2' @('stop', $ProcessName)
        $stopped = $true
    }
    $port = 0
    if ([int]::TryParse([string]$config.port, [ref]$port) -and $port -gt 0 -and $port -le 65535) {
        $listener = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
        if ($listener.Count -gt 0) { throw "Port $port still has a listener. Stop the remaining CloudGate process before copying SQLite." }
    }

    Copy-Item -LiteralPath (Join-Path $app '.env') -Destination $stage
    $stageDataDirectory = Join-Path $stage $relativeDataDirectory
    New-Item -ItemType Directory -Path (Split-Path -Parent $stageDataDirectory) -Force | Out-Null
    Copy-Item -LiteralPath $dataDirectory -Destination $stageDataDirectory -Recurse
    if ($uploadsInside -and (Test-Path -LiteralPath $uploadsPath) -and
        -not (Test-Path -LiteralPath (Join-Path $stage $relativeUploads))) {
        $stageUploads = Join-Path $stage $relativeUploads
        New-Item -ItemType Directory -Path (Split-Path -Parent $stageUploads) -Force | Out-Null
        Copy-Item -LiteralPath $uploadsPath -Destination $stageUploads -Recurse
    }
    if ($EcosystemFile) {
        try {
            $relativeEcosystem = Get-ChildPath $app $EcosystemFile
            $stageEcosystem = Join-Path $stage $relativeEcosystem
            New-Item -ItemType Directory -Path (Split-Path -Parent $stageEcosystem) -Force | Out-Null
            Copy-Item -LiteralPath $EcosystemFile -Destination $stageEcosystem
        } catch {
            if ($EcosystemFile.StartsWith($app + '\', [System.StringComparison]::OrdinalIgnoreCase)) { throw }
        }
    }

    $priorDatabaseUrl = $env:DATABASE_URL
    $env:DATABASE_URL = $config.database
    Push-Location $stage
    try {
        Invoke-Checked 'node' @('-r', 'dotenv/config', 'scripts/init-sqlite.js')
        $stageDatabase = Join-Path $stage $relativeDatabase
        Invoke-Checked 'node' @('-e', 'const D=require("better-sqlite3");const db=new D(process.argv[1],{readonly:true});const result=db.pragma("quick_check",{simple:true});db.close();if(result!=="ok")throw new Error("SQLite quick_check failed: "+result)', $stageDatabase)
    } finally {
        Pop-Location
        if ($null -eq $priorDatabaseUrl) { Remove-Item Env:DATABASE_URL -ErrorAction SilentlyContinue }
        else { $env:DATABASE_URL = $priorDatabaseUrl }
    }

    Move-Item -LiteralPath $app -Destination $previous
    try { Move-Item -LiteralPath $stage -Destination $app }
    catch {
        Move-Item -LiteralPath $previous -Destination $app
        throw
    }
    $switched = $true

    if ($cloudGateEntries.Count -eq 1) {
        Invoke-Checked 'pm2' @('restart', $ProcessName, '--update-env')
    } else {
        Invoke-Checked 'pm2' @('start', $EcosystemFile, '--only', $ProcessName)
    }
    $started = $false
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        Start-Sleep -Seconds 2
        $current = @((Get-Pm2Entries) | Where-Object { $_.name -eq $ProcessName -and $_.pm2_env.status -eq 'online' })
        if ($current.Count -eq 1) { $started = $true; break }
    }
    if (-not $started) { throw 'The new PM2 process did not become online. Inspect PM2 logs; the previous release is retained.' }
    Write-Host "CloudGate $tag is online. Previous release and data retained at $previous"
    Write-Host "Check http://127.0.0.1:$($config.port), login, Settings > Updates, Logs, Analytics, R2, and PM2 logs."
} catch {
    if (-not $switched -and $stopped -and (Test-Path -LiteralPath $app)) {
        try { Invoke-Checked 'pm2' @('restart', $ProcessName, '--update-env') }
        catch { Write-Warning 'Could not restart the original CloudGate process. Start it using its PM2 configuration.' }
    }
    Write-Warning "Upgrade stopped: $($_.Exception.Message)"
    if (Test-Path -LiteralPath $previous) { Write-Warning "Previous release retained at $previous" }
    if (Test-Path -LiteralPath $stage) { Write-Warning "Staging folder retained at $stage" }
    throw
}
