-- =============================================================================
-- DCS Live Command Center — Server Hook Configuration
-- Place this file alongside dcs-moving-map-hook.lua in:
--   %USERPROFILE%\Saved Games\<DCS.server>\Scripts\Hooks\
-- =============================================================================

return {
    -- Master enable switch
    enabled = true,

    -- Unique machine-readable ID for this DCS server instance (no spaces)
    -- If you run multiple DCS server instances on Windows Server 2025,
    -- give each Saved Games profile a distinct serverId, serverName, and commandPort.
    serverId = "dcs-server-1",

    -- Human-readable name displayed in the web map & Discord embeds
    serverName = "DCS Server #1",

    -- IP/hostname and UDP port of the DCS Command Center relay backend
    host = "127.0.0.1",
    port = 41234,

    -- Local UDP port this DCS server listens on for incoming commands
    -- (chat bridge, kick/ban sync, mission load/restart, pause).
    -- Use 41235 for server #1, 41236 for server #2, etc.
    commandHost = "127.0.0.1",
    commandPort = 41235,

    -- Shared secret token (must match INGEST_TOKEN on the relay backend).
    -- Leave as "" if running locally on 127.0.0.1 without token verification.
    token = "",

    -- Telemetry push intervals in seconds (tuned to protect DCS Server FPS)
    airInterval      = 1.0,   -- Aircraft & helicopters (0.5 - 2.0 recommended)
    weaponInterval   = 0.5,   -- Active missiles / guided weapons in flight
    groundInterval   = 5.0,   -- Ground vehicles & ships
    metaInterval     = 2.0,   -- Mission clock, player list + UCIDs, bullseye, weather
    staticInterval   = 10.0,  -- Airbase coalition ownership & F10 user marks
    footholdInterval = 4.0,   -- Leka's Foothold zones, credits, JTAC/CSAR/CTLD/radios
    eventInterval    = 0.5,   -- Combat / takeoff / landing / kill event drain
    detectInterval   = 5.0,   -- What each side's radars, eyes and datalinks detect
    drawingInterval  = 60.0,  -- Mission editor drawings, trigger zones and the wind grid

    -- Max units per UDP datagram (keeps packets well under MTU/datagram limits)
    batchSize = 20,

    -- Log verbose diagnostic messages to Saved Games\<Server>\Logs\dcs.log
    debug = false,
}
