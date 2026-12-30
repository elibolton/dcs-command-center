# =============================================================================
# DCS Command Center - Guided Setup launcher (Windows Server 2025)
#
# Opens the Guided Setup in your browser. Safe on live servers: it does not stop or restart DCS, and does
# not change missions, campaign saves, MissionScripting.lua or other hooks. Setup itself only adds the two
# map hook files to each server's Scripts\Hooks folder and writes the Command Center's .env / servers.json.
#
#   .\deploy\start-guided-setup.ps1            # first install, or re-run Setup later
#   .\deploy\start-guided-setup.ps1 -Port 8090 # if 8080 is taken
# =============================================================================
param(
    [int]$Port = 0
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

Write-Host "=== DCS Command Center - Guided Setup ===" -ForegroundColor Cyan

# The port: -Port, else PORT in an existing .env, else 8080
if ($Port -eq 0) {
    $Port = 8080
    if (Test-Path ".env") {
        $m = Select-String -Path ".env" -Pattern "^\s*PORT\s*=\s*['""]?(\d+)" | Select-Object -First 1
        if ($m) { $Port = [int]$m.Matches[0].Groups[1].Value }
    }
}
$setupUrl = "http://127.0.0.1:$Port/?view=setup"

# Already running as the DCSCommandCenter service? Then Setup is just a page in it.
$task = Get-ScheduledTask -TaskName "DCSCommandCenter" -ErrorAction SilentlyContinue
if ($task -and $task.State -eq "Running") {
    # Task Scheduler can still see DCS children after the relay has stopped.
    & (Join-Path $PSScriptRoot 'restart-command-center.ps1') -Start
    Write-Host "Opening Setup in the installed Command Center." -ForegroundColor Green
    Write-Host "Sign in with your admin password when asked." -ForegroundColor DarkGray
    Start-Process $setupUrl
    exit 0
}

# Node.js 24 or newer
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw "Node.js 24 or newer is needed. Install the LTS version from https://nodejs.org/ and run this again."
}
$nodeVersion = (node -v).TrimStart("v")
if ([int]($nodeVersion.Split(".")[0]) -lt 24) {
    throw "Node.js $nodeVersion is too old: version 24 or newer is needed. Install the LTS version from https://nodejs.org/."
}
Write-Host "Node.js $nodeVersion" -ForegroundColor Green

if (-not (Test-Path "node_modules")) {
    Write-Host "`nInstalling packages (first run only)..." -ForegroundColor Yellow
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "Installing packages failed (see above)." }
}

# Always build, so a 'git pull' since the last build is included
Write-Host "`nBuilding..." -ForegroundColor Yellow
npm run build
if ($LASTEXITCODE -ne 0) { throw "The build failed (see above)." }

$env:PORT = "$Port"
$env:MOCK_DCS = "false"

Write-Host "`nSetup opens in your browser: $setupUrl" -ForegroundColor Green
Write-Host "First time? It asks for a one-time setup code: look for 'setup code' in the lines below." -ForegroundColor Cyan
Write-Host "When Setup is done, press Ctrl+C here and follow the 'Next steps' it shows.`n" -ForegroundColor DarkGray

# Open the browser once the server has had a moment to start
Start-Job -ScriptBlock {
    param($u)
    Start-Sleep -Seconds 3
    Start-Process $u
} -ArgumentList $setupUrl | Out-Null

node server\dist\index.js
