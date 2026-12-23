# =============================================================================
# DCS Command Center - Self Updater (Windows Server 2025)
#
# Brings this install up to date with GitHub: fetch, fast-forward, install packages if the
# lockfile changed, build, restart the DCSCommandCenter task, then check that it answers.
# If the build fails or the new version doesn't start, it goes back to the version that was
# running, rebuilds it and starts that again.
#
# A new version is installed only once its tests have passed on GitHub.
#
# It never touches .env, servers.json, data\ (database, backups, logs) or anything in Saved Games.
# It refuses to run if files tracked by git were edited here, or if this copy has commits
# GitHub doesn't, so local work is never overwritten.
#
# Run by the "DCSCommandCenterUpdate" task (deploy\install-auto-update.ps1), by the admin
# console's "Update now" button, or by hand:  .\deploy\self-update.ps1
# -SkipTestCheck installs without waiting for, or asking about, GitHub's tests.
# Writes its result to data\update-status.json and its log to data\logs\self-update.log.
# =============================================================================
param(
    [string]$Branch = "main",
    [string]$TaskName = "DCSCommandCenter",
    [switch]$SkipTestCheck
)

$ErrorActionPreference = "Continue"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot
. (Join-Path $PSScriptRoot "update-checks.ps1")

$DataDir = Join-Path $RepoRoot "data"
$LogDir = Join-Path $DataDir "logs"
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$StatusPath = Join-Path $DataDir "update-status.json"
$LogPath = Join-Path $LogDir "self-update.log"
$LockPath = Join-Path $DataDir "self-update.lock"

# Keep the log to the last ~2000 lines
if ((Test-Path $LogPath) -and ((Get-Item $LogPath).Length -gt 1MB)) {
    Get-Content $LogPath -Tail 2000 | Set-Content "$LogPath.tmp"
    Move-Item "$LogPath.tmp" $LogPath -Force
}

function Log([string]$msg) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $msg"
    Add-Content -Path $LogPath -Value $line
    Write-Host $line
}

function Write-Status([string]$state, [string]$message, [string]$from = "", [string]$to = "") {
    $obj = [ordered]@{
        state   = $state
        message = $message
        at      = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        from    = $from
        to      = $to
    }
    # UTF-8 without a byte-order mark, so the server can read it as JSON
    [IO.File]::WriteAllText($StatusPath, ($obj | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
}

# Runs a command, logs its output, and returns $true when it exits 0
function Run([string]$exe, [string[]]$cmdArgs) {
    Log "> $exe $($cmdArgs -join ' ')"
    $out = & $exe @cmdArgs 2>&1
    foreach ($l in $out) { Add-Content -Path $LogPath -Value "    $l" }
    return ($LASTEXITCODE -eq 0)
}

# Not named "Git": PowerShell runs a function before a program of the same name (case doesn't
# matter), so a function called Git would call itself instead of git.exe, forever.
function Get-GitText([string[]]$cmdArgs) {
    $out = & git.exe @cmdArgs 2>$null
    if ($LASTEXITCODE -ne 0) { return $null }
    return ($out -join "`n").Trim()
}

function Get-Port {
    $envFile = Join-Path $RepoRoot ".env"
    if (Test-Path $envFile) {
        $m = Select-String -Path $envFile -Pattern '^\s*PORT\s*=\s*(\d+)' | Select-Object -First 1
        if ($m) { return [int]$m.Matches[0].Groups[1].Value }
    }
    return 8080
}

function Test-Healthy {
    $url = "http://127.0.0.1:$(Get-Port)/api/health"
    for ($i = 0; $i -lt 24; $i++) {
        Start-Sleep -Seconds 5
        try {
            $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
            if ($r.StatusCode -eq 200) { return $true }
        } catch { }
    }
    return $false
}

# Stops only the Command Center's node.exe, never the whole task: Stop-ScheduledTask could also end the
# DCS servers it started, and with them any mission in progress
function Restart-App {
    Log "Restarting the Command Center (DCS servers keep running)"
    $out = & (Join-Path $PSScriptRoot "restart-command-center.ps1") -TaskName $TaskName *>&1
    foreach ($l in $out) { Add-Content -Path $LogPath -Value "    $l" }
}

function Build([bool]$installPackages) {
    if ($installPackages -and -not (Run "npm" @("ci", "--no-audit", "--no-fund"))) { return $false }
    return (Run "npm" @("run", "build"))
}

# --- One run at a time ---------------------------------------------------------
if (Test-Path $LockPath) {
    $age = (Get-Date) - (Get-Item $LockPath).LastWriteTime
    if ($age.TotalMinutes -lt 30) {
        Log "Another update is already running; skipping."
        exit 0
    }
}
Set-Content -Path $LockPath -Value $PID

$forcePackages = $false
try {
    Log "=== Checking for updates ($Branch) ==="
    Write-Status "checking" "Checking GitHub for a new version"

    if (-not (Run "git.exe" @("fetch", "--quiet", "origin", $Branch))) {
        Write-Status "failed" "Couldn't reach GitHub (git fetch failed). See data\logs\self-update.log."
        exit 1
    }

    $old = Get-GitText @("rev-parse", "HEAD")
    $new = Get-GitText @("rev-parse", "origin/$Branch")
    if (-not $old -or -not $new) {
        Write-Status "failed" "Couldn't read the installed or the GitHub version. See data\logs\self-update.log."
        exit 1
    }
    $oldShort = $old.Substring(0, 7)
    $newShort = $new.Substring(0, 7)

    if ($old -eq $new) {
        Log "Already up to date ($oldShort)."
        Write-Status "up_to_date" "Up to date" $oldShort $oldShort
        exit 0
    }

    # "npm install" rewrites package-lock.json by itself (older installers ran it). That isn't anyone's
    # work, and the update reinstalls from GitHub's copy, so put it back instead of refusing to update.
    if (Get-GitText @("status", "--porcelain", "--", "package-lock.json")) {
        Log "package-lock.json was rewritten by npm on this machine; restoring GitHub's copy."
        Run "git.exe" @("checkout", "--", "package-lock.json") | Out-Null
        $forcePackages = $true
    }

    $dirty = Get-GitText @("status", "--porcelain", "--untracked-files=no")
    if ($dirty) {
        Log "Files tracked by git were changed on this machine; not updating:`n$dirty"
        Write-Status "blocked" "Files in the install folder were edited by hand, so it wasn't updated. Run 'git status' in C:\dcs-command-center." $oldShort $newShort
        exit 1
    }
    $ahead = Get-GitText @("rev-list", "--count", "origin/$Branch..HEAD")
    if ($ahead -and [int]$ahead -gt 0) {
        Log "This copy has $ahead commit(s) GitHub doesn't; not updating."
        Write-Status "blocked" "This copy has commits that aren't on GitHub, so it wasn't updated." $oldShort $newShort
        exit 1
    }

    # Only versions that passed their tests. "Update now" right after a push waits up to 5 minutes for them.
    $repo = Get-GitHubRepo (Get-GitText @("config", "--get", "remote.origin.url"))
    if ($SkipTestCheck) {
        Log "Not checking GitHub's tests (-SkipTestCheck)."
    } elseif (-not $repo) {
        Log "Updates here don't come from GitHub, so there are no test results to check."
    } else {
        $verdict = "unknown"
        for ($i = 0; $i -lt 11; $i++) {
            if ($i -gt 0) { Start-Sleep -Seconds 30 }
            $verdict = Get-CommitVerdict $repo $new
            Log "GitHub's tests for ${newShort}: $verdict"
            if ($verdict -eq "none") {
                # Just pushed: they haven't started yet. Older: this copy of the project doesn't run them.
                $commitTime = Get-GitText @("show", "-s", "--format=%ct", $new)
                $age = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - [long]$commitTime
                if ($age -gt 3600) { break }
            } elseif ($verdict -ne "pending") { break }
            Write-Status "checking" "Waiting for $newShort to pass its tests on GitHub" $oldShort $newShort
        }
        if ($verdict -eq "failed") {
            Write-Status "blocked" "Version $newShort didn't pass its tests on GitHub, so it wasn't installed. $oldShort is still running." $oldShort $newShort
            exit 1
        }
        if ($verdict -eq "unknown") {
            Write-Status "blocked" "Couldn't ask GitHub whether $newShort passed its tests, so it wasn't installed. Try again later." $oldShort $newShort
            exit 1
        }
        if ($verdict -eq "pending" -or ($verdict -eq "none" -and $age -le 3600)) {
            Write-Status "blocked" "Version $newShort is still being tested on GitHub. Try again in a few minutes." $oldShort $newShort
            exit 1
        }
    }

    $count = Get-GitText @("rev-list", "--count", "HEAD..origin/$Branch")
    Log "Updating $oldShort -> $newShort ($count new commit(s))"
    Write-Status "updating" "Installing $count update(s)" $oldShort $newShort

    $lockChanged = $forcePackages -or [bool](Get-GitText @("diff", "--name-only", $old, $new, "--", "package-lock.json"))
    if (-not (Run "git.exe" @("merge", "--ff-only", "--quiet", "origin/$Branch"))) {
        Write-Status "failed" "git couldn't apply the update. Nothing was changed." $oldShort $newShort
        exit 1
    }

    $ok = Build $lockChanged
    if ($ok) {
        Restart-App
        $ok = Test-Healthy
        if (-not $ok) { Log "The new version didn't answer on /api/health within 2 minutes." }
    } else {
        Log "The build failed."
    }

    if ($ok) {
        Log "Updated to $newShort."
        Write-Status "updated" "Updated $oldShort -> $newShort ($count commit(s))" $oldShort $newShort
        exit 0
    }

    # --- Roll back ----------------------------------------------------------------
    Log "Rolling back to $oldShort"
    Run "git.exe" @("reset", "--hard", "--quiet", $old) | Out-Null
    $rebuilt = Build $lockChanged
    Restart-App
    if ($rebuilt -and (Test-Healthy)) {
        Write-Status "failed" "Version $newShort didn't build or start, so $oldShort is still running. See data\logs\self-update.log." $oldShort $newShort
    } else {
        Write-Status "failed" "Version $newShort failed and $oldShort didn't come back cleanly either. Check data\logs\self-update.log on the VM." $oldShort $newShort
    }
    exit 1
}
finally {
    Remove-Item $LockPath -Force -ErrorAction SilentlyContinue
}
