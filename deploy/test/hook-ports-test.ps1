$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\hook-ports.ps1')
$root = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
try {
    $dirs = foreach ($name in 'DCS.New', 'DCS.Existing') {
        $path = Join-Path $root $name
        New-Item -ItemType Directory -Force -Path (Join-Path $path 'Scripts\Hooks') | Out-Null
        Get-Item $path
    }
    $cfg = Join-Path $dirs[1].FullName 'Scripts\Hooks\dcs-moving-map-config.lua'
    Set-Content $cfg @('serverId = "existing",', 'commandPort      = 41235,')
    $plan = Get-HookPortPlan $dirs @()
    if ($plan['DCS.New'].Port -ne 41236) { throw 'Existing port reused' }
    $managed = @{ serverId = 'new'; savedGamesName = 'DCS.New'; commandPort = 41300 }
    $plan = Get-HookPortPlan $dirs @($managed)
    if ($plan['DCS.New'].Port -ne 41300 -or $plan['DCS.New'].Id -ne 'new') { throw 'Configured target lost' }
    $managed.commandPort = 41235
    $rejected = $false
    try { Get-HookPortPlan $dirs @($managed) | Out-Null } catch { $rejected = $_.Exception.Message -like '*duplicate*' }
    if (-not $rejected) { throw 'Duplicate command port accepted' }
} finally {
    if (Test-Path $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
