[CmdletBinding()]
param(
    [string] $Destination = (Join-Path (Get-Location).Path 'CloudGate'),
    [string] $Tag,
    [string] $Repository = 'paulgeorge92/zephra-cloudgate'
)
$ErrorActionPreference = 'Stop'
foreach ($Tool in @('node', 'npm.cmd')) {
    if (-not (Get-Command $Tool -ErrorAction SilentlyContinue)) { throw "Install $Tool before running the CloudGate installer." }
}
function Invoke-Checked([string] $Command, [string[]] $Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE." }
}
Invoke-Checked 'node' @('-e', "process.exit(process.platform === 'win32' && process.arch === 'x64' && +process.versions.node.split('.')[0] >= 22 ? 0 : 1)")
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Choose a GitHub repository in owner/repository format.' }
if ($Tag -and $Tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Choose a tag in vX.Y.Z format.' }
$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $Destination) { throw 'Choose a new installation directory.' }
$Parent = [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Destination)).FullName
$ReleaseUrl = "https://github.com/$Repository/releases"
$Stage = [System.IO.Directory]::CreateDirectory((Join-Path $Parent ('.cloudgate-install-' + [Guid]::NewGuid().ToString('N')))).FullName
try {
    $ChecksumRoute = if ($Tag) { "download/$Tag" } else { 'latest/download' }
    $ChecksumPath = Join-Path $Stage 'SHA256SUMS'
    Invoke-WebRequest -UseBasicParsing -Uri "$ReleaseUrl/$ChecksumRoute/SHA256SUMS" -OutFile $ChecksumPath
    $Pattern = '^(?<digest>[a-fA-F0-9]{64})[ \t]+\*?(?<archive>zephra-cloudgate-(?<tag>v[0-9]+\.[0-9]+\.[0-9]+)-windows-amd64\.zip)$'
    $Entries = @(Get-Content -LiteralPath $ChecksumPath | ForEach-Object {
        $Match = [regex]::Match($_, $Pattern)
        if ($Match.Success -and (!$Tag -or $Match.Groups['tag'].Value -ceq $Tag)) { $Match }
    })
    if ($Entries.Count -ne 1) { throw 'The Windows release checksum is missing, invalid, or ambiguous.' }
    $Tag = $Entries[0].Groups['tag'].Value
    $Archive = $Entries[0].Groups['archive'].Value
    $ArchivePath = Join-Path $Stage $Archive
    Invoke-WebRequest -UseBasicParsing -Uri "$ReleaseUrl/download/$Tag/$Archive" -OutFile $ArchivePath
    $Hasher = [System.Security.Cryptography.SHA256]::Create()
    $Stream = [System.IO.File]::OpenRead($ArchivePath)
    try {
        $ActualDigest = [BitConverter]::ToString($Hasher.ComputeHash($Stream)).Replace('-', '')
    } finally {
        $Stream.Dispose()
        $Hasher.Dispose()
    }
    if ($ActualDigest -ine $Entries[0].Groups['digest'].Value) {
        throw 'The release archive checksum does not match.'
    }
    $Payload = Join-Path $Stage 'payload'
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive')
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $Payload
    Push-Location -LiteralPath $Payload
    try {
        Invoke-Checked 'node' @('-e', "const m=require('./release.json');process.exit(m.tag===process.argv[1]&&m.platform==='windows'&&m.arch==='amd64'?0:1)", $Tag)
        Invoke-Checked 'npm.cmd' @('ci', '--omit=dev', '--no-audit', '--no-fund')
        Invoke-Checked 'node' @('scripts/release-runtime.js', 'provision')
    } finally {
        Pop-Location
    }
    for ($Attempt = 1; $Attempt -le 20; $Attempt++) {
        try {
            [System.IO.Directory]::Move($Payload, $Destination)
            break
        } catch [System.IO.IOException] {
            if ($Attempt -eq 20 -or (Test-Path -LiteralPath $Destination)) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
    Write-Host "Installed $Tag to $Destination"
    Write-Host "Start with $(Join-Path $Destination 'scripts/start.ps1')"
} finally {
    if ([System.IO.Path]::GetDirectoryName($Stage) -eq $Parent -and (Test-Path -LiteralPath $Stage)) {
        Remove-Item -LiteralPath $Stage -Recurse -Force
    }
}
