# =============================================================================
# DCS Command Center — Windows Server 2025 Turnkey Installer
# Run in PowerShell as Administrator from the repository root:
#   .\deploy\install-windows.ps1
# =============================================================================
param(
    [int]$WebPort = 8080,
    [int]$UdpPort = 41234,
    [switch]$SkipService,
    [switch]$SkipHooks
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

Write-Host "=== DCS Command Center — Windows Server 2025 Installer ===" -ForegroundColor Cyan

# 1. Verify Node.js 22+/24+
$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodePath) {
    throw "Node.js 24+ is required. Install from https://nodejs.org/ and re-run."
}
Write-Host "Using Node: $nodePath ($(node -v))" -ForegroundColor Green

# 2. Install & Build
Write-Host "`n[1/5] Installing dependencies and building production bundle..." -ForegroundColor Yellow
# npm ci installs exactly what package-lock.json lists and leaves it unchanged (npm install rewrites it,
# which then looks like a local edit and stops automatic updates)
npm ci --no-audit --no-fund
npm run build

# 3. Bootstrap .env and servers.json if missing
Write-Host "`n[2/5] Checking configuration files..." -ForegroundColor Yellow
if (-not (Test-Path ".env")) {
    Copy-Item "deploy\.env.example" ".env"
    Write-Host "  Created .env from deploy\.env.example — edit tokens & ADMIN_PASSWORD before starting!" -ForegroundColor Magenta
}
if (-not (Test-Path "servers.json")) {
    Copy-Item "deploy\servers.example.json" "servers.json"
    Write-Host "  Created servers.json from deploy\servers.example.json — verify DCS_server.exe paths!" -ForegroundColor Magenta
}

# 4. Auto-install Lua hooks into all Saved Games\DCS* profiles
if (-not $SkipHooks) {
    Write-Host "`n[3/5] Installing DCS Lua Hooks into Saved Games\DCS* profiles..." -ForegroundColor Yellow
    $savedGames = Join-Path $env:USERPROFILE "Saved Games"
    $dcsDirs = Get-ChildItem -Path $savedGames -Directory -Filter "DCS*" -ErrorAction SilentlyContinue
    $cmdPort = 41235
    if (-not $dcsDirs) {
        Write-Host "  No Saved Games\DCS* folders found under $savedGames (copy dcs-hook\* manually)." -ForegroundColor DarkYellow
    } else {
        foreach ($dir in $dcsDirs) {
            $hooksDir = Join-Path $dir.FullName "Scripts\Hooks"
            New-Item -ItemType Directory -Force -Path $hooksDir | Out-Null
            Copy-Item "dcs-hook\dcs-moving-map-hook.lua" (Join-Path $hooksDir "dcs-moving-map-hook.lua") -Force

            $cfgTarget = Join-Path $hooksDir "dcs-moving-map-config.lua"
            if (-not (Test-Path $cfgTarget)) {
                $safeId = ($dir.Name -replace '[^a-zA-Z0-9_-]', '-').ToLower()
                $rawCfg = Get-Content "dcs-hook\dcs-moving-map-config.lua" -Raw
                $rawCfg = $rawCfg -replace 'serverId = "dcs-server-1"', "serverId = `"$safeId`""
                $rawCfg = $rawCfg -replace 'serverName = "DCS Server #1"', "serverName = `"$($dir.Name)`""
                $rawCfg = $rawCfg -replace 'commandPort = 41235', "commandPort = $cmdPort"
                Set-Content -Path $cfgTarget -Value $rawCfg -Encoding UTF8
                Write-Host "  Installed hook + new config for $($dir.Name) (serverId=$safeId, commandPort=$cmdPort)" -ForegroundColor Green
            } else {
                Write-Host "  Updated hook for $($dir.Name) (kept existing dcs-moving-map-config.lua)" -ForegroundColor Green
            }
            $cmdPort++
        }
    }
}

# 5. Windows Firewall rules
Write-Host "`n[4/5] Configuring Windows Firewall rules..." -ForegroundColor Yellow
if (-not (Get-NetFirewallRule -DisplayName "DCS Command Center Web UI" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "DCS Command Center Web UI" -Direction Inbound -Protocol TCP -LocalPort $WebPort -Action Allow | Out-Null
    Write-Host "  Opened TCP $WebPort (Web UI / WebSocket)" -ForegroundColor Green
}
# The DCS hook sends telemetry to 127.0.0.1, and loopback traffic is never filtered by Windows Firewall,
# so this port does NOT need to be reachable from the internet. Limit it to the local subnet only
# (for setups where DCS runs on another LAN machine). Existing installs are tightened in place.
if (-not (Get-NetFirewallRule -DisplayName "DCS Command Center UDP Ingest" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName "DCS Command Center UDP Ingest" -Direction Inbound -Protocol UDP -LocalPort $UdpPort -RemoteAddress LocalSubnet -Action Allow | Out-Null
    Write-Host "  Opened UDP $UdpPort (DCS Telemetry Ingest, local subnet only)" -ForegroundColor Green
} else {
    Set-NetFirewallRule -DisplayName "DCS Command Center UDP Ingest" -RemoteAddress LocalSubnet
    Write-Host "  Restricted existing UDP $UdpPort rule to local subnet only" -ForegroundColor Green
}

# 6. Register Auto-Starting Windows Task (survives reboots, restarts on failure)
if (-not $SkipService) {
    Write-Host "`n[5/5] Registering auto-start Windows Task 'DCSCommandCenter'..." -ForegroundColor Yellow
    $action = New-ScheduledTaskAction -Execute $nodePath -Argument "`"$RepoRoot\server\dist\index.js`"" -WorkingDirectory $RepoRoot
    # Starts when this user logs on, in their desktop session. DCS_server.exe needs a desktop: started from a
    # background (session 0) task it hangs at "Immediate load done" and never loads its mission or hooks.
    # For a server that starts by itself after a reboot, have Windows log this user on automatically
    # (Sysinternals Autologon, see docs/install.md).
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Days 3650)
    $principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Highest
    Register-ScheduledTask -TaskName "DCSCommandCenter" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
    Write-Host "  Registered Scheduled Task 'DCSCommandCenter'." -ForegroundColor Green
    Write-Host "  Start now with: Start-ScheduledTask -TaskName DCSCommandCenter" -ForegroundColor Cyan
    $autoLogon = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" -ErrorAction SilentlyContinue).AutoAdminLogon
    if ($autoLogon -ne "1") {
        Write-Host "  It starts when $env:USERNAME logs on. To start after a reboot with nobody there, turn on automatic" -ForegroundColor Magenta
        Write-Host "  logon with Sysinternals Autologon (https://learn.microsoft.com/sysinternals/downloads/autologon)." -ForegroundColor Magenta
    }
}

Write-Host "`nDone! Edit .env and servers.json, then run: Start-ScheduledTask -TaskName DCSCommandCenter" -ForegroundColor Green
