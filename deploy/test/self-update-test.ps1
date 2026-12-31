# Runs deploy\self-update.ps1 for real (Windows PowerShell, real git) against a throwaway copy of
# this repository, on the paths that don't build or restart anything:
#   1. already up to date     -> state "up_to_date"
#   2. behind, with a file edited by hand and package-lock.json rewritten by npm
#                             -> lockfile restored, state "blocked", nothing merged
#   3. behind, but GitHub can't vouch for the new commit -> state "blocked", nothing merged
# and checks how GitHub's test results are read.
# Used by CI on Windows:  powershell -NoProfile -ExecutionPolicy Bypass -File deploy\test\self-update-test.ps1
$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$work = Join-Path ([IO.Path]::GetTempPath()) ("selfupdate-" + [Guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Path $work | Out-Null
$failed = 0

function Check([bool]$ok, [string]$what) {
    if ($ok) { Write-Host "ok   $what" } else { Write-Host "FAIL $what" -ForegroundColor Red; $script:failed++ }
}

# Keep real git. Stub health, build and task boundaries in the child PowerShell process.
$driver = Join-Path $work 'driver.ps1'
@'
param($app, $running, $mode)
function Invoke-RestMethod { throw 'Offline test' }
function Invoke-WebRequest {
    if (-not $global:liveRevision) { throw 'No response' }
    return @{ StatusCode = 200; Content = (@{ ok = $true; revision = $global:liveRevision; udpPort = 41234; wsClients = 0; udpStats = @{} } | ConvertTo-Json) }
}
function npm {
    if ($args[0] -eq 'run') {
        [IO.File]::WriteAllText((Join-Path $app 'server\dist\revision.txt'), (& git.exe rev-parse HEAD).Trim())
    }
    $global:LASTEXITCODE = 0
}
function Start-Sleep {}
function Get-ScheduledTask {}
function Get-CimInstance {
    if ($global:started) { return @{ CommandLine = (Join-Path $app 'server\dist\index.js'); ProcessId = 123 } }
}
function Stop-Process { $global:started = $false }
function Start-ScheduledTask {
    $global:started = $true
    $head = (& git.exe rev-parse HEAD).Trim()
    if ($mode -eq 'fail' -and $head -ne $running) { $global:liveRevision = '' }
    else { $global:liveRevision = $head }
}
$global:liveRevision = $running
& (Join-Path $app 'deploy\self-update.ps1') -TaskName 'DCSCC-Test-NoSuchTask'
'@ | Set-Content -LiteralPath $driver

function Invoke-Update([string]$app, [string]$mode = 'normal') {
    $runtime = (Get-Process -Id $PID).Path
    & $runtime -NoProfile -ExecutionPolicy Bypass -File $driver $app $before $mode | Out-Null
    $statusFile = Join-Path $app "data\update-status.json"
    if (-not (Test-Path $statusFile)) { return $null }
    return (Get-Content $statusFile -Raw | ConvertFrom-Json)
}

function GitIn([string]$dir) {
    $gitArgs = $args
    # git reports progress on stderr, which "Stop" would turn into an error
    $ErrorActionPreference = "Continue"
    & git.exe -C $dir -c user.name=ci -c user.email=ci@example.invalid @gitArgs 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "git $($gitArgs -join ' ') failed in $dir" }
}

try {
    $origin = Join-Path $work "origin.git"
    $app = Join-Path $work "app"
    $other = Join-Path $work "other"
    GitIn $work clone --quiet --bare $repo $origin
    GitIn $origin update-ref refs/heads/main HEAD
    GitIn $origin symbolic-ref HEAD refs/heads/main
    GitIn $work clone --quiet $origin $app
    GitIn $work clone --quiet $origin $other

    $before = (& git.exe -C $app rev-parse HEAD).Trim()
    New-Item -ItemType Directory -Force -Path "$app\server\dist" | Out-Null
    [IO.File]::WriteAllText((Join-Path $app 'server\dist\revision.txt'), $before)
    # 1. Up to date
    $s = Invoke-Update $app
    Check ($null -ne $s -and $s.state -eq "up_to_date") "an install that is up to date says so (got: $($s.state))"
    Check (-not (Test-Path (Join-Path $app "data\self-update.lock"))) "the lock file is removed afterwards"

    # 2. A new commit on "GitHub", and local edits on the install
    Add-Content -Path (Join-Path $other "README.md") -Value "`nnew line"
    GitIn $other commit --quiet --all --message "upstream change"
    GitIn $other push --quiet origin HEAD
    $before = (& git.exe -C $app rev-parse HEAD).Trim()
    Add-Content -Path (Join-Path $app "package-lock.json") -Value " "
    Add-Content -Path (Join-Path $app "CONTRIBUTING.md") -Value "local edit"

    $s = Invoke-Update $app
    Check ($null -ne $s -and $s.state -eq "blocked") "a hand-edited file blocks the update (got: $($s.state))"
    $lockDiff = (& git.exe -C $app status --porcelain "--" package-lock.json)
    Check ([string]::IsNullOrWhiteSpace($lockDiff)) "package-lock.json rewritten by npm is put back"
    Check ((& git.exe -C $app rev-parse HEAD).Trim() -eq $before) "nothing was merged"
    $log = Get-Content (Join-Path $app "data\logs\self-update.log") -Raw
    Check ($log -match "restoring GitHub's copy") "the log says the lockfile was restored"

    # 3. No local edits, and an origin that says GitHub but holds a commit GitHub has never seen
    GitIn $app checkout --quiet "--" CONTRIBUTING.md
    $gitHubUrl = "https://github.com/elibolton/dcs-command-center.git"
    GitIn $app config "url.$origin.insteadOf" $gitHubUrl
    GitIn $app remote set-url origin $gitHubUrl
    $s = Invoke-Update $app
    Check ($null -ne $s -and $s.state -eq "blocked" -and $s.message -match "Couldn't ask GitHub") "a version GitHub can't vouch for isn't installed (got: $($s.state), $($s.message))"
    Check ((& git.exe -C $app rev-parse HEAD).Trim() -eq $before) "nothing was merged then either"

    GitIn $app remote set-url origin $origin
    GitIn $app fetch origin
    GitIn $app merge --ff-only origin/main
    $target = (& git.exe -C $app rev-parse HEAD).Trim()
    # Simulate reboot after fast-forward. The old process answers, then startup fails.
    Remove-Item (Join-Path $app 'server\dist\revision.txt')
    $s = Invoke-Update $app 'fail'
    Check ($s.state -eq 'failed' -and $s.message -match 'Verified rollback') 'failed startup rolls back and probes the old revision'
    Check ((& git.exe -C $app rev-parse HEAD).Trim() -eq $before) 'returned to last verified commit'
    GitIn $app merge --ff-only origin/main
    [IO.File]::WriteAllText((Join-Path $app 'server\dist\revision.txt'), $target)
    $s = Invoke-Update $app
    Check ($s.state -eq 'updated') 'stale process triggers repair even when HEAD matches origin'
    Check ((Get-Content (Join-Path $app 'data\last-healthy.txt')) -eq $target) 'records healthy target'

    # Reading GitHub's answers
    . (Join-Path $repo "deploy\update-checks.ps1")
    $envPath = Join-Path $work '.env'
    Check ((Get-CommandCenterHealthUrl $work) -eq 'http://127.0.0.1:8080/api/health') 'default port'
    foreach ($setting in @("PORT='8090'", 'PORT="8090"', 'PORT=8090', " PORT = '8090' # setup")) {
        Set-Content -LiteralPath $envPath -Value $setting
        Check ((Get-CommandCenterHealthUrl $work) -eq 'http://127.0.0.1:8090/api/health') "custom port $setting"
    }
    $otherService = @{ StatusCode = 200; Content = '{"ok":true}' }
    Check (-not (Test-CommandCenterResponse $otherService $before)) 'unrelated service on 8080 is not a healthy Command Center'
    $healthy = @{ StatusCode = 200; Content = '{"ok":true,"udpPort":41234,"wsClients":0,"udpStats":{}}' }
    Check (-not (Test-CommandCenterResponse $healthy $before)) 'rejects missing revision'
    $healthy.Content = $healthy.Content.Replace('"ok"', ('"revision":"' + $before + '","ok"'))
    Check (Test-CommandCenterResponse $healthy $before) 'Command Center health response'
    Check (-not (Test-CommandCenterResponse $healthy $target)) 'rejects stale revision'

    function Runs([string[]]$results, [string]$app = "github-actions") {
        $list = @($results | ForEach-Object {
            $done = $_ -ne "in_progress"
            @{ app = @{ slug = $app }; status = $(if ($done) { "completed" } else { $_ }); conclusion = $(if ($done) { $_ } else { $null }) }
        })
        return (@{ total_count = $list.Count; check_runs = $list } | ConvertTo-Json -Depth 5 | ConvertFrom-Json)
    }
    Check ((Get-CheckVerdict (Runs @("success", "success"))) -eq "passed") "all passed"
    Check ((Get-CheckVerdict (Runs @("success"))) -eq "passed") "a single run passed"
    Check ((Get-CheckVerdict (Runs @("success", "failure"))) -eq "failed") "one failed"
    Check ((Get-CheckVerdict (Runs @("cancelled"))) -eq "failed") "cancelled counts as not passed"
    Check ((Get-CheckVerdict (Runs @("success", "in_progress"))) -eq "pending") "one still running"
    Check ((Get-CheckVerdict (Runs @("failure") "some-other-app")) -eq "none") "other apps' checks don't count"
    Check ((Get-CheckVerdict ('{"total_count":0,"check_runs":[]}' | ConvertFrom-Json)) -eq "none") "no runs"
    Check ((Get-GitHubRepo $gitHubUrl) -eq "elibolton/dcs-command-center") "https address"
    Check ((Get-GitHubRepo "git@github.com:a/b.c.git") -eq "a/b.c") "ssh address"
    Check ($null -eq (Get-GitHubRepo "https://github.com.example.net/a/b")) "a look-alike address isn't GitHub"
    Check ($null -eq (Get-GitHubRepo $origin)) "a local folder isn't GitHub"
}
finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

if ($failed -gt 0) { Write-Host "$failed check(s) failed" -ForegroundColor Red; exit 1 }
Write-Host "All self-update checks passed" -ForegroundColor Green
exit 0
