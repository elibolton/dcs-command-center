# =============================================================================
# DCS Command Center — Zero-Disruption Guided Setup Launcher (Windows Server 2025)
#
# SAFE FOR LIVE FOOTHOLD SERVERS:
#   * Does NOT modify any Saved Games\DCS* folders yet
#   * Does NOT touch Missions\Saves\, .miz files, or MissionScripting.lua
#   * Does NOT stop or restart any running DCS_server.exe processes
#   * Opens the visual 5-step Guided Setup Wizard in your browser
# =============================================================================
param(
    [int]$Port = 8080
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

Write-Host "=== DCS Command Center — Safe Guided Setup ===" -ForegroundColor Cyan

$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodePath) {
    throw "Node.js 24+ is required. Download from https://nodejs.org/ and re-run."
}
Write-Host "Node detected: $(node -v)" -ForegroundColor Green

if (-not (Test-Path "node_modules")) {
    Write-Host "`nInstalling dependencies..." -ForegroundColor Yellow
    npm install
}

if (-not (Test-Path "server\dist\index.js") -or -not (Test-Path "web\dist\index.html")) {
    Write-Host "`nBuilding production bundle..." -ForegroundColor Yellow
    npm run build
}

$env:PORT = "$Port"
$env:MOCK_DCS = "false"

$setupUrl = "http://127.0.0.1:$Port/?view=setup"
Write-Host "`nStarting Guided Setup Wizard at $setupUrl" -ForegroundColor Green
Write-Host "Your running DCS Foothold servers will NOT be modified or restarted." -ForegroundColor Cyan
Write-Host "Press Ctrl+C after finishing setup, then run: .\deploy\install-windows.ps1 -SkipHooks`n" -ForegroundColor DarkGray

# Open browser after short delay
Start-Job -ScriptBlock {
    param($u)
    Start-Sleep -Seconds 2
    Start-Process $u
} -ArgumentList $setupUrl | Out-Null

node server\dist\index.js
