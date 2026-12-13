# =============================================================================
# DCS Command Center - turn on automatic updates (Windows Server 2025)
#
# Registers the "DCSCommandCenterUpdate" task, which runs deploy\self-update.ps1 every day at
# -At (default 05:00, VM local time). The admin console's "Update now" button starts the same task.
#   .\deploy\install-auto-update.ps1              # daily at 05:00
#   .\deploy\install-auto-update.ps1 -At 04:30
#   .\deploy\install-auto-update.ps1 -ManualOnly  # no daily run; only "Update now" in the admin console
#   .\deploy\install-auto-update.ps1 -Remove      # turn it off
# Run in PowerShell as Administrator, as the same Windows user that runs DCSCommandCenter.
# =============================================================================
param(
    [string]$At = "05:00",
    [switch]$ManualOnly,
    [switch]$Remove
)
$ErrorActionPreference = "Stop"
$TaskName = "DCSCommandCenterUpdate"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

if ($Remove) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Automatic updates are off." -ForegroundColor Yellow
    exit 0
}

$script = Join-Path $RepoRoot "deploy\self-update.ps1"
$action = New-ScheduledTaskAction -Execute "powershell.exe" `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory $RepoRoot
# Runs whether or not anyone is logged on (S4U, no stored password), like DCSCommandCenter. Otherwise the daily
# run is skipped on a server nobody is logged in to.
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)

if ($ManualOnly) {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Settings $settings `
        -Principal $principal -Force | Out-Null
    Write-Host "Registered '$TaskName' for 'Update now' in the admin console (no daily run)." -ForegroundColor Green
} else {
    $trigger = New-ScheduledTaskTrigger -Daily -At $At
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
        -Principal $principal -Force | Out-Null
    Write-Host "Automatic updates are on: every day at $At, and 'Update now' in the admin console." -ForegroundColor Green
}
Write-Host "Log: $RepoRoot\data\logs\self-update.log" -ForegroundColor Cyan
