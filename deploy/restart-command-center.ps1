# =============================================================================
# DCS Command Center - restart (or stop) it without touching the DCS servers
#
# The Command Center starts DCS servers from inside its scheduled task, and Stop-ScheduledTask can
# end every program a task started, DCS included: a mission in progress would stop. This stops only
# the Command Center's own node.exe, then starts the task again. Running DCS servers carry on, and
# the Command Center finds them again when it starts.
#
#   .\deploy\restart-command-center.ps1             restart it
#   .\deploy\restart-command-center.ps1 -StopOnly   stop it
#   .\deploy\restart-command-center.ps1 -Start      start only if stopped
#
# Used by deploy\self-update.ps1. Run as the user the task runs as, or as Administrator.
# =============================================================================
param(
    [switch]$Start,
    [switch]$StopOnly,
    [string]$TaskName = "DCSCommandCenter"
)

$ErrorActionPreference = 'Stop'
if ($Start -and $StopOnly) { throw 'Choose either -Start or -StopOnly.' }
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Entry = (Join-Path $RepoRoot "server\dist\index.js").ToLowerInvariant()

# The Command Center's node.exe: the one running this install's server\dist\index.js
function Get-AppProcesses {
    @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine.ToLowerInvariant().Contains($Entry) })
}

function Get-TaskState {
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($t) { return [string]$t.State }
    return ""
}

$procs = @(Get-AppProcesses)
if ($Start -and $procs.Count) {
    Write-Output 'Command Center is already running.'
    return
}
if ($procs.Count -eq 0) {
    Write-Output "The Command Center isn't running."
}
foreach ($p in $procs) {
    Write-Output "Stopping the Command Center (node.exe, PID $($p.ProcessId)). DCS servers keep running."
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
}

# Wait only for Node. DCS may keep the task alive.
for ($i = 0; $i -lt 20; $i++) {
    if (@(Get-AppProcesses).Count -eq 0) { break }
    Start-Sleep -Seconds 1
}
if (@(Get-AppProcesses).Count -gt 0) {
    throw "The Command Center's node.exe is still running after 20 seconds."
}

if ($StopOnly) { return }

if ((Get-TaskState) -eq "Running") {
    # Windows still counts the task as running, because DCS servers it started are still going. A plain
    # Start-ScheduledTask would be ignored, and Stop-ScheduledTask could stop those servers, so let this
    # one start run alongside, then put the setting back.
    Write-Output "The task still counts as running (its DCS servers are); starting a new Command Center alongside."
    $task = Get-ScheduledTask -TaskName $TaskName
    $previous = $task.Settings.MultipleInstances
    try {
        $task.Settings.MultipleInstances = "Parallel"
        $task | Set-ScheduledTask | Out-Null
        Start-ScheduledTask -TaskName $TaskName
        Start-Sleep -Seconds 3
    } finally {
        $task = Get-ScheduledTask -TaskName $TaskName
        $task.Settings.MultipleInstances = $previous
        $task | Set-ScheduledTask | Out-Null
    }
} else {
    Start-ScheduledTask -TaskName $TaskName
}
for ($i = 0; $i -lt 20; $i++) {
    if (@(Get-AppProcesses).Count) {
        Write-Output "Started the $TaskName task."
        return
    }
    Start-Sleep -Seconds 1
}
throw "Task $TaskName did not launch $Entry. Check Task Scheduler history and the logged-on account."
