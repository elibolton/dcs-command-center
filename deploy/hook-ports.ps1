# Validate existing profiles and reserve every configured port before copying any hooks.
function Get-HookPortPlan($Directories, $Servers, [int]$IngestPort = 41234) {
    $used = @{}
    $plan = @{}
    $ids = @{}
    foreach ($server in $Servers) {
        if ($server.simulated) { continue }
        $name = $server.savedGamesName
        if ($server.savedGamesPath) { $name = Split-Path -Leaf $server.savedGamesPath }
        if (-not $name) { $name = $server.serverId }
        $port = [int]$server.commandPort
        if ($port -lt 1 -or $port -gt 65535 -or $port -eq $IngestPort -or $used.ContainsKey($port)) {
            throw "Invalid or duplicate command port $port in servers.json. Give each server its own port."
        }
        if ($plan.ContainsKey($name) -or $ids.ContainsKey($server.serverId) -or $server.serverId -notmatch '^[A-Za-z0-9._-]{1,64}$') {
            throw "Invalid or duplicate profile or server ID for $name in servers.json."
        }
        $used[$port] = $name
        $ids[$server.serverId] = $name
        $plan[$name] = @{ Id = $server.serverId; Port = $port }
    }
    foreach ($dir in $Directories) {
        $file = Join-Path $dir.FullName 'Scripts\Hooks\dcs-moving-map-config.lua'
        if (-not (Test-Path -LiteralPath $file)) { continue }
        $raw = Get-Content -LiteralPath $file -Raw -Encoding UTF8
        if ($raw -notmatch '(?m)^\s*commandPort\s*=\s*(\d+)\s*(?:,|--|$)') { throw "Check commandPort in $file" }
        $port = [int]$Matches[1]
        if ($raw -notmatch '(?m)^\s*serverId\s*=\s*["'']([^"'']+)["'']') { throw "Check serverId in $file" }
        $id = $Matches[1]
        $name = $dir.Name
        if ($id -notmatch '^[A-Za-z0-9._-]{1,64}$' -or $port -lt 1 -or $port -gt 65535 -or $port -eq $IngestPort -or
            ($used.ContainsKey($port) -and $used[$port] -ne $name) -or ($ids.ContainsKey($id) -and $ids[$id] -ne $name)) {
            throw "Invalid or duplicate command port $port or server ID $id in $file"
        }
        if ($plan[$name] -and ($plan[$name].Port -ne $port -or $plan[$name].Id -cne $id)) {
            throw "Match serverId and commandPort in servers.json and $file before continuing."
        }
        $used[$port] = $name
        $ids[$id] = $name
        $plan[$name] = @{ Id = $id; Port = $port }
    }
    $next = 41235
    foreach ($dir in $Directories) {
        if ($plan.ContainsKey($dir.Name)) { continue }
        while ($used.ContainsKey($next) -or $next -eq $IngestPort) { $next++ }
        if ($next -gt 65535) { throw 'No free command ports.' }
        $id = ($dir.Name -replace '[^a-zA-Z0-9_-]', '-').ToLowerInvariant()
        if ($id.Length -gt 64 -or $ids.ContainsKey($id)) { throw "Duplicate server ID $id. Configure unique IDs in servers.json." }
        $ids[$id] = $dir.Name
        $plan[$dir.Name] = @{ Id = $id; Port = $next }
        $next++
    }
    return $plan
}
