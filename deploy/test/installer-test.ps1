# Real installer and compiled config writer in a disposable profile. No machine firewall changes.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$original = $env:USERPROFILE
$rules = @{}
function npm.cmd { $global:LASTEXITCODE = if ($args[0] -eq $failStep) { 1 } else { 0 } }
function Get-NetFirewallRule($DisplayName) { return $rules[$DisplayName] }
function New-NetFirewallRule($DisplayName, $LocalPort) {
    if ($rules[$DisplayName]) { throw 'Duplicate rule' }
    $rules[$DisplayName] = $LocalPort
}
function Set-NetFirewallRule($DisplayName, $LocalPort) { $rules[$DisplayName] = $LocalPort }
Push-Location
try {
    $env:USERPROFILE = $root
    foreach ($dir in 'deploy','server','dcs-hook','Saved Games\DCS.A','Saved Games\DCS.B') {
        New-Item -ItemType Directory -Force -Path (Join-Path $root $dir) | Out-Null
    }
    foreach ($file in 'install-windows.ps1','hook-ports.ps1','configure-install.mjs','.env.example','servers.example.json') {
        Copy-Item "$repo\deploy\$file" "$root\deploy"
    }
    Copy-Item "$repo\server\dist" "$root\server" -Recurse
    Copy-Item "$repo\server\package.json" "$root\server"
    Copy-Item "$repo\dcs-hook\dcs-moving-map-hook.lua" "$root\dcs-hook"
    $installer = "$root\deploy\install-windows.ps1"
    foreach ($failStep in 'ci','run') {
        $stopped = $false
        try { & $installer -SkipService } catch { $stopped = $_.Exception.Message -like '*Installation stopped*' }
        if (-not $stopped -or $rules.Count -or (Test-Path "$root\.env")) { throw "Continued after failed $failStep" }
    }
    $failStep = ''
    & $installer -SkipService -WebPort 8091 -UdpPort 41300
    $first = Get-Content "$root\.env" -Raw
    if ($first -notmatch "INGEST_TOKEN='([a-f0-9]{40})'") { throw 'Missing generated token' }
    $token = $Matches[1]
    & $installer -SkipService
    if ((Get-Content "$root\.env" -Raw) -cne $first) { throw 'Rerun changed settings' }
    & $installer -SkipService -WebPort 8092 -UdpPort 41301
    if ($rules['DCS Command Center Web UI'] -ne 8092 -or $rules['DCS Command Center UDP Ingest'] -ne 41301) {
        throw 'Firewall ports were not updated'
    }
    foreach ($name in 'A','B') {
        $file = Join-Path $root "Saved Games\DCS.$name\Scripts\Hooks\dcs-moving-map-config.lua"
        if ([IO.File]::ReadAllBytes($file)[0] -eq 239 -or (Get-Content $file -Raw) -notmatch $token) { throw 'BOM or token mismatch' }
        if ($env:RUNNER_TEMP) { Copy-Item $file "$env:RUNNER_TEMP\fixture-$name.lua" }
    }
} finally {
    Pop-Location
    $env:USERPROFILE = $original
    if (Test-Path $root) { Remove-Item $root -Recurse -Force }
}
