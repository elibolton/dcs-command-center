# =============================================================================
# DCS Command Center — Windows Server 2025 Turnkey Installer
# Run in PowerShell as Administrator from the repository root:
#   .\deploy\install-windows.ps1
# =============================================================================
param(
    [ValidateRange(1,65535)][int]$WebPort,
    [ValidateRange(1,65535)][int]$UdpPort,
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
npm.cmd ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. Installation stopped before configuration.' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed. Installation stopped before configuration.' }

# 3. Bootstrap .env and servers.json if missing
Write-Host "`n[2/5] Checking configuration files..." -ForegroundColor Yellow
$webArg = if ($PSBoundParameters.ContainsKey('WebPort')) { "$WebPort" } else { 'default' }
$udpArg = if ($PSBoundParameters.ContainsKey('UdpPort')) { "$UdpPort" } else { 'default' }
$ports = & $nodePath (Join-Path $PSScriptRoot 'configure-install.mjs') $webArg $udpArg
if ($LASTEXITCODE -ne 0) { throw 'Check .env before continuing.' }
$ports = $ports | ConvertFrom-Json
$WebPort = $ports.web
$UdpPort = $ports.udp
$profiles = @()
if (-not $SkipHooks) {
    $savedGames = Join-Path $env:USERPROFILE "Saved Games"
    $dcsDirs = Get-ChildItem -Path $savedGames -Directory -Filter "DCS*" -ErrorAction SilentlyContinue
    . (Join-Path $PSScriptRoot 'hook-ports.ps1')
    $serversFile = if (Test-Path 'servers.json') { 'servers.json' } else { 'deploy\servers.example.json' }
    $servers = Get-Content $serversFile -Encoding UTF8 -Raw | ConvertFrom-Json
    $plan = Get-HookPortPlan $dcsDirs $servers $UdpPort
    foreach ($dir in $dcsDirs) {
        $hooks = Join-Path $dir.FullName 'Scripts\Hooks'
        New-Item -ItemType Directory -Force -Path $hooks | Out-Null
        $profiles += @{
            path = Join-Path $hooks 'dcs-moving-map-config.lua'
            serverName = $dir.Name
            serverId = $plan[$dir.Name].Id
            commandPort = $plan[$dir.Name].Port
        }
    }
}
$planFile = [IO.Path]::GetTempFileName()
try {
    [IO.File]::WriteAllText($planFile, (ConvertTo-Json -InputObject $profiles -Compress), [Text.UTF8Encoding]::new($false))
    & $nodePath (Join-Path $PSScriptRoot 'configure-install.mjs') $webArg $udpArg $planFile | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to synchronize .env and hook configs. See the error above.' }
} finally {
    Remove-Item -LiteralPath $planFile -Force
}
if (-not (Test-Path 'servers.json')) { Copy-Item 'deploy\servers.example.json' 'servers.json' }
foreach ($profile in $profiles) {
    Copy-Item 'dcs-hook\dcs-moving-map-hook.lua' (Split-Path -Parent $profile.path) -Force
    Write-Host "Installed $($profile.serverId) on command port $($profile.commandPort)"
}
if ($SkipHooks) { Write-Host 'Hooks skipped. Check that each hook matches INGEST_TOKEN and UDP_PORT in .env.' }

function Set-InstallFirewallRule($Name, $Protocol, $Port, $Remote) {
    $options = @{
        DisplayName = $Name
        Direction = 'Inbound'
        Protocol = $Protocol
        LocalPort = $Port
        Action = 'Allow'
        Enabled = 'True'
    }
    if ($Remote) { $options.RemoteAddress = $Remote }
    if (Get-NetFirewallRule -DisplayName $Name -ErrorAction SilentlyContinue) {
        Set-NetFirewallRule @options | Out-Null
    } else {
        New-NetFirewallRule @options | Out-Null
    }
}
Set-InstallFirewallRule 'DCS Command Center Web UI' TCP $WebPort
Set-InstallFirewallRule 'DCS Command Center UDP Ingest' UDP $UdpPort LocalSubnet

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
    Write-Host "  Start now with: .\deploy\restart-command-center.ps1 -Start" -ForegroundColor Cyan
    $autoLogon = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" -ErrorAction SilentlyContinue).AutoAdminLogon
    if ($autoLogon -ne "1") {
        Write-Host "  It starts when $env:USERNAME logs on. To start after a reboot with nobody there, turn on automatic" -ForegroundColor Magenta
        Write-Host "  logon with Sysinternals Autologon (https://learn.microsoft.com/sysinternals/downloads/autologon)." -ForegroundColor Magenta
    }
}

Write-Host "`nDone! Edit .env and servers.json, then run: .\deploy\restart-command-center.ps1 -Start" -ForegroundColor Green
