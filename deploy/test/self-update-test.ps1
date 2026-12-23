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

function Invoke-Update([string]$app) {
    # A task name that doesn't exist, so nothing real is ever restarted
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $app "deploy\self-update.ps1") -TaskName "DCSCC-Test-NoSuchTask" | Out-Null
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
    GitIn $work clone --quiet $origin $app
    GitIn $work clone --quiet $origin $other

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
    $lockDiff = (& git.exe -C $app status --porcelain -- package-lock.json)
    Check ([string]::IsNullOrWhiteSpace($lockDiff)) "package-lock.json rewritten by npm is put back"
    Check ((& git.exe -C $app rev-parse HEAD).Trim() -eq $before) "nothing was merged"
    $log = Get-Content (Join-Path $app "data\logs\self-update.log") -Raw
    Check ($log -match "restoring GitHub's copy") "the log says the lockfile was restored"

    # 3. No local edits, and an origin that says GitHub but holds a commit GitHub has never seen
    GitIn $app checkout --quiet -- CONTRIBUTING.md
    $gitHubUrl = "https://github.com/elibolton/dcs-command-center.git"
    GitIn $app config "url.$origin.insteadOf" $gitHubUrl
    GitIn $app remote set-url origin $gitHubUrl
    $s = Invoke-Update $app
    Check ($null -ne $s -and $s.state -eq "blocked" -and $s.message -match "Couldn't ask GitHub") "a version GitHub can't vouch for isn't installed (got: $($s.state), $($s.message))"
    Check ((& git.exe -C $app rev-parse HEAD).Trim() -eq $before) "nothing was merged then either"

    # Reading GitHub's answers
    . (Join-Path $repo "deploy\update-checks.ps1")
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
