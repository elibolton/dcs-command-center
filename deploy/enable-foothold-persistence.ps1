# =============================================================================
# DCS Command Center - Enable Foothold campaign saving (Windows Server 2025)
#
# Foothold saves with Lua `io` + `lfs`, which DCS's stock Scripts\MissionScripting.lua removes, so
# dcs.log shows "[Persistence] Campaign write failed: nil" and every restart resets the campaign.
# This comments out ONLY sanitizeModule('io') and sanitizeModule('lfs'). os/require/package stay
# removed. The unmodified file is kept as MissionScripting.lua.dcscc-original.
#
# NOTE: io/lfs then work for ANY mission this server loads - only run missions you trust.
#
#   .\deploy\enable-foothold-persistence.ps1            # enable (safe to re-run)
#   .\deploy\enable-foothold-persistence.ps1 -Status    # show current state only
#   .\deploy\enable-foothold-persistence.ps1 -Revert    # restore stock sanitizing
#   ... -Install "D:\DCS World Server"                  # if servers.json has no dcsExePath
#
# DCS updates overwrite MissionScripting.lua. Set FOOTHOLD_PERSISTENCE=true in .env and the
# Command Center re-applies this automatically at startup and after each DCS update.
# =============================================================================
param(
    [switch]$Status,
    [switch]$Revert,
    [string[]]$Install = @()
)
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Cli = Join-Path $RepoRoot "server\dist\footholdPersistenceCli.js"

if (-not $Status) {
    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
        [Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $isAdmin) {
        throw "Run this from an elevated (Administrator) PowerShell: MissionScripting.lua is under Program Files."
    }
}

if (-not (Test-Path $Cli)) {
    Write-Host "Building Command Center (server\dist missing)..." -ForegroundColor Yellow
    Push-Location $RepoRoot
    try { npm run build | Out-Host } finally { Pop-Location }
}

$cliArgs = @($Cli, "--servers", (Join-Path $RepoRoot "servers.json"))
if ($Status) { $cliArgs += "--status" }
if ($Revert) { $cliArgs += "--revert" }
foreach ($dir in $Install) { $cliArgs += @("--install", $dir) }

& node @cliArgs
exit $LASTEXITCODE
