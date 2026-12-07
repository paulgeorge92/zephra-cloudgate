[CmdletBinding()]
param(
    [string] $Destination = (Join-Path $HOME 'zephra-cloudgate'),
    [string] $Tag,
    [string] $Repository = 'paulgeorge92/zephra-cloudgate'
)
$ErrorActionPreference = 'Stop'
foreach ($Tool in @('node', 'npm', 'gh')) {
    if (-not (Get-Command $Tool -ErrorAction SilentlyContinue)) { throw "Install $Tool before running the CloudGate installer." }
}
function Invoke-Checked([string] $Command, [string[]] $Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE." }
}
Invoke-Checked 'node' @('-e', "process.exit(process.platform === 'win32' && process.arch === 'x64' && +process.versions.node.split('.')[0] >= 22 ? 0 : 1)")
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw 'Choose a GitHub repository in owner/repository format.' }
$Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
if (Test-Path -LiteralPath $Destination) { throw 'Choose a new installation directory.' }
$Parent = [System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($Destination)).FullName
if (-not $Tag) {
    $Tag = Invoke-Checked 'gh' @('release', 'view', '--repo', $Repository, '--json', 'tagName', '--jq', '.tagName')
}
if ($Tag -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+$') { throw 'Choose a tag in vX.Y.Z format.' }
$Archive = "zephra-cloudgate-$Tag-windows-amd64.zip"
$Stage = [System.IO.Directory]::CreateDirectory((Join-Path $Parent ('.cloudgate-install-' + [Guid]::NewGuid().ToString('N')))).FullName
try {
    Invoke-Checked 'gh' @('release', 'download', $Tag, '--repo', $Repository, '--pattern', $Archive, '--pattern', 'SHA256SUMS', '--dir', $Stage)
    $Pattern = '^([a-fA-F0-9]{64})[ \t]+\*?' + [regex]::Escape($Archive) + '$'
    $Digests = @(Get-Content -LiteralPath (Join-Path $Stage 'SHA256SUMS') | ForEach-Object {
        $Match = [regex]::Match($_, $Pattern)
        if ($Match.Success) { $Match.Groups[1].Value }
    })
    if ($Digests.Count -ne 1) { throw 'The release checksum is missing or invalid.' }
    $ArchivePath = Join-Path $Stage $Archive
    $Hasher = [System.Security.Cryptography.SHA256]::Create()
    $Stream = [System.IO.File]::OpenRead($ArchivePath)
    try {
        $ActualDigest = [BitConverter]::ToString($Hasher.ComputeHash($Stream)).Replace('-', '')
    } finally {
        $Stream.Dispose()
        $Hasher.Dispose()
    }
    if ($ActualDigest -ine $Digests[0]) {
        throw 'The release archive checksum does not match.'
    }
    $Payload = Join-Path $Stage 'payload'
    Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Archive')
    Expand-Archive -LiteralPath $ArchivePath -DestinationPath $Payload
    $Token = $env:GH_TOKEN
    $GitHubToken = $env:GITHUB_TOKEN
    Push-Location -LiteralPath $Payload
    try {
        $env:GH_TOKEN = $null
        $env:GITHUB_TOKEN = $null
        Invoke-Checked 'node' @('-e', "const m=require('./release.json');process.exit(m.tag===process.argv[1]&&m.platform==='windows'&&m.arch==='amd64'?0:1)", $Tag)
        Invoke-Checked 'npm.cmd' @('ci', '--omit=dev', '--no-audit', '--no-fund')
        Invoke-Checked 'node' @('scripts/release-runtime.js', 'provision')
    } finally {
        Pop-Location
        $env:GH_TOKEN = $Token
        $env:GITHUB_TOKEN = $GitHubToken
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
