# =============================================================================
# DCS Command Center — Safe Lua Hook Updater (Windows Server 2025)
# Updates ONLY dcs-moving-map-hook.lua in every Saved Games\DCS* profile that
# already has dcs-moving-map-config.lua installed.
# NEVER touches dcs-moving-map-config.lua, Foothold saves, .miz, or DCSServerBot.
# =============================================================================
$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SourceHook = Join-Path $RepoRoot "dcs-hook\dcs-moving-map-hook.lua"

if (-not (Test-Path $SourceHook)) {
    throw "Could not find $SourceHook"
}

$savedGames = Join-Path $env:USERPROFILE "Saved Games"
$dcsDirs = Get-ChildItem -Path $savedGames -Directory -Filter "DCS*" -ErrorAction SilentlyContinue
. (Join-Path $PSScriptRoot 'hook-ports.ps1')
$config = Join-Path $RepoRoot 'servers.json'
$servers = if (Test-Path $config) { Get-Content $config -Raw | ConvertFrom-Json }
$null = Get-HookPortPlan $dcsDirs $servers
$updated = 0

foreach ($dir in $dcsDirs) {
    $hooksDir = Join-Path $dir.FullName "Scripts\Hooks"
    $cfgPath = Join-Path $hooksDir "dcs-moving-map-config.lua"
    $hookDest = Join-Path $hooksDir "dcs-moving-map-hook.lua"
    if (Test-Path $cfgPath) {
        Copy-Item $SourceHook $hookDest -Force
        Write-Host "  Updated hook in $($dir.Name) (kept existing config)" -ForegroundColor Green
        $updated++
    }
}

if ($updated -eq 0) {
    Write-Host "No existing dcs-moving-map-config.lua installs found under $savedGames." -ForegroundColor Yellow
} else {
    Write-Host "`nUpdated $updated server(s). Reboot each server in Admin -> Servers to load the new hook." -ForegroundColor Cyan
}
