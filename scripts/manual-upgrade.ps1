<#
.SYNOPSIS
Safely upgrade an existing Windows CloudGate installation from a downloaded release ZIP.

.DESCRIPTION
Run this script on the production server in PowerShell as the account that runs PM2.
Download the Windows amd64 ZIP and SHA256SUMS from the same published GitHub release.
Release ZIPs built after this script was added include it. For earlier ZIPs, copy the
script separately from the repository to the production server before running it.
The script checks the checksum and manifest, installs dependencies in a sibling staging
folder, stops only the named CloudGate PM2 app, copies its .env and local data, migrates
the copied SQLite database, then switches the folders and restarts CloudGate.

The existing installation is retained beside the new one as a rollback copy. No old
files or databases are deleted. The script supports a SQLite database inside the
installation and uploads inside or outside it. It stops with an explanation if the
database is external, since that requires a different, coordinated copy-and-switch.
Node.js 22 or newer is accepted. Release CI tests Node 22; the script checks
the staged dependencies and native SQLite addon before stopping CloudGate.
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
Full path to ecosystem.config.js. Required if PM2 lost its process list. An existing
stopped PM2 entry is sufficient; its ecosystem file is not needed for restart.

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

# Windows PowerShell 5.1 can remove quotes inside arguments passed to node -e.
# Run self-contained JavaScript from a temporary file so it receives the exact source.
function Invoke-NodeSnippet([string] $Code, [string[]] $Arguments = @(), [string] $ModuleRoot, [string] $InputText) {
    $directory = if ($ModuleRoot) { [System.IO.Path]::GetFullPath($ModuleRoot) } else { [System.IO.Path]::GetTempPath() }
    $file = Join-Path $directory ('.cloudgate-upgrade-' + [Guid]::NewGuid().ToString('N') + '.cjs')
    $inputFile = $null
    [System.IO.File]::WriteAllText($file, "process.argv.splice(1, 1);`n$Code`n", (New-Object System.Text.UTF8Encoding($false)))
    try {
        if ($PSBoundParameters.ContainsKey('InputText')) {
            # PowerShell 5.1's native stdin encoding can change JSON bytes. Use UTF-8 without a BOM.
            $inputFile = "$file.input"
            [System.IO.File]::WriteAllText($inputFile, $InputText, (New-Object System.Text.UTF8Encoding($false)))
            $Arguments = @($Arguments) + @($inputFile)
        }
        $output = & node $file @Arguments
        if ($LASTEXITCODE -ne 0) { throw "Node validation failed with exit code $LASTEXITCODE." }
        return $output
    } finally {
        if ($inputFile) { Remove-Item -LiteralPath $inputFile -Force -ErrorAction SilentlyContinue }
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }
}

function Get-ChildPath([string] $Root, [string] $Path) {
    $rootPath = (Get-FullPath $Root 'installation root').TrimEnd('\', '/')
    $fullPath = Get-FullPath $Path 'data path'
    $prefix = $rootPath + [System.IO.Path]::DirectorySeparatorChar
    if (-not $fullPath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Data path is outside the installation: $fullPath"
    }
    return $fullPath.Substring($prefix.Length)
}

function Get-FullPath([string] $Value, [string] $Description) {
    if ([string]::IsNullOrWhiteSpace($Value)) { throw "$Description is missing." }
    try { return [System.IO.Path]::GetFullPath($Value) }
    catch { throw "$Description is not a valid Windows path: '$Value'. Check the CloudGate .env or PM2 configuration." }
}

function Get-ComparablePath([string] $Value, [string] $Description) {
    $fullPath = Get-FullPath $Value $Description
    try { return (Resolve-Path -LiteralPath $fullPath -ErrorAction Stop).ProviderPath.TrimEnd('\', '/') }
    catch { return $fullPath.TrimEnd('\', '/') }
}

function Get-FileSha256([string] $Path) {
    $algorithm = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($Path)
        try { return [System.BitConverter]::ToString($algorithm.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally {
        $algorithm.Dispose()
    }
}

function Get-Pm2Entries {
    $output = (& pm2 jlist | Out-String).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the PM2 process list.' }
    if (-not $output) { return @() }
    # PM2 includes case-distinct Windows environment keys (for example username
    # and USERNAME). Windows PowerShell 5.1's ConvertFrom-Json cannot parse them.
    # Project only the fields this upgrade needs, without printing PM2's full env.
    $projectionCode = 'const fs=require("fs");let list;try{list=JSON.parse(fs.readFileSync(process.argv[1],"utf8").trim())}catch{throw new Error("PM2 returned invalid JSON")};if(!Array.isArray(list))throw new Error("PM2 did not return a process list");for(const x of list){const e=x.pm2_env||{};process.stdout.write(JSON.stringify({name:x.name||null,pid:x.pid||0,pm2_env:{status:e.status||null,pm_cwd:e.pm_cwd||null,pm_exec_path:e.pm_exec_path||null,exec_mode:e.exec_mode||null,DATABASE_URL:e.DATABASE_URL||null,UPLOADS_DIR:e.UPLOADS_DIR||null,PORT:e.PORT||null,HOST:e.HOST||null}})+"\n")}'
    $projected = @(Invoke-NodeSnippet -Code $projectionCode -InputText $output)
    foreach ($line in $projected) {
        if ($line) { $line | ConvertFrom-Json }
    }
}

$app = (Resolve-Path -LiteralPath $InstallPath).ProviderPath.TrimEnd('\', '/')
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$archiveName = [System.IO.Path]::GetFileName($archivePath)
if ($archiveName -cmatch '^zephra-cloudgate-(v\d+\.\d+\.\d+)-windows-amd64\.zip$') {
    $tag = $Matches[1]
} else {
    throw 'Choose a published Windows amd64 CloudGate release ZIP.'
}
if (-not $Checksums) { $Checksums = Join-Path (Split-Path -Parent $archivePath) 'SHA256SUMS' }
$checksumsPath = (Resolve-Path -LiteralPath $Checksums).Path
$pattern = '^(?<hash>[a-fA-F0-9]{64})\s+\*?' + [regex]::Escape($archiveName) + '$'
$hashes = @(Get-Content -LiteralPath $checksumsPath | ForEach-Object {
    $match = [regex]::Match($_, $pattern)
    if ($match.Success) { $match.Groups['hash'].Value }
})
if ($hashes.Count -ne 1) { throw 'SHA256SUMS must contain exactly one checksum for this ZIP.' }
$actualHash = Get-FileSha256 $archivePath
if ($actualHash -ine $hashes[0]) { throw 'The downloaded ZIP does not match SHA256SUMS.' }

foreach ($tool in @('node', 'npm.cmd', 'pm2')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { throw "Install $tool and run this as the PM2 service account." }
}
try {
    Invoke-NodeSnippet 'const v=+process.versions.node.split(".")[0];process.exit(process.platform==="win32"&&process.arch==="x64"&&v>=22?0:1)' | Out-Null
} catch { throw 'Use Windows x64 with Node.js 22 or newer for both dependency installation and PM2.' }

foreach ($file in @('.env', 'package.json', 'scripts/release-runtime.js', 'dist-server/server/backend/updates/update-worker.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $app $file))) { throw "The installation is missing $file." }
}
if (-not (Test-Path -LiteralPath (Join-Path $app 'node_modules/dotenv'))) {
    throw 'The existing installation is missing node_modules/dotenv; inspect it before upgrading.'
}
$configCode = 'const fs=require("fs"),path=require("path");const r=process.argv[1];const d=require(path.join(r,"node_modules","dotenv"));const e=d.parse(fs.readFileSync(path.join(r,".env")));process.stdout.write(JSON.stringify({database:e.DATABASE_URL||"file:./data/data.db",uploads:e.UPLOADS_DIR||"./data/uploads",port:e.PORT||e.FRONTEND_PORT||"3000",host:e.HOST||"0.0.0.0"}))'
$config = (Invoke-NodeSnippet -Code $configCode -Arguments @($app) | Out-String) | ConvertFrom-Json
foreach ($name in @('DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST')) {
    $configured = switch ($name) {
        'DATABASE_URL' { [string]$config.database }
        'UPLOADS_DIR' { [string]$config.uploads }
        'PORT' { [string]$config.port }
        'HOST' { [string]$config.host }
    }
    $shellValue = [Environment]::GetEnvironmentVariable($name)
    if ($shellValue -and $shellValue -cne $configured) {
        throw "$name in this shell overrides the installation .env. Clear the override or use the correct value before upgrading."
    }
}
if ($config.database -match '^file:(.+)$') { $databasePart = $Matches[1] }
else { throw 'DATABASE_URL must be a local SQLite file URL.' }
if ([System.IO.Path]::IsPathRooted($databasePart)) {
    throw 'The SQLite database is outside the installation. This script will not migrate an external database automatically.'
}
$databasePath = Get-FullPath (Join-Path $app $databasePart) 'SQLite database path'
$relativeDatabase = Get-ChildPath $app $databasePath
$dataDirectory = Split-Path -Parent $databasePath
$relativeDataDirectory = Get-ChildPath $app $dataDirectory
$firstDataPart = ($relativeDataDirectory -split '[\\/]')[0]
if ($firstDataPart -in @('.next', 'dist-server', 'node_modules', 'prisma', 'public', 'scripts')) {
    throw 'The database is inside release-owned files; move it to persistent data storage first.'
}
if (-not (Test-Path -LiteralPath $databasePath)) { throw "SQLite database not found: $databasePath" }

$uploadsPath = if ([System.IO.Path]::IsPathRooted([string]$config.uploads)) {
    Get-FullPath ([string]$config.uploads) 'uploads path'
} else {
    Get-FullPath (Join-Path $app $config.uploads) 'uploads path'
}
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
if ($EcosystemFile -and $cloudGateEntries.Count -eq 0) {
    $ecosystemCode = 'const p=require("path"),f=process.argv[1],n=process.argv[2],c=require(f),apps=Array.isArray(c.apps)?c.apps:[c],matches=apps.filter(a=>a.name===n),a=matches[0];process.stdout.write(JSON.stringify({matchCount:matches.length,names:apps.map(x=>x&&x.name).filter(x=>typeof x==="string"),cwd:a?p.resolve(p.dirname(f),a.cwd||"."):null,script:a?p.resolve(p.resolve(p.dirname(f),a.cwd||"."),a.script||""):null,env:{database:a&&a.env&&a.env.DATABASE_URL||null,uploads:a&&a.env&&a.env.UPLOADS_DIR||null,port:a&&a.env&&a.env.PORT||null,host:a&&a.env&&a.env.HOST||null}}))'
    $ecosystem = (Invoke-NodeSnippet -Code $ecosystemCode -Arguments @($EcosystemFile, $ProcessName) | Out-String) | ConvertFrom-Json
    if ($ecosystem.matchCount -ne 1) {
        $available = if (@($ecosystem.names).Count) { @($ecosystem.names) -join ', ' } else { '(none)' }
        throw "The ecosystem file has $($ecosystem.matchCount) app entries named '$ProcessName'. Available names: $available. Pass the CloudGate name with -ProcessName, or select the correct ecosystem file."
    }
    if ($ecosystem.cwd -ine $app -or $ecosystem.script -notin @(
        (Get-FullPath (Join-Path $app 'scripts/release-runtime.js') 'CloudGate runtime'),
        (Get-FullPath (Join-Path $app 'dist-server/server/index.js') 'CloudGate runtime')
    )) { throw 'The ecosystem file does not point to this CloudGate installation and runtime.' }
    foreach ($setting in @(@('database', 'DATABASE_URL'), @('uploads', 'UPLOADS_DIR'), @('port', 'PORT'), @('host', 'HOST'))) {
        $ecosystemValue = [string]$ecosystem.env.($setting[0])
        $configured = [string]$config.($setting[0])
        if ($ecosystemValue -and $ecosystemValue -cne $configured) {
            throw "The ecosystem file overrides $($setting[1]) with a value different from .env. Resolve that configuration before upgrading."
        }
    }
}
if ($cloudGateEntries.Count -eq 1) {
    $pm2Cwd = Get-ComparablePath ([string]$cloudGateEntries[0].pm2_env.pm_cwd) 'PM2 CloudGate working directory'
    $pm2Script = Get-ComparablePath ([string]$cloudGateEntries[0].pm2_env.pm_exec_path) 'PM2 CloudGate script'
    $expectedCwd = Get-ComparablePath $app 'CloudGate installation'
    $expectedScripts = @(
        (Get-ComparablePath (Join-Path $app 'scripts/release-runtime.js') 'CloudGate runtime'),
        (Get-ComparablePath (Join-Path $app 'dist-server/server/index.js') 'CloudGate runtime')
    )
    if ($pm2Cwd -ine $expectedCwd) {
        throw "PM2 entry $ProcessName working directory does not point to this CloudGate installation."
    }
    if ($pm2Script -notin $expectedScripts) {
        throw "PM2 entry $ProcessName script does not point to this CloudGate installation."
    }
    if ($cloudGateEntries[0].pm2_env.exec_mode -ne 'fork_mode') {
        throw "PM2 entry $ProcessName is not a single-fork CloudGate process."
    }
    foreach ($name in @('DATABASE_URL', 'UPLOADS_DIR', 'PORT', 'HOST')) {
        $pm2Value = [string]$cloudGateEntries[0].pm2_env.$name
        $configured = switch ($name) {
            'DATABASE_URL' { [string]$config.database }
            'UPLOADS_DIR' { [string]$config.uploads }
            'PORT' { [string]$config.port }
            'HOST' { [string]$config.host }
        }
        if ($pm2Value -and $pm2Value -cne $configured) {
            throw "PM2 overrides $name with a value different from .env. Resolve that configuration before upgrading."
        }
    }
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
# Older Windows PowerShell Expand-Archive calls a three-argument .NET overload that
# is unavailable on some hosts. The two-argument ZipFile API supports this empty stage.
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $stage)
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
    Invoke-NodeSnippet -Code 'const D=require("better-sqlite3");const db=new D(":memory:");db.prepare("SELECT 1").get();db.close()' -ModuleRoot $stage | Out-Null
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
    $stateDirectory = (Invoke-NodeSnippet -Code 'process.stdout.write(require(process.argv[1]).stateDirectory(process.argv[2]))' -Arguments @($workerModule, $app) | Out-String).Trim()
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
            Invoke-Checked 'node' @($workerModule, $state.plan.root, $state.id, 'recover')
            Write-Host 'Marked the interrupted preparation as failed. The installation is unchanged.'
        }
    }

    if ($cloudGateEntries.Count -eq 1 -and
        ($cloudGateEntries[0].pm2_env.status -eq 'online' -or $cloudGateEntries[0].pid -gt 0)) {
        Invoke-Checked 'pm2' @('stop', $ProcessName)
        $stopped = $true
    } elseif ($cloudGateEntries.Count -eq 1) {
        Write-Host "PM2 entry $ProcessName is already stopped; continuing with the data copy."
    }
    Set-Location -LiteralPath $parent
    $port = 0
    if (-not [int]::TryParse([string]$config.port, [ref]$port) -or $port -lt 1 -or $port -gt 65535) {
        throw 'The configured CloudGate port is invalid.'
    }
    $listener = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    if ($listener.Count -gt 0) { throw "Port $port still has a listener. Stop the remaining CloudGate process before copying SQLite." }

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
        Invoke-NodeSnippet -Code 'const D=require("better-sqlite3");const db=new D(process.argv[1],{readonly:true});const result=db.pragma("quick_check",{simple:true});db.close();if(result!=="ok")throw new Error("SQLite quick_check failed: "+result)' -Arguments @($stageDatabase) -ModuleRoot $stage | Out-Null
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
    $hostForProbe = if ($config.host -in @('0.0.0.0', '::')) { '127.0.0.1' } else { [string]$config.host }
    if ($hostForProbe.Contains(':')) { $hostForProbe = '[' + $hostForProbe + ']' }
    $probeUrl = 'http://' + $hostForProbe + ':' + $port + '/'
    for ($attempt = 1; $attempt -le 20; $attempt++) {
        Start-Sleep -Seconds 2
        $current = @((Get-Pm2Entries) | Where-Object { $_.name -eq $ProcessName -and $_.pm2_env.status -eq 'online' })
        if ($current.Count -eq 1) {
            try {
                $expectedNode = (Invoke-NodeSnippet -Code 'process.stdout.write(process.execPath)' | Out-String).Trim()
                $actualNode = (Get-Process -Id $current[0].pid -ErrorAction Stop).Path
                if ($actualNode -and $actualNode -ine $expectedNode) {
                    throw "PM2 launched CloudGate with $actualNode instead of $expectedNode. Set its interpreter to the Node version used for installation."
                }
                $response = Invoke-WebRequest -Uri $probeUrl -UseBasicParsing -TimeoutSec 3
                if ([int]$response.StatusCode -ge 200 -and [int]$response.StatusCode -lt 400) { $started = $true; break }
            } catch {
                if ($_.Exception.Message -like 'PM2 launched CloudGate with*') { throw }
            }
        }
    }
    if (-not $started) { throw 'The new PM2 process did not answer its local HTTP probe. Inspect PM2 logs; the previous release is retained.' }
    Write-Host "CloudGate $tag is online. Previous release and data retained at $previous"
    Write-Host "Check $probeUrl, login, Settings > Updates, Logs, Analytics, R2, and PM2 logs."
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
