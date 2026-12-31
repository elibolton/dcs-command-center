# Disposable task with a long-lived child standing in for DCS.
$ErrorActionPreference = 'Stop'
$name = 'DCSCC-test-' + [guid]::NewGuid().ToString()
$root = Join-Path ([IO.Path]::GetTempPath()) $name
$script = "$root\deploy\restart-command-center.ps1"
$entryFile = "$root\server\dist\index.js"
try {
    New-Item -ItemType Directory -Force -Path "$root\deploy","$root\server\dist" | Out-Null
    Copy-Item "$PSScriptRoot\..\restart-command-center.ps1" $script
    @'
const fs = require('node:fs');
if (!fs.existsSync('child.pid')) {
  // Match DcsServerManager.startInternal, including the detached Windows process.
  const child = require('node:child_process').spawn(process.execPath, ['-e', "setInterval(()=>{if(require('fs').existsSync('cleanup'))process.exit(0)},200);setTimeout(()=>process.exit(0),90000)"], {detached:true,stdio:'ignore'});
  fs.writeFileSync('child.pid', String(child.pid));
}
fs.writeFileSync('parent.pid', String(process.pid));
setTimeout(()=>{},90000);
'@ | Set-Content -LiteralPath $entryFile -Encoding ASCII
    $action = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument "`"$entryFile`"" -WorkingDirectory $root
    Register-ScheduledTask -TaskName $name -Action $action -User 'SYSTEM' | Out-Null
    & $script -TaskName $name -Start
    Start-Sleep -Seconds 2
    $child = [int](Get-Content "$root\child.pid")
    $parent = [int](Get-Content "$root\parent.pid")
    & $script -TaskName $name -StopOnly
    Get-Process -Id $child | Out-Null
    & $script -TaskName $name -Start
    Start-Sleep -Seconds 2
    Get-Process -Id $child | Out-Null
    $next = [int](Get-Content "$root\parent.pid")
    if ($parent -eq $next) { throw 'Task did not resume' }
    & $script -TaskName $name -Start
    Get-Process -Id $next | Out-Null
    if ((Get-ScheduledTask -TaskName $name).Settings.MultipleInstances -eq 'Parallel') { throw 'Task settings not restored' }
} finally {
    # A detached child can outlive the scheduled task and lock its working directory.
    if (Test-Path $root) {
        New-Item -ItemType File -Path "$root\cleanup" -Force | Out-Null
        if (Test-Path "$root\child.pid") {
            Wait-Process -Id ([int](Get-Content "$root\child.pid")) -Timeout 10 -ErrorAction SilentlyContinue
        }
    }
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $name
        Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
    for ($i = 0; Test-Path $root; $i++) {
        try { Remove-Item $root -Recurse -Force }
        catch {
            if ($i -ge 10) { throw }
            Start-Sleep -Milliseconds 500
        }
    }
}
