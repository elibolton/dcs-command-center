# =============================================================================
# DCS Command Center - did this version pass its tests on GitHub?
#
# Functions used by deploy\self-update.ps1, so an update is installed only after GitHub Actions
# has tested that exact commit. Loading this file does nothing by itself.
# =============================================================================

# "owner/name" from a GitHub remote address, or $null when the remote is somewhere else
function Get-GitHubRepo([string]$remoteUrl) {
    if ($remoteUrl -match '^(?:https://(?:[^/@]+@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9._-]+)/([A-Za-z0-9._-]+?)(?:\.git)?/?$') {
        return "$($Matches[1])/$($Matches[2])"
    }
    return $null
}

# What GitHub's list of check runs says: passed, failed, pending, or none
function Get-CheckVerdict($response) {
    $runs = @($response.check_runs | Where-Object { $_ -and $_.app.slug -eq "github-actions" })
    if ($runs.Count -eq 0) { return "none" }
    $done = @($runs | Where-Object { $_.status -eq "completed" })
    if (@($done | Where-Object { @("success", "neutral", "skipped") -notcontains $_.conclusion }).Count -gt 0) { return "failed" }
    if ($done.Count -lt $runs.Count) { return "pending" }
    return "passed"
}

# The same for one commit, asked from GitHub. Also: private (GitHub won't say without signing in) or unknown
function Get-CommitVerdict([string]$repo, [string]$commit) {
    try {
        # Windows PowerShell may still start with older TLS versions, which GitHub refuses
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
        $url = "https://api.github.com/repos/$repo/commits/$commit/check-runs?per_page=100"
        $response = Invoke-RestMethod -Uri $url -UseBasicParsing -TimeoutSec 20 -Headers @{ Accept = "application/vnd.github+json" }
        return (Get-CheckVerdict $response)
    } catch {
        $code = 0
        if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
        if ($code -eq 404) { return "private" }
        return "unknown"
    }
}

# Guided Setup writes PORT='8090'. Only a missing setting should fall back to 8080.
function Get-CommandCenterHealthUrl([string]$Root) {
    $port = 8080
    $file = Join-Path $Root '.env'
    if (Test-Path -LiteralPath $file) {
        foreach ($line in (Get-Content -LiteralPath $file)) {
            if ($line -notmatch '^\s*PORT\s*=') { continue }
            if ($line -notmatch '^\s*PORT\s*=\s*(["'']?)(\d{1,5})\1\s*(?:#.*)?$') {
                throw 'Invalid PORT in .env'
            }
            $port = [int]$Matches[2]
            if ($port -lt 1 -or $port -gt 65535) { throw 'Invalid PORT in .env' }
        }
    }
    return "http://127.0.0.1:$port/api/health"
}

function Test-CommandCenterResponse($Response, [string]$Revision) {
    if ($Response.StatusCode -ne 200) { return $false }
    try {
        $body = $Response.Content | ConvertFrom-Json -ErrorAction Stop
        return ($Revision -match '^[0-9a-f]{40}$' -and $body.revision -ceq $Revision -and $body.ok -eq $true -and $null -ne $body.udpPort -and $null -ne $body.wsClients -and $null -ne $body.udpStats)
    } catch { return $false }
}
