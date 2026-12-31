-- =============================================================================
-- DCS Live Moving Map — Dedicated Server Hook (Pure Lua, Zero External DLLs)
-- =============================================================================
-- Drop this file and dcs-moving-map-config.lua into:
--   %USERPROFILE%\Saved Games\<DCS.server>\Scripts\Hooks\
--
-- Features:
--   * No edits to MissionScripting.lua required (survives DCS updates)
--   * No edits to .miz files required (works automatically on any mission)
--   * Works even when allow_object_export = false
--   * Non-blocking batched UDP via DCS's built-in LuaSocket
-- =============================================================================

local lfs = require("lfs")

local LOG_PREFIX = "[DCSMovingMap] "
-- 2: drawings, wind grid, detections, lasers, frame guards
local PROTOCOL_VERSION = 4

-- Default configuration (overridden by dcs-moving-map-config.lua)
local cfg = {
    enabled          = true,
    serverId         = "dcs-server-1",
    serverName       = "DCS Server #1",
    host             = "127.0.0.1",
    port             = 41234,
    commandHost      = "127.0.0.1",
    commandPort      = 41235,
    token            = "",
    airInterval      = 1.0,
    weaponInterval   = 0.5,
    groundInterval   = 5.0,
    metaInterval     = 2.0,
    staticInterval   = 10.0,
    detectInterval   = 5.0,
    drawingInterval  = 60.0,
    footholdInterval = 4.0,
    eventInterval    = 0.5,
    batchSize        = 20,
    debug            = false,
}

local function logInfo(msg)
    net.log(LOG_PREFIX .. tostring(msg))
end

local function logError(msg)
    net.log(LOG_PREFIX .. "[ERROR] " .. tostring(msg))
end

local function logDebug(msg)
    if cfg.debug then
        net.log(LOG_PREFIX .. "[DEBUG] " .. tostring(msg))
    end
end

-- Load user configuration
local function loadConfig()
    local candidates = {
        lfs.writedir() .. "Scripts\\Hooks\\dcs-moving-map-config.lua",
        lfs.writedir() .. "Config\\dcs-moving-map-config.lua",
    }
    for _, path in ipairs(candidates) do
        local f = io.open(path, "r")
        if f then
            f:close()
            local ok, userCfg = pcall(dofile, path)
            local function validPort(port)
                return type(port) == "number" and port >= 1 and port <= 65535 and port == math.floor(port)
            end
            if not ok or type(userCfg) ~= "table" or type(userCfg.serverId) ~= "string"
                or not userCfg.serverId:match("^[%w._%-]+$") or #userCfg.serverId > 64
                or not validPort(userCfg.commandPort) or not validPort(userCfg.port or cfg.port)
                or userCfg.commandPort == (userCfg.port or cfg.port)
                or (userCfg.token ~= nil and type(userCfg.token) ~= "string") then
                logError("Hook stopped. Check " .. path .. " for UTF-8 without BOM, valid Lua, serverId and distinct numeric ports.")
                return false
            end
            for k, v in pairs(userCfg) do cfg[k] = v end
            if cfg.token:lower():match("^%s*change%-?me") or cfg.token:match("^%s*$") then
                cfg.token = ""
                if cfg.host == "localhost" then cfg.host = "127.0.0.1" end
                if cfg.commandHost == "localhost" then cfg.commandHost = "127.0.0.1" end
                if cfg.host ~= "127.0.0.1" or cfg.commandHost ~= "127.0.0.1" then
                    logError("Hook stopped. Remote connections require a real token matching INGEST_TOKEN in " .. path)
                    return false
                end
            end
            logInfo("Loaded config from " .. path .. " (serverId=" .. cfg.serverId .. ")")
            return true
        end
    end
    logError("Hook stopped. Install a readable dcs-moving-map-config.lua with serverId and commandPort in Scripts\\Hooks.")
    return false
end

if not loadConfig() then return end

if not cfg.enabled then
    logInfo("Disabled via configuration.")
    return
end

-- Load DCS built-in LuaSocket
package.path  = package.path  .. ";.\\LuaSocket\\?.lua;" .. lfs.writedir() .. "Scripts\\LuaSocket\\?.lua;"
package.cpath = package.cpath .. ";.\\LuaSocket\\?.dll;" .. lfs.writedir() .. "Scripts\\LuaSocket\\?.dll;"

local sockOk, socket = pcall(require, "socket")
if not sockOk or not socket then
    logInfo("ERROR: Could not load LuaSocket: " .. tostring(socket))
    return
end

local udp = nil
local cmdUdp = nil
local bannedUcids = {} -- [lowercase ucid] = { reason, expiresAt (Unix milliseconds) }
local function banEntry(reason, expiresAt)
    return { reason = tostring(reason or "Banned"), expiresAt = tonumber(expiresAt) }
end
local function expired(entry)
    return entry.expiresAt and entry.expiresAt <= (socket.gettime and socket.gettime() or os.time()) * 1000
end
-- What starts a Command Center chat command; the Command Center sends it ("!" alongside DCSServerBot)
local chatPrefix = "-"
local pendingBanSync = nil -- staging area for multi-part sync_bans
-- Reserved slots, pushed by the Command Center (sync_slot_rules). Empty until the first sync, so no
-- slot is ever refused unless an admin made a rule.
local slotRules = {}        -- { id, field ("group" | "unit" | "type"), pattern (lower case), message }
local slotAllowed = {}      -- [ucid] = { [ruleId] = true }
local pendingSlotSync = nil -- staging area for multi-part sync_slot_rules
-- Chat filter, pushed by the Command Center (sync_chat_filter). Off until the first sync.
local chatFilter = { enabled = false, mode = "censor", warn = "", words = {} }
local pendingFilterSync = nil
local addFilterWord -- defined with the matching code, below

local function initUdp()
    if udp then
        pcall(function() udp:close() end)
    end
    local s, err = socket.udp()
    if not s then
        logInfo("ERROR creating UDP socket: " .. tostring(err))
        return false
    end
    s:settimeout(0) -- strictly non-blocking so DCS never stalls
    local ok, perr = s:setpeername(cfg.host, cfg.port)
    if not ok then
        logInfo("ERROR setting UDP peer " .. tostring(cfg.host) .. ":" .. tostring(cfg.port) .. " - " .. tostring(perr))
        pcall(function() s:close() end)
        return false
    end
    udp = s
    logInfo("UDP telemetry ready -> " .. tostring(cfg.host) .. ":" .. tostring(cfg.port))

    -- Non-blocking local UDP command receiver (chat bridge, kick/ban sync, mission control)
    if cmdUdp then
        pcall(function() cmdUdp:close() end)
    end
    local cs, cerr = socket.udp()
    if cs then
        cs:settimeout(0)
        local bindOk, bindErr = cs:setsockname(cfg.commandHost or "127.0.0.1", tonumber(cfg.commandPort) or 41235)
        if bindOk then
            cmdUdp = cs
            logInfo("UDP command receiver listening on " .. tostring(cfg.commandHost) .. ":" .. tostring(cfg.commandPort))
        else
            logInfo("WARN: Could not bind command port " .. tostring(cfg.commandPort) .. ": " .. tostring(bindErr))
            pcall(function() cs:close() end)
        end
    else
        logInfo("WARN: Could not create command UDP socket: " .. tostring(cerr))
    end
    return true
end

initUdp()

local missionSession = 0
local seq = 0
local function nextSeq()
    seq = seq + 1
    return seq
end

local function sendJsonPacket(packetTable)
    if not udp then return end
    packetTable.missionSession = missionSession
    packetTable.v = PROTOCOL_VERSION
    packetTable.serverId = cfg.serverId
    packetTable.seq = nextSeq()
    if cfg.token and cfg.token ~= "" then
        packetTable.token = cfg.token
    end
    local ok, encoded = pcall(net.lua2json, packetTable)
    if ok and encoded then
        if #encoded > 65000 then
            logInfo("WARN: dropped oversized " .. tostring(packetTable.type) .. " packet (" .. tostring(#encoded) .. " bytes)")
            return
        end
        pcall(function() udp:send(encoded) end)
    end
end

-- Send pre-encoded JSON lines produced by the mission collector
local function sendRawBatchLines(msgType, rawLines, extraFields)
    if not udp or not rawLines or rawLines == "" then return end
    local batchId = nextSeq()
    local chunks = {}
    for line in string.gmatch(rawLines, "[^\n]+") do
        if line ~= "" then
            chunks[#chunks + 1] = line
        end
    end
    local total = #chunks
    if total == 0 then return end

    local tokenPart = ""
    if cfg.token and cfg.token ~= "" then
        tokenPart = ',"token":' .. net.lua2json(cfg.token)
    end
    local extraPart = ',"missionSession":' .. tostring(missionSession)
    if extraFields then
        for k, v in pairs(extraFields) do
            extraPart = extraPart .. ',"' .. k .. '":' .. net.lua2json(v)
        end
    end

    for idx, itemsJson in ipairs(chunks) do
        -- A part too big for one datagram would be lost and the whole batch with it: send it empty
        -- instead (the batch still completes, minus that part) and say so in dcs.log
        if #itemsJson > 64000 then
            logError("Dropping oversized " .. tostring(msgType) .. " batch part " .. idx .. "/" .. total .. " (" .. #itemsJson .. " bytes); lower batchSize")
            itemsJson = "[]"
        end
        local payload = string.format(
            '{"v":%d,"serverId":%s%s,"type":%s,"seq":%d,"batchId":%d,"batchIndex":%d,"batchTotal":%d%s,"items":%s}',
            PROTOCOL_VERSION,
            net.lua2json(cfg.serverId),
            tokenPart,
            net.lua2json(msgType),
            nextSeq(),
            batchId,
            idx,
            total,
            extraPart,
            itemsJson
        )
        pcall(function() udp:send(payload) end)
    end
end

-- =============================================================================
-- Mission Scripting Environment (SSE) Collector — runs INSIDE the scripting engine via a_do_script
-- Pure Lua, zero io/os/lfs usage, safe under default MissionScripting.lua
-- (net.dostring_in("mission") reaches the trigger state, NOT the scripting engine: confirmed live on
--  DCS 2.9, where that state has a_do_script but no world/coalition/timer/env/bc. See sseCall below.)
-- =============================================================================
local MISSION_COLLECTOR_LUA = [=[
-- Diagnostic guard: report exactly which Simulator Scripting Engine globals this Lua state lacks,
-- instead of erroring halfway through setup. The hook logs this string to dcs.log.
local __missing = {}
for _, gname in ipairs({ "world", "coalition", "coord", "timer", "env", "Group", "Unit", "StaticObject" }) do
    if _G[gname] == nil then __missing[#__missing + 1] = gname end
end
if #__missing > 0 then
    return "NO_SSE: missing " .. table.concat(__missing, ",")
        .. " (bc=" .. type(_G.bc) .. ", a_do_script=" .. type(_G.a_do_script) .. ")"
end

if not _G.__DCSMovingMap then
    local M = {}
    -- NOTE: _G.__DCSMovingMap is only published at the very END of this block. Setting it first meant
    -- a failure part-way through (e.g. world.addEventHandler) left a half-built table behind, and every
    -- retry then skipped setup and reported "OK" while all collector functions were missing.

    M.weapons = {}
    -- Who fired each weapon, kept after it hits: DCS often leaves the shooter off a hit or kill
    -- (a bomb lands after its aircraft is gone, a cluster bomblet has no launcher of its own)
    M.shooters = {}
    M.shooterCount = 0
    M.events = {}
    M.eventSeq = 0
    M.maxWeapons = 250
    M.maxEvents = 120

    local function escStr(s)
        s = tostring(s or "")
        s = s:gsub('\\', '\\\\')
             :gsub('"', '\\"')
             :gsub('\n', '\\n')
             :gsub('\r', '\\r')
             :gsub('\t', '\\t')
             :gsub('[%z\1-\31]', ' ')
        return '"' .. s .. '"'
    end

    local function numVal(n, decimals)
        if type(n) ~= "number" or n ~= n or n == math.huge or n == -math.huge then
            return "0"
        end
        if decimals then
            return string.format("%." .. decimals .. "f", n)
        end
        return tostring(n)
    end

    local function toLL(pt)
        if not pt then return nil, nil, nil end
        local ok, lat, lon, alt = pcall(coord.LOtoLL, pt)
        if not ok or not lat or not lon then return nil, nil, nil end
        return lat, lon, alt or pt.y or 0
    end

    local function calcHeadingDeg(pos)
        if not pos or not pos.x then return 0 end
        local h = math.deg(math.atan2(pos.x.z, pos.x.x))
        if h < 0 then h = h + 360 end
        return h
    end

    local function calcSpeeds(vel)
        if not vel then return 0, 0 end
        local gs = math.sqrt((vel.x or 0)^2 + (vel.z or 0)^2)
        return gs, (vel.y or 0)
    end

    local function coalitionStr(c)
        if c == 1 then return "red"
        elseif c == 2 then return "blue"
        else return "neutral" end
    end

    -- Budget encoded bytes as well as item count. Leave room for packet headers.
    local function packItems(items, count)
        local batches, part, bytes = {}, {}, 2
        for _, item in ipairs(items) do
            if #part > 0 and (#part >= count or bytes + #item + 1 > 60000) then
                batches[#batches+1] = "[" .. table.concat(part, ",") .. "]"
                part, bytes = {}, 2
            end
            part[#part+1] = item
            bytes = bytes + #item + 1
        end
        if #part > 0 then batches[#batches+1] = "[" .. table.concat(part, ",") .. "]" end
        return #batches > 0 and table.concat(batches, "\n") or "[]"
    end

    local function pushEvent(ev)
        M.eventSeq = M.eventSeq + 1
        ev.id = M.eventSeq
        if #M.events >= M.maxEvents then
            M.droppedEvents = (M.droppedEvents or 0) + 1
            if ev.kind == "hit" or ev.kind == "shot" then return end
            local victim = 1
            for i, old in ipairs(M.events) do
                if old.kind == "hit" or old.kind == "shot" then victim = i; break end
            end
            table.remove(M.events, victim)
        end
        M.events[#M.events + 1] = ev
    end

    local function safeUnitInfo(obj)
        if not obj then return nil, nil, nil, nil, nil, nil end
        local okExist, exists = pcall(function() return obj:isExist() end)
        if not okExist or not exists then return nil, nil, nil, nil, nil, nil end
        local name, uType, coal, lat, lon, alt
        local player, category, unitId = false, "", ""
        pcall(function()
            local kind = Object.getCategory(obj)
            if kind == Object.Category.SCENERY then category = "scenery"
            elseif kind == Object.Category.STATIC then category = "static"
            elseif kind == Object.Category.UNIT then
                category = "unit"
                unitId = tostring(obj:getID())
                category = ({[0]="plane", [1]="heli", [2]="ground", [3]="ship"})[obj:getDesc().category] or category
            end
        end)
        pcall(function()
            if obj.getPlayerName then
                local pn = obj:getPlayerName()
                if pn and pn ~= "" then name, player = pn, true end
            end
            if not name and obj.getName then name = obj:getName() end
            if obj.getTypeName then uType = obj:getTypeName() end
            if obj.getCoalition then coal = coalitionStr(obj:getCoalition()) end
            if obj.getPoint then
                lat, lon, alt = toLL(obj:getPoint())
            end
        end)
        return name, uType, coal, lat, lon, alt, player, category, unitId
    end

    -- =========================================================================
    -- Bomb and rocket ballistics
    -- Drag is modelled as a = rho * v_air^2 * machFactor / (2 * beta), where beta (kg/m^2) is the
    -- weapon's ballistic coefficient. beta starts from a per-type guess and is then measured live from
    -- the weapon's own deceleration between samples, so retarded fins, chutes, glide kits and DCS's own
    -- aerodynamic tables are all followed without having to know them. Wind is taken from DCS.
    -- =========================================================================
    local G = 9.80665
    local RHO0 = 1.225

    local function airDensity(h)
        if h < 11000 then
            return RHO0 * (1 - 2.25577e-5 * math.max(-500, h)) ^ 4.2559
        end
        return 0.3639 * math.exp(-(h - 11000) / 6341.6)
    end

    local function soundSpeed(h)
        local T = (h < 11000) and (288.15 - 0.0065 * h) or 216.65
        return 20.0468 * math.sqrt(T)
    end

    -- Transonic drag rise: multiplier on the subsonic drag
    local function machFactor(m)
        if m < 0.8 then return 1 end
        if m < 1.05 then return 1 + (m - 0.8) * 3.6 end
        if m < 1.5 then return 1.9 - (m - 1.05) * 0.67 end
        return 1.6
    end

    -- Ballistic coefficient from a sea-level subsonic terminal velocity
    local function betaFromVt(vt) return vt * vt * RHO0 / (2 * G) end

    local GUIDANCE = { [1] = "gps", [2] = "ir", [3] = "radar", [4] = "radar", [5] = "radar", [6] = "tv", [7] = "laser", [8] = "command" }

    -- Per-type starting guess. The live drag measurement takes over within a second or two of release.
    local function classifyWeapon(typeName, cat, guidance)
        local t = string.upper(typeName or "")
        local function has(...)
            for _, pat in ipairs({ ... }) do
                if string.find(t, pat, 1, true) then return true end
            end
            return false
        end
        local c = { vt = 300 }
        if has("LUU", "SAB", "FLARE", "ILLUM") then
            c.illum = true; c.vt = 6
        elseif has("SNAKEYE", "AIR", "_HD", "-HD", "RET", "BETAB", "DURANDAL", "BLU_107", "BLU-107", "PARACH", "_TU", "-TU") then
            c.retarded = true; c.vt = 110
        elseif has("CBU", "RBK", "ROCKEYE", "MK_20", "MK-20", "BL_755", "BL755", "BLG", "BK_90", "BK-90", "KMGU") then
            c.cluster = true; c.vt = 280
        elseif has("MK_81", "MK-81", "FAB_100", "FAB-100", "BDU_33", "BDU-33", "MK_76", "MK-76") then
            c.vt = 260
        elseif has("MK_84", "MK-84", "1500", "2000", "GBU_31", "GBU-31", "GBU_10", "GBU-10", "GBU_24", "GBU-24", "BLU_109", "BLU-109") then
            c.vt = 340
        elseif has("MK_83", "MK-83", "FAB_500", "FAB-500", "M117", "_500", "-500", "GBU_16", "GBU-16", "GBU_32", "GBU-32") then
            c.vt = 320
        end
        if has("AGM_154", "AGM-154", "JSOW", "GBU_39", "GBU-39", "GBU_53", "GBU-53", "AGM_62", "AGM-62", "WALLEYE") then
            c.glide = true
        end
        -- Paveway kits and laser KABs carry big wings and steer: more drag, and they stretch their fall
        c.guid = GUIDANCE[guidance or 0]
        if not c.guid then
            if has("GBU_1", "GBU-1", "GBU_2", "GBU-2", "GBU_4", "GBU-4", "GBU_54", "GBU-54", "KAB_500L", "KAB-500L", "KAB_1500L", "KAB-1500L", "LGB", "PAVEWAY", "APKWS", "AGR_20", "AGR-20", "HELLFIRE", "AGM_114", "AGM-114", "AGM_65E", "AGM-65E", "KH_25ML", "KH-25ML", "KH_29L", "KH-29L", "S_25L", "S-25L") then
                c.guid = "laser"
            elseif has("GBU_31", "GBU-31", "GBU_32", "GBU-32", "GBU_38", "GBU-38", "JDAM", "GBU_39", "GBU-39", "AGM_154", "AGM-154", "KAB_500S", "KAB-500S") then
                c.guid = "gps"
            elseif has("KAB_500KR", "KAB-500KR", "KAB_1500KR", "AGM_62", "AGM-62") then
                c.guid = "tv"
            end
        end
        if cat == 3 and c.guid == "laser" and not c.retarded then c.vt = c.vt - 40 end
        if cat == 2 then c.rocket = true; c.vt = 420 end
        c.beta = betaFromVt(c.vt)
        return c
    end

    local function windAt(x, y, z)
        local w = nil
        pcall(function() w = atmosphere.getWind({ x = x, y = y, z = z }) end)
        if type(w) == "table" then return w.x or 0, w.z or 0 end
        return 0, 0
    end

    -- Measure the ballistic coefficient from the deceleration along the flight path since the last sample
    local function calibrateDrag(rec, now, pt, vel)
        local L = rec.lastV
        rec.lastV = { t = now, x = vel.x, y = vel.y, z = vel.z, h = pt.y }
        if not L then return end
        local dt = now - L.t
        if dt < 0.2 or dt > 3 then return end
        local wx, wz = rec.windX or 0, rec.windZ or 0
        local mx, my, mz = (vel.x + L.x) / 2 - wx, (vel.y + L.y) / 2, (vel.z + L.z) / 2 - wz
        local sp = math.sqrt(mx * mx + my * my + mz * mz)
        if sp < 25 then return end
        local ax, ay, az = (vel.x - L.x) / dt, (vel.y - L.y) / dt + G, (vel.z - L.z) / dt
        local decel = -(ax * mx + ay * my + az * mz) / sp
        if decel <= 0.05 then
            -- A rocket motor (or lift) is pushing it along: no drag reading this time
            rec.thrust = decel < -1
            return
        end
        rec.thrust = false
        local h = (pt.y + L.h) / 2
        local beta = airDensity(h) * sp * sp * machFactor(sp / soundSpeed(h)) / (2 * decel)
        beta = math.min(60000, math.max(2, beta))
        if rec.measured then
            -- Geometric blend: follows a retarder opening within a sample or two, smooths out noise after
            rec.beta = math.exp(0.45 * math.log(rec.beta) + 0.55 * math.log(beta))
        else
            rec.beta = beta
            rec.measured = true
        end
    end

    -- Integrate the fall to the terrain. Returns the impact point, time to impact and a few path points.
    local function predictImpact(pt, vel, beta, wTopX, wTopZ, hTop, wBotX, wBotZ, hBot)
        local px, py, pz = pt.x, pt.y, pt.z
        local vx, vy, vz = vel.x, vel.y, vel.z
        local function accel(y, ux, uy, uz)
            local f = 1
            if hTop - hBot > 1 then f = math.min(1, math.max(0, (y - hBot) / (hTop - hBot))) end
            local rx = ux - (wBotX + (wTopX - wBotX) * f)
            local rz = uz - (wBotZ + (wTopZ - wBotZ) * f)
            local sp = math.sqrt(rx * rx + uy * uy + rz * rz)
            local k = airDensity(y) * sp * machFactor(sp / soundSpeed(y)) / (2 * beta)
            return -k * rx, -G - k * uy, -k * rz
        end
        local lastGh = land.getHeight({ x = px, y = pz })
        if py < lastGh - 5 then return nil end
        local path = {}
        local t = 0
        local dt = 0.25
        for i = 1, 600 do
            -- Midpoint (RK2) step
            local ax, ay, az = accel(py, vx, vy, vz)
            local hx, hy, hz = vx + ax * dt / 2, vy + ay * dt / 2, vz + az * dt / 2
            local bx, by, bz = accel(py + vy * dt / 2, hx, hy, hz)
            local nx, ny, nz = px + hx * dt, py + hy * dt, pz + hz * dt
            vx, vy, vz = vx + bx * dt, vy + by * dt, vz + bz * dt
            local gh = land.getHeight({ x = nx, y = nz })
            if ny <= gh then
                local d0, d1 = py - lastGh, ny - gh
                local f = d0 / math.max(0.001, d0 - d1)
                local ix, iz = px + (nx - px) * f, pz + (nz - pz) * f
                return { x = ix, y = land.getHeight({ x = ix, y = iz }), z = iz }, t + f * dt, path
            end
            px, py, pz, lastGh = nx, ny, nz, gh
            t = t + dt
            if i % 8 == 0 and #path < 24 then path[#path + 1] = { x = px, y = py, z = pz } end
            -- Longer steps once it is falling steadily; the terrain check still runs every step
            if i == 40 then dt = 0.4 end
        end
        return nil
    end

    -- =========================================================================
    -- Laser spots. Every script lases through Spot.createLaser / createInfraRed (CTLD, MOOSE, Foothold
    -- JTACs, ...), so those are wrapped to note each spot; the wrappers pass everything straight through.
    -- Spots made before this collector loaded are picked up from CTLD's and Foothold's own tables.
    -- =========================================================================
    _G.__dcsmmSpots = _G.__dcsmmSpots or { list = {}, seq = 0 }
    local SPOTS = _G.__dcsmmSpots

    local function registerSpot(spot, source, code, ir, label, coal, container, key)
        if spot == nil then return end
        local n = 0
        for _, r in pairs(SPOTS.list) do
            if r.spot == spot then return end
            n = n + 1
        end
        if n >= 64 then return end
        local rec = { spot = spot, code = code, ir = ir, src = label or "", srcType = "", coalition = coal or "neutral", container = container, key = key }
        pcall(function()
            if source and source.isExist and source:isExist() then
                rec.srcObj = source
                rec.src = (source.getPlayerName and source:getPlayerName()) or source:getName() or rec.src
                rec.srcType = source:getTypeName() or ""
                rec.coalition = coalitionStr(source:getCoalition())
            end
        end)
        SPOTS.seq = SPOTS.seq + 1
        SPOTS.list["L" .. SPOTS.seq] = rec
    end

    if type(Spot) == "table" and not SPOTS.wrapped then
        SPOTS.wrapped = true
        local origLaser, origIR, origDestroy = Spot.createLaser, Spot.createInfraRed, Spot.destroy
        if type(origLaser) == "function" then
            Spot.createLaser = function(source, localRef, point, code, ...)
                local spot = origLaser(source, localRef, point, code, ...)
                pcall(registerSpot, spot, source, code, false)
                return spot
            end
        end
        if type(origIR) == "function" then
            Spot.createInfraRed = function(source, localRef, point, ...)
                local spot = origIR(source, localRef, point, ...)
                pcall(registerSpot, spot, source, nil, true)
                return spot
            end
        end
        if type(origDestroy) == "function" then
            Spot.destroy = function(self, ...)
                pcall(function()
                    for k, r in pairs(SPOTS.list) do
                        if r.spot == self then SPOTS.list[k] = nil end
                    end
                end)
                return origDestroy(self, ...)
            end
        end
    end

    local function isSpot(v)
        if type(v) ~= "table" and type(v) ~= "userdata" then return false end
        local ok, r = pcall(function() return v.getPoint ~= nil and v.getCode ~= nil end)
        return ok and r == true
    end

    -- Spots that already existed: CTLD JTACs and Foothold's JTAC objects
    local function scanKnownSpots()
        pcall(function()
            if type(ctld) == "table" then
                for _, tblName in ipairs({ "jtacLaserPoints", "jtacIRPoints" }) do
                    local tbl = ctld[tblName]
                    if type(tbl) == "table" then
                        for name, spot in pairs(tbl) do
                            if isSpot(spot) then
                                local src, coal = nil, nil
                                pcall(function()
                                    local grp = Group.getByName(tostring(name))
                                    src = grp and grp:getUnit(1)
                                end)
                                pcall(function()
                                    local ju = ctld.jtacUnits and ctld.jtacUnits[name]
                                    if ju and ju.side then coal = coalitionStr(ju.side) end
                                end)
                                registerSpot(spot, src, nil, tblName == "jtacIRPoints", tostring(name), coal, tbl, name)
                            end
                        end
                    end
                end
            end
        end)
        pcall(function()
            local bcObj = _G.bc
            if type(bcObj) == "table" and type(bcObj.pveJtacsById) == "table" then
                for jId, j in pairs(bcObj.pveJtacsById) do
                    if type(j) == "table" then
                        for k, v in pairs(j) do
                            if isSpot(v) then
                                local src = nil
                                pcall(function()
                                    if j.jtacUnit and j.jtacUnit.getPoint then src = j.jtacUnit end
                                end)
                                registerSpot(v, src, nil, false, j.name or tostring(jId), j.side and coalitionStr(j.side) or nil, j, k)
                            end
                        end
                    end
                end
            end
        end)
    end

    -- Live spots: { id, rec, pt (vec3), code }
    local function liveSpots()
        local out = {}
        for id, r in pairs(SPOTS.list) do
            local alive = true
            if r.container and r.container[r.key] ~= r.spot then alive = false end
            local pt = nil
            if alive then
                local ok, p = pcall(function() return r.spot:getPoint() end)
                if ok and type(p) == "table" and p.x then pt = p else alive = false end
            end
            if alive then
                local code = r.code
                if not r.ir then
                    pcall(function() code = r.spot:getCode() or code end)
                end
                out[#out + 1] = { id = id, rec = r, pt = pt, code = code }
            else
                SPOTS.list[id] = nil
            end
        end
        return out
    end

    local function trackWeapon(wpn, launcherName, coal)
        if not wpn then return end
        local okId, wId = pcall(function() return wpn.id_ or tostring(wpn) end)
        if not okId or not wId then return end
        -- Count active weapons
        local count = 0
        for _ in pairs(M.weapons) do count = count + 1 end
        if count >= M.maxWeapons then return end

        local wType = "Weapon"
        local wCat = 0
        pcall(function()
            wType = wpn:getTypeName() or "Weapon"
            local desc = wpn:getDesc()
            if desc and desc.category then wCat = desc.category end
        end)
        -- Skip gun shells (category 0 = SHELL); track missiles (1), rockets (2), bombs (3)
        if wCat == 0 then return end

        local guidance = nil
        pcall(function() guidance = wpn:getDesc().guidance end)
        local rec = {
            obj = wpn,
            type = wType,
            cat = wCat,
            launcher = launcherName or "",
            coalition = coal or "neutral",
            created = timer.getTime(),
        }
        local cls = classifyWeapon(wType, wCat, guidance)
        for k, v in pairs(cls) do rec[k] = v end
        -- First velocity sample at release, so the drag can be measured from the first update on
        pcall(function()
            local v = wpn:getVelocity()
            local p = wpn:getPoint()
            if v and p then rec.lastV = { t = timer.getTime(), x = v.x, y = v.y, z = v.z, h = p.y } end
        end)
        M.weapons[tostring(wId)] = rec
    end

    local EVENT_MAP = {}
    if world and world.event then
        EVENT_MAP[world.event.S_EVENT_SHOT]          = "shot"
        EVENT_MAP[world.event.S_EVENT_HIT]           = "hit"
        EVENT_MAP[world.event.S_EVENT_KILL]          = "kill"
        EVENT_MAP[world.event.S_EVENT_CRASH]         = "crash"
        EVENT_MAP[world.event.S_EVENT_DEAD]          = "dead"
        EVENT_MAP[world.event.S_EVENT_EJECTION]      = "eject"
        EVENT_MAP[world.event.S_EVENT_TAKEOFF]       = "takeoff"
        EVENT_MAP[world.event.S_EVENT_LAND]          = "land"
        EVENT_MAP[world.event.S_EVENT_PILOT_DEAD]    = "pilot_dead"
        EVENT_MAP[world.event.S_EVENT_BASE_CAPTURED] = "base_captured"
    end

    local handler = {}
    function handler:onEvent(event)
        if not event or not event.id then return end
        local kind = EVENT_MAP[event.id]
        if not kind then return end

        local actor, actorType, actorCoal, alat, alon, aalt, ap, ac, aid = safeUnitInfo(event.initiator)
        local target, targetType, targetCoal, tlat, tlon, talt, tp, tc, tid = safeUnitInfo(event.target)
        local weaponName = nil
        if event.weapon then
            pcall(function() weaponName = event.weapon:getTypeName() end)
        end

        if kind == "shot" and event.weapon then
            trackWeapon(event.weapon, actor, actorCoal)
            if actor then
                pcall(function()
                    local wId = event.weapon.id_
                    if wId == nil then return end
                    if M.shooterCount >= 500 then
                        -- Forget shots older than 5 minutes; a weapon still flying after that is rare
                        local now = timer.getTime()
                        local kept, n = {}, 0
                        for k, v in pairs(M.shooters) do
                            if now - v.t < 300 then kept[k] = v; n = n + 1 end
                        end
                        M.shooters, M.shooterCount = kept, n
                    end
                    if not M.shooters[wId] then M.shooterCount = M.shooterCount + 1 end
                    M.shooters[wId] = { name = actor, type = actorType, coal = actorCoal, player = ap, category = ac, unitId = aid, t = timer.getTime() }
                end)
            end
        end

        -- A hit or kill without a shooter: ask the weapon who launched it, else use who fired it
        if not actor and event.weapon and (kind == "hit" or kind == "kill") then
            pcall(function()
                local launcher = event.weapon:getLauncher()
                if launcher then
                    local n, ty, c, _, _, _, human, cat, id = safeUnitInfo(launcher)
                    if n then actor, actorType, actorCoal, ap, ac, aid = n, ty, c, human, cat, id end
                end
            end)
            if not actor then
                pcall(function()
                    local rec = M.shooters[event.weapon.id_]
                    if rec then actor, actorType, actorCoal, ap, ac, aid = rec.name, rec.type, rec.coal, rec.player, rec.category, rec.unitId end
                end)
            end
        end

        -- Avoid spamming "dead" events for minor scenery; only keep named units or kills
        if kind == "dead" and not actor then return end

        local lat = tlat or alat
        local lon = tlon or alon
        local alt = talt or aalt
        if event.place and not target then
            pcall(function() target = event.place:getName(); tc = "airbase" end)
        end
        if event.place and not lat then
            pcall(function()
                local pl, pn, pa = toLL(event.place:getPoint())
                lat, lon, alt = pl, pn, pa
            end)
        end

        pushEvent({
            t = event.time or timer.getTime(),
            kind = kind,
            actor = actor or "",
            actorPlayer = ap, targetPlayer = tp, actorCategory = ac, targetCategory = tc,
            actorUnitId = aid, targetUnitId = tid,
            actorType = actorType or "",
            actorCoalition = actorCoal or "neutral",
            target = target or "",
            targetType = targetType or "",
            targetCoalition = targetCoal or "neutral",
            weapon = weaponName or "",
            lat = lat,
            lon = lon,
            alt = alt,
        })
    end

    world.addEventHandler(handler)

    function M.getMeta()
        local theatre = (env and env.mission and env.mission.theatre) or "Caucasus"
        local startTime = (env and env.mission and env.mission.start_time) or 0
        local mTime = timer.getTime() or 0
        local bLat, bLon = nil, nil
        local rLat, rLon = nil, nil
        pcall(function()
            local bp = coalition.getMainRefPoint(coalition.side.BLUE)
            if bp then bLat, bLon = toLL(bp) end
        end)
        pcall(function()
            local rp = coalition.getMainRefPoint(coalition.side.RED)
            if rp then rLat, rLon = toLL(rp) end
        end)

        local weatherJson = nil
        pcall(function()
            local w = env and env.mission and env.mission.weather
            if w then
                local wind = (w.wind and w.wind.atGround) or {}
                local windSpd = wind.speed or 0
                local windDir = ((wind.dir or 0) + 180) % 360 -- DCS wind.dir is "to", convert to meteorological "from"
                local tempC = (w.season and w.season.temperature) or 20
                local qnhMm = w.qnh or 760
                local qnhHpa = qnhMm * 1.33322
                local qnhInHg = qnhMm / 25.4
                local cloudBaseM = (w.clouds and w.clouds.base) or 0
                weatherJson = '{"windDir":' .. numVal(windDir, 0)
                    .. ',"windKts":' .. numVal(windSpd * 1.94384, 0)
                    .. ',"tempC":' .. numVal(tempC, 1)
                    .. ',"qnhHpa":' .. numVal(qnhHpa, 0)
                    .. ',"qnhInHg":' .. numVal(qnhInHg, 2)
                    .. ',"cloudBaseFt":' .. numVal(cloudBaseM * 3.28084, 0)
                    .. '}'
            end
        end)

        local parts = {
            '"theatre":' .. escStr(theatre),
            '"missionTime":' .. numVal(mTime, 1),
            '"isFoothold":' .. tostring(type(_G.bc) == "table"),
            '"startTime":' .. numVal(startTime, 0),
        }
        if bLat and bLon then
            parts[#parts + 1] = '"blueBullseye":{"lat":' .. numVal(bLat, 5) .. ',"lon":' .. numVal(bLon, 5) .. '}'
        end
        if rLat and rLon then
            parts[#parts + 1] = '"redBullseye":{"lat":' .. numVal(rLat, 5) .. ',"lon":' .. numVal(rLon, 5) .. '}'
        end
        if weatherJson then
            parts[#parts + 1] = '"weather":' .. weatherJson
        end
        return "{" .. table.concat(parts, ",") .. "}"
    end

    local function encodeUnitsForCategories(categories, batchSize)
        batchSize = batchSize or 20
        local batches = {}
        local current = {}

        local sides = { coalition.side.BLUE, coalition.side.RED, coalition.side.NEUTRAL }
        for _, side in ipairs(sides) do
            local coal = coalitionStr(side)
            for _, catEntry in ipairs(categories) do
                local okG, groups = pcall(coalition.getGroups, side, catEntry.id)
                if okG and groups then
                    for _, grp in ipairs(groups) do
                        local okGrp, gName = pcall(function() return grp:getName() end)
                        local okUnits, units = pcall(function() return grp:getUnits() end)
                        if okGrp and okUnits and units then
                            for _, u in ipairs(units) do
                                local okU, exists = pcall(function() return u:isExist() and u:isActive() end)
                                if okU and exists then
                                    local okData, itemJson = pcall(function()
                                        local pt = u:getPoint()
                                        local lat, lon, alt = toLL(pt)
                                        if not lat or not lon then return nil end
                                        local pos = u:getPosition()
                                        local vel = u:getVelocity()
                                        local hdg = calcHeadingDeg(pos)
                                        local gs, vs = calcSpeeds(vel)
                                        local uId = tostring(u:getID())
                                        local uName = u:getName() or uId
                                        local uType = u:getTypeName() or "Unknown"
                                        local pName = ""
                                        if u.getPlayerName then
                                            local pn = u:getPlayerName()
                                            if pn then pName = pn end
                                        end
                                        local airJson = ""
                                        if pName ~= "" and u.inAir then
                                            local okAir, airborne = pcall(u.inAir, u)
                                            if okAir and type(airborne) == "boolean" then
                                                airJson = ',"inAir":' .. tostring(airborne)
                                            end
                                        end
                                        local fuel = -1
                                        if u.getFuel then
                                            local f = u:getFuel()
                                            if type(f) == "number" then fuel = f end
                                        end
                                        local life = 1
                                        if u.getLife and u.getLife0 then
                                            local l0 = u:getLife0() or 1
                                            if l0 > 0 then life = math.min(1, math.max(0, (u:getLife() or 0) / l0)) end
                                        end
                                        local radar = false
                                        local lockJson = ""
                                        if u.getRadar then
                                            -- Second return value: the object the radar is tracking (locked) right now
                                            local rActive, rTarget = u:getRadar()
                                            radar = (rActive == true)
                                            if rTarget then
                                                pcall(function()
                                                    if rTarget.getID and rTarget:isExist() then
                                                        lockJson = ',"tgt":' .. escStr(tostring(rTarget:getID()))
                                                    end
                                                end)
                                            end
                                        end

                                        return '{"id":' .. escStr(uId)
                                            .. ',"name":' .. escStr(uName)
                                            .. ',"group":' .. escStr(gName or "")
                                            .. ',"type":' .. escStr(uType)
                                            .. ',"player":' .. escStr(pName)
                                            .. ',"coalition":' .. escStr(coal)
                                            .. ',"cat":' .. escStr(catEntry.label)
                                            .. ',"lat":' .. numVal(lat, 5)
                                            .. ',"lon":' .. numVal(lon, 5)
                                            .. ',"alt":' .. numVal(alt, 1)
                                            .. ',"hdg":' .. numVal(hdg, 1)
                                            .. ',"spd":' .. numVal(gs, 1)
                                            .. ',"vs":' .. numVal(vs, 1)
                                            .. ',"fuel":' .. numVal(fuel, 3)
                                            .. ',"life":' .. numVal(life, 2)
                                            .. ',"radar":' .. (radar and "true" or "false")
                                            .. airJson .. lockJson
                                            .. '}'
                                    end)
                                    if okData and itemJson then
                                        current[#current + 1] = itemJson
                                        if #current >= batchSize then
                                            batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
                                            current = {}
                                        end
                                    end
                                end
                            end
                        end
                    end
                end
            end
        end

        if #current > 0 then
            batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
        end
        if #batches == 0 then
            return "[]"
        end
        return table.concat(batches, "\n")
    end

    function M.getAirUnits(batchSize)
        return encodeUnitsForCategories({
            { id = Group.Category.AIRPLANE,   label = "plane" },
            { id = Group.Category.HELICOPTER, label = "heli"  },
        }, batchSize)
    end

    function M.getGroundUnits(batchSize)
        return encodeUnitsForCategories({
            { id = Group.Category.GROUND, label = "ground" },
            { id = Group.Category.SHIP,   label = "ship"   },
        }, batchSize)
    end

    function M.getWeapons(batchSize)
        batchSize = batchSize or 25
        local batches = {}
        local current = {}
        local now = timer.getTime()
        local toRemove = {}
        local spots = nil
        pcall(function() spots = liveSpots() end)

        for id, rec in pairs(M.weapons) do
            local okE, exists = pcall(function() return rec.obj and rec.obj:isExist() end)
            if not okE or not exists or (now - rec.created > 300) then
                toRemove[#toRemove + 1] = id
            else
                local okData, itemJson = pcall(function()
                    local pt = rec.obj:getPoint()
                    local lat, lon, alt = toLL(pt)
                    if not lat or not lon then return nil end
                    local pos = rec.obj:getPosition()
                    local vel = rec.obj:getVelocity()
                    local hdg = calcHeadingDeg(pos)
                    local gs, vs = calcSpeeds(vel)
                    local extra = ',"cat":' .. tostring(rec.cat or 0) .. ',"vs":' .. numVal(vs or 0, 1)

                    -- What the weapon is guiding on (missiles; some guided bombs)
                    local tgtObj = nil
                    pcall(function()
                        local t = rec.obj:getTarget()
                        if t and t:isExist() then tgtObj = t end
                    end)
                    if tgtObj then
                        pcall(function()
                            local tName = tgtObj:getName() or ""
                            if tgtObj.getPlayerName then
                                local pn = tgtObj:getPlayerName()
                                if pn then tName = pn end
                            end
                            extra = extra .. ',"tgt":' .. escStr(tostring(tgtObj:getID()))
                                .. ',"tgtName":' .. escStr(tName)
                        end)
                    end

                    if rec.guid then extra = extra .. ',"guid":' .. escStr(rec.guid) end
                    if rec.cluster then extra = extra .. ',"clu":1' end

                    -- Wind at the weapon (drag works on airspeed); measure its drag from the last sample
                    rec.windX, rec.windZ = windAt(pt.x, pt.y, pt.z)
                    if vel then calibrateDrag(rec, now, pt, vel) end

                    -- Laser-guided weapons without a reported target: the nearest friendly laser spot ahead
                    -- of it. DCS does not tell us the weapon's laser code, so this is the likely spot.
                    local laserSpot = nil
                    if rec.guid == "laser" and not tgtObj and spots and vel then
                        local gsp = math.max(1, math.sqrt(vel.x * vel.x + vel.z * vel.z))
                        local fallT = math.max(5, (pt.y - land.getHeight({ x = pt.x, y = pt.z })) / math.max(20, -vel.y + 20))
                        local reach = (rec.cat == 3) and math.max(3000, gsp * fallT * 1.6) or 20000
                        local bestD = reach
                        for _, sp in ipairs(spots) do
                            if sp.rec.coalition == rec.coalition and not sp.rec.ir then
                                local dx, dz = sp.pt.x - pt.x, sp.pt.z - pt.z
                                local d = math.sqrt(dx * dx + dz * dz)
                                -- Ahead of the weapon (or nearly under it)
                                local ahead = (dx * vel.x + dz * vel.z) / (d * gsp + 0.001)
                                if d < bestD and (ahead > 0.5 or d < 1500) then
                                    bestD = d
                                    laserSpot = sp
                                end
                            end
                        end
                        if laserSpot then
                            extra = extra .. ',"laser":' .. escStr(laserSpot.id)
                            if laserSpot.code then extra = extra .. ',"lcode":' .. escStr(tostring(laserSpot.code)) end
                        end
                    end

                    -- Bombs and rockets: predicted impact point and time, and the predicted fall path
                    if (rec.cat == 3 or rec.cat == 2) and not rec.illum and vel and land and land.getHeight then
                        local ipt, itt, ipath = nil, nil, nil
                        if tgtObj or laserSpot then
                            -- Guided onto a target or a laser spot: it lands there
                            pcall(function()
                                ipt = laserSpot and laserSpot.pt or tgtObj:getPoint()
                                local dx, dy, dz = ipt.x - pt.x, ipt.y - pt.y, ipt.z - pt.z
                                local sp3 = math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z)
                                itt = math.sqrt(dx * dx + dy * dy + dz * dz) / math.max(50, sp3)
                            end)
                        elseif not (rec.cat == 2 and rec.thrust) and not (rec.glide and vel.y > -0.5 * math.sqrt(vel.x * vel.x + vel.z * vel.z)) then
                            -- Free fall (rockets once the motor is out; glide bombs only once diving on the target)
                            pcall(function()
                                local gh = land.getHeight({ x = pt.x, y = pt.z })
                                local bx, bz = windAt(pt.x, gh + 10, pt.z)
                                ipt, itt, ipath = predictImpact(pt, vel, rec.beta, rec.windX, rec.windZ, pt.y, bx, bz, gh + 10)
                            end)
                        end
                        if ipt then
                            local ilat, ilon = toLL(ipt)
                            if ilat and ilon then
                                extra = extra .. ',"ilat":' .. numVal(ilat, 5) .. ',"ilon":' .. numVal(ilon, 5)
                                if itt then extra = extra .. ',"itt":' .. numVal(itt, 1) end
                                if rec.guid == "gps" or rec.glide then extra = extra .. ',"iapprox":1' end
                                if ipath and #ipath > 0 then
                                    local parts = {}
                                    for _, q in ipairs(ipath) do
                                        local qlat, qlon, qalt = toLL(q)
                                        if qlat then parts[#parts + 1] = '[' .. numVal(qlon, 5) .. ',' .. numVal(qlat, 5) .. ',' .. numVal(qalt or q.y, 0) .. ']' end
                                    end
                                    extra = extra .. ',"ipath":[' .. table.concat(parts, ",") .. ']'
                                end
                            end
                        end
                    end

                    return '{"id":' .. escStr(id)
                        .. ',"type":' .. escStr(rec.type)
                        .. ',"coalition":' .. escStr(rec.coalition)
                        .. ',"launcher":' .. escStr(rec.launcher)
                        .. ',"lat":' .. numVal(lat, 5)
                        .. ',"lon":' .. numVal(lon, 5)
                        .. ',"alt":' .. numVal(alt, 1)
                        .. ',"hdg":' .. numVal(hdg, 1)
                        .. ',"spd":' .. numVal(gs, 1)
                        .. extra
                        .. '}'
                end)
                if okData and itemJson then
                    current[#current + 1] = itemJson
                    if #current >= batchSize then
                        batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
                        current = {}
                    end
                end
            end
        end

        for _, id in ipairs(toRemove) do
            M.weapons[id] = nil
        end

        if #current > 0 then
            batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
        end
        if #batches == 0 then
            return "[]"
        end
        return table.concat(batches, "\n")
    end

    -- =========================================================================
    -- Mission editor drawings and trigger zones (static per mission)
    -- =========================================================================
    local function llPair(x, z)
        local lat, lon = toLL({ x = x, y = 0, z = z })
        if not lat then return nil end
        return '[' .. numVal(lon, 5) .. ',' .. numVal(lat, 5) .. ']'
    end

    local function ptsJson(list)
        local parts = {}
        -- Long freehand lines: keep at most ~200 points
        local step = math.max(1, math.ceil(#list / 200))
        for i = 1, #list, step do
            local q = llPair(list[i][1], list[i][2])
            if q then parts[#parts + 1] = q end
        end
        if step > 1 and #list > 1 then
            local q = llPair(list[#list][1], list[#list][2])
            if q then parts[#parts + 1] = q end
        end
        return '[' .. table.concat(parts, ',') .. ']'
    end

    local function ellipse(cx, cz, r1, r2, angleDeg)
        local out = {}
        local a = math.rad(angleDeg or 0)
        for i = 0, 47 do
            local t = i / 48 * 2 * math.pi
            local dx, dz = r1 * math.cos(t), r2 * math.sin(t)
            out[#out + 1] = { cx + dx * math.cos(a) - dz * math.sin(a), cz + dx * math.sin(a) + dz * math.cos(a) }
        end
        return out
    end

    function M.getDrawings(batchSize)
        batchSize = batchSize or 20
        local items = {}
        local mission = env and env.mission
        local layers = mission and mission.drawings and mission.drawings.layers
        if type(layers) == "table" then
            for li, layer in ipairs(layers) do
                if type(layer) == "table" and layer.visible ~= false and type(layer.objects) == "table" then
                    for oi, o in ipairs(layer.objects) do
                        if #items >= 1500 then break end
                        pcall(function()
                            if type(o) ~= "table" or o.visible == false then return end
                            local cx, cz = tonumber(o.mapX) or 0, tonumber(o.mapY) or 0
                            local kind, pts, closed = nil, {}, false
                            local prim = o.primitiveType
                            local function rel()
                                for _, q in ipairs(o.points or {}) do
                                    pts[#pts + 1] = { cx + (tonumber(q.x) or 0), cz + (tonumber(q.y) or 0) }
                                end
                            end
                            if prim == "Line" then
                                kind = "line"
                                rel()
                                closed = o.closed == true
                            elseif prim == "Polygon" then
                                kind, closed = "polygon", true
                                local mode = o.polygonMode
                                if mode == "circle" then
                                    pts = ellipse(cx, cz, tonumber(o.radius) or 0, tonumber(o.radius) or 0, 0)
                                elseif mode == "oval" then
                                    pts = ellipse(cx, cz, tonumber(o.r1) or 0, tonumber(o.r2) or 0, tonumber(o.angle) or 0)
                                elseif mode == "rect" then
                                    local hw, hh = (tonumber(o.width) or 0) / 2, (tonumber(o.height) or 0) / 2
                                    local a = math.rad(tonumber(o.angle) or 0)
                                    for _, c in ipairs({ { hh, -hw }, { hh, hw }, { -hh, hw }, { -hh, -hw } }) do
                                        pts[#pts + 1] = { cx + c[1] * math.cos(a) - c[2] * math.sin(a), cz + c[1] * math.sin(a) + c[2] * math.cos(a) }
                                    end
                                else
                                    rel()
                                end
                            elseif prim == "TextBox" then
                                kind = "text"
                                pts = { { cx, cz } }
                            elseif prim == "Icon" then
                                kind = "icon"
                                pts = { { cx, cz } }
                            end
                            if not kind or #pts == 0 then return end
                            items[#items + 1] = '{"id":' .. escStr("d" .. li .. "-" .. oi)
                                .. ',"layer":' .. escStr(layer.name or "")
                                .. ',"kind":' .. escStr(kind)
                                .. ',"pts":' .. ptsJson(pts)
                                .. ',"closed":' .. (closed and "true" or "false")
                                .. ',"color":' .. escStr(o.colorString or "")
                                .. ',"fill":' .. escStr(o.fillColorString or "")
                                .. ',"width":' .. numVal(tonumber(o.thickness) or 2, 0)
                                .. ',"style":' .. escStr(o.style or "solid")
                                .. ',"text":' .. escStr(o.text or o.name or "")
                                .. ',"size":' .. numVal(tonumber(o.fontSize) or 12, 0)
                                .. '}'
                        end)
                    end
                end
            end
        end
        -- Trigger zones: what the mission's scripts work with (spawn, capture, CAP zones...)
        local zones = mission and mission.triggers and mission.triggers.zones
        if type(zones) == "table" then
            for zi, z in ipairs(zones) do
                if #items >= 2000 then break end
                pcall(function()
                    local pts = {}
                    if z.type == 2 and type(z.verticies) == "table" and #z.verticies >= 3 then
                        for _, v in ipairs(z.verticies) do pts[#pts + 1] = { tonumber(v.x) or 0, tonumber(v.y) or 0 } end
                    else
                        local r = tonumber(z.radius) or 0
                        if r <= 0 then return end
                        pts = ellipse(tonumber(z.x) or 0, tonumber(z.y) or 0, r, r, 0)
                    end
                    local c = type(z.color) == "table" and z.color or {}
                    local function hex(v) return string.format("%02x", math.floor(math.max(0, math.min(1, tonumber(v) or 1)) * 255)) end
                    items[#items + 1] = '{"id":' .. escStr("z" .. zi)
                        .. ',"layer":"Trigger zones","kind":"zone"'
                        .. ',"pts":' .. ptsJson(pts)
                        .. ',"closed":true'
                        .. ',"color":' .. escStr("0x" .. hex(c[1] or c.r) .. hex(c[2] or c.g) .. hex(c[3] or c.b) .. "ff")
                        .. ',"fill":"","width":1,"style":"dash"'
                        .. ',"text":' .. escStr(z.name or "")
                        .. ',"size":10}'
                end)
            end
        end
        return packItems(items, batchSize)
    end

    -- =========================================================================
    -- Wind at a few altitudes over the theatre, and weather at each airfield
    -- =========================================================================
    local function windFromKts(w)
        local wx, wz = (w and w.x) or 0, (w and w.z) or 0
        local dir = (math.deg(math.atan2(wz, wx)) + 180) % 360 -- DCS gives where it blows to
        return dir, math.sqrt(wx * wx + wz * wz) * 1.94384
    end

    function M.getWindGrid()
        local okA, bases = pcall(world.getAirbases)
        if not okA or type(bases) ~= "table" or #bases == 0 then return "[]" end
        local minX, maxX, minZ, maxZ = math.huge, -math.huge, math.huge, -math.huge
        local fields = {}
        for _, ab in ipairs(bases) do
            pcall(function()
                local desc = ab:getDesc()
                local p = ab:getPoint()
                if not p then return end
                if desc and desc.category == Airbase.Category.AIRDROME then
                    minX, maxX = math.min(minX, p.x), math.max(maxX, p.x)
                    minZ, maxZ = math.min(minZ, p.z), math.max(maxZ, p.z)
                    local elev = land.getHeight({ x = p.x, y = p.z })
                    local tK, pPa = atmosphere.getTemperatureAndPressure({ x = p.x, y = elev + 2, z = p.z })
                    local dir, kts = windFromKts(atmosphere.getWind({ x = p.x, y = elev + 10, z = p.z }))
                    local lat, lon = toLL(p)
                    if lat and tK and pPa then
                        local qfe = pPa / 100
                        local qnh = qfe * (1 - 0.0065 * elev / 288.15) ^ -5.2559
                        fields[#fields + 1] = '{"name":' .. escStr(ab:getName() or "")
                            .. ',"lat":' .. numVal(lat, 4) .. ',"lon":' .. numVal(lon, 4)
                            .. ',"elevFt":' .. numVal(elev * 3.28084, 0)
                            .. ',"tempC":' .. numVal(tK - 273.15, 1)
                            .. ',"qfeHpa":' .. numVal(qfe, 1)
                            .. ',"qnhHpa":' .. numVal(qnh, 1)
                            .. ',"windDir":' .. numVal(dir, 0)
                            .. ',"windKts":' .. numVal(kts, 0)
                            .. '}'
                    end
                end
            end)
        end
        if minX == math.huge then return "[]" end
        local pad = 40000
        minX, maxX, minZ, maxZ = minX - pad, maxX + pad, minZ - pad, maxZ + pad
        local N = 9
        local levels = { 0, 10000, 20000, 30000 } -- feet; 0 = 10 m above the ground
        local grid = {}
        for i = 0, N - 1 do
            for j = 0, N - 1 do
                local x = minX + (maxX - minX) * (i + 0.5) / N
                local z = minZ + (maxZ - minZ) * (j + 0.5) / N
                pcall(function()
                    local lat, lon = toLL({ x = x, y = 0, z = z })
                    if not lat then return end
                    local gh = land.getHeight({ x = x, y = z })
                    for li, ft in ipairs(levels) do
                        local y = (ft == 0) and (gh + 10) or (ft / 3.28084)
                        if y >= gh then
                            local dir, kts = windFromKts(atmosphere.getWind({ x = x, y = y, z = z }))
                            grid[#grid + 1] = '[' .. numVal(lon, 3) .. ',' .. numVal(lat, 3) .. ',' .. (li - 1) .. ',' .. numVal(dir, 0) .. ',' .. numVal(kts, 0) .. ']'
                        end
                    end
                end)
            end
        end
        local w = (env and env.mission and env.mission.weather) or {}
        local clouds = w.clouds or {}
        local fogOn = w.enable_fog == true
        local wx = '{"levelsFt":[0,10000,20000,30000]'
            .. ',"grid":[' .. table.concat(grid, ",") .. ']'
            .. ',"fields":[' .. table.concat(fields, ",") .. ']'
            .. ',"cloudBaseFt":' .. numVal((tonumber(clouds.base) or 0) * 3.28084, 0)
            .. ',"cloudTopFt":' .. numVal(((tonumber(clouds.base) or 0) + (tonumber(clouds.thickness) or 0)) * 3.28084, 0)
            .. ',"cloudPreset":' .. escStr(clouds.preset or "")
            .. ',"cloudDensity":' .. numVal(tonumber(clouds.density) or 0, 0)
            .. ',"precip":' .. numVal(tonumber(clouds.iprecptns) or 0, 0)
            .. ',"fog":' .. (fogOn and "true" or "false")
            .. ',"fogVisM":' .. numVal(fogOn and tonumber(w.fog and w.fog.visibility) or 0, 0)
            .. ',"fogTopFt":' .. numVal((fogOn and tonumber(w.fog and w.fog.thickness) or 0) * 3.28084, 0)
            .. ',"visibilityM":' .. numVal(tonumber(w.visibility and w.visibility.distance) or 0, 0)
            .. ',"dust":' .. (w.enable_dust == true and "true" or "false")
            .. ',"turbulence":' .. numVal(tonumber(w.groundTurbulence) or 0, 1)
            .. '}'
        return "[" .. wx .. "]"
    end

    -- =========================================================================
    -- What each side has detected, and how. Only groups that can see far are asked: air defence and
    -- radar ground groups, ships, and aircraft. One call per group, plus one per sensor type for groups
    -- that see something.
    -- =========================================================================
    local DETECT_METHODS = nil
    function M.getDetections(batchSize)
        batchSize = batchSize or 40
        if not Controller or not Controller.Detection then return "[]" end
        if not DETECT_METHODS then
            local D = Controller.Detection
            DETECT_METHODS = { { "r", D.RADAR }, { "v", D.VISUAL }, { "o", D.OPTIC }, { "i", D.IRST }, { "w", D.RWR }, { "d", D.DLINK } }
        end
        local seen = {} -- side .. "|" .. targetId -> { flags = {}, by = groupName }
        local order = {}
        for _, side in ipairs({ coalition.side.BLUE, coalition.side.RED }) do
            local sideName = coalitionStr(side)
            for _, cat in ipairs({ Group.Category.AIRPLANE, Group.Category.HELICOPTER, Group.Category.SHIP, Group.Category.GROUND }) do
                local okG, groups = pcall(coalition.getGroups, side, cat)
                if okG and type(groups) == "table" then
                    for _, grp in ipairs(groups) do
                        pcall(function()
                            if cat == Group.Category.GROUND then
                                -- Ground groups only when they carry a radar or are air defence
                                local useful = false
                                for _, u in ipairs(grp:getUnits() or {}) do
                                    local okS, hasR = pcall(function() return u:hasSensors(Unit.SensorType.RADAR) end)
                                    if okS and hasR then useful = true break end
                                    local okD, desc = pcall(function() return u:getDesc() end)
                                    if okD and desc and desc.attributes and desc.attributes["Air Defence"] then useful = true break end
                                end
                                if not useful then return end
                            end
                            local ctrl = grp:getController()
                            if not ctrl then return end
                            local all = ctrl:getDetectedTargets()
                            if type(all) ~= "table" or #all == 0 then return end
                            local gName = grp:getName() or ""
                            -- getDetectedTargets() without a filter doesn't say HOW a target is seen, so
                            -- ask once per sensor type, but only for groups that see anything at all
                            for _, m in ipairs(DETECT_METHODS) do
                                local list = ctrl:getDetectedTargets(m[2])
                                if type(list) == "table" then
                                    for _, dt in ipairs(list) do
                                        local obj = dt.object
                                        if obj then
                                            local okId, tid = pcall(function()
                                                if Object.getCategory(obj) ~= Object.Category.UNIT then return nil end
                                                if obj:getCoalition() == side then return nil end
                                                return tostring(obj:getID())
                                            end)
                                            if okId and tid then
                                                local key = sideName .. "|" .. tid
                                                local rec = seen[key]
                                                if not rec then
                                                    rec = { side = sideName, tid = tid, flags = {}, by = gName }
                                                    seen[key] = rec
                                                    order[#order + 1] = key
                                                end
                                                rec.flags[m[1]] = true
                                                -- Prefer naming a radar detector
                                                if m[1] == "r" and not rec.byRadar then rec.by = gName; rec.byRadar = true end
                                            end
                                        end
                                    end
                                end
                            end
                        end)
                    end
                end
            end
        end
        local items = {}
        for _, key in ipairs(order) do
            local rec = seen[key]
            local f = ""
            for _, m in ipairs(DETECT_METHODS) do
                if rec.flags[m[1]] then f = f .. m[1] end
            end
            if f ~= "" then
                items[#items + 1] = '{"side":' .. escStr(rec.side) .. ',"tgt":' .. escStr(rec.tid) .. ',"m":' .. escStr(f) .. ',"by":' .. escStr(rec.by) .. '}'
            end
            if #items >= 1500 then break end
        end
        local batches = {}
        for i = 1, #items, batchSize do
            batches[#batches + 1] = "[" .. table.concat(items, ",", i, math.min(#items, i + batchSize - 1)) .. "]"
        end
        if #batches == 0 then return "[]" end
        return table.concat(batches, "\n")
    end

    -- Active laser and IR-pointer spots, with who is lasing
    function M.getLasers()
        pcall(scanKnownSpots)
        local items = {}
        local okL, spots = pcall(liveSpots)
        if okL and spots then
            for _, sp in ipairs(spots) do
                pcall(function()
                    local lat, lon, alt = toLL(sp.pt)
                    if not lat or not lon then return end
                    local r = sp.rec
                    local srcPart = ""
                    if r.srcObj then
                        pcall(function()
                            if r.srcObj:isExist() then
                                local slat, slon, salt = toLL(r.srcObj:getPoint())
                                if slat then
                                    srcPart = ',"slat":' .. numVal(slat, 5) .. ',"slon":' .. numVal(slon, 5) .. ',"salt":' .. numVal(salt, 0)
                                end
                            end
                        end)
                    end
                    items[#items + 1] = '{"id":' .. escStr(sp.id)
                        .. ',"code":' .. escStr(sp.code and tostring(sp.code) or "")
                        .. ',"ir":' .. (r.ir and "true" or "false")
                        .. ',"coalition":' .. escStr(r.coalition)
                        .. ',"src":' .. escStr(r.src)
                        .. ',"srcType":' .. escStr(r.srcType)
                        .. ',"lat":' .. numVal(lat, 6)
                        .. ',"lon":' .. numVal(lon, 6)
                        .. ',"alt":' .. numVal(alt, 0)
                        .. srcPart
                        .. '}'
                end)
            end
        end
        return "[" .. table.concat(items, ",") .. "]"
    end

    function M.getAirbases(batchSize)
        batchSize = batchSize or 25
        local batches = {}
        local current = {}
        local okA, bases = pcall(world.getAirbases)
        if okA and bases then
            for _, ab in ipairs(bases) do
                local okData, itemJson = pcall(function()
                    local pt = ab:getPoint()
                    local lat, lon, alt = toLL(pt)
                    if not lat or not lon then return nil end
                    local name = ab:getName() or "Airbase"
                    local id = tostring(ab:getID() or name)
                    local coal = coalitionStr(ab:getCoalition())
                    local desc = ab:getDesc()
                    local cat = "airdrome"
                    if desc and desc.category == Airbase.Category.HELIPAD then
                        cat = "helipad"
                    elseif desc and desc.category == Airbase.Category.SHIP then
                        cat = "ship"
                    end
                    return '{"id":' .. escStr(id)
                        .. ',"name":' .. escStr(name)
                        .. ',"coalition":' .. escStr(coal)
                        .. ',"cat":' .. escStr(cat)
                        .. ',"lat":' .. numVal(lat, 5)
                        .. ',"lon":' .. numVal(lon, 5)
                        .. ',"alt":' .. numVal(alt, 1)
                        .. '}'
                end)
                if okData and itemJson then
                    current[#current + 1] = itemJson
                    if #current >= batchSize then
                        batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
                        current = {}
                    end
                end
            end
        end
        if #current > 0 then
            batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
        end
        if #batches == 0 then
            return "[]"
        end
        return table.concat(batches, "\n")
    end

    function M.getMarks(batchSize)
        batchSize = batchSize or 20
        local batches = {}
        local current = {}
        local okM, marks = pcall(world.getMarkPanels)
        if okM and marks then
            for _, mk in ipairs(marks) do
                local okData, itemJson = pcall(function()
                    if not mk.pos then return nil end
                    local lat, lon = toLL(mk.pos)
                    if not lat or not lon then return nil end
                    local coal = "neutral"
                    if mk.coalition == 1 then coal = "red"
                    elseif mk.coalition == 2 then coal = "blue" end
                    return '{"id":' .. escStr(tostring(mk.idx or ""))
                        .. ',"coalition":' .. escStr(coal)
                        .. ',"author":' .. escStr(mk.author or "")
                        .. ',"text":' .. escStr(mk.text or "")
                        .. ',"lat":' .. numVal(lat, 5)
                        .. ',"lon":' .. numVal(lon, 5)
                        .. '}'
                end)
                if okData and itemJson then
                    current[#current + 1] = itemJson
                    if #current >= batchSize then
                        batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
                        current = {}
                    end
                end
            end
        end
        if #current > 0 then
            batches[#batches + 1] = "[" .. table.concat(current, ",") .. "]"
        end
        if #batches == 0 then
            return "[]"
        end
        return table.concat(batches, "\n")
    end

    function M.drainEvents()
        if #M.events == 0 then return "" end
        local items = {}
        for _, ev in ipairs(M.events) do
            local parts = {
                '"id":' .. numVal(ev.id, 0),
                '"t":' .. numVal(ev.t, 1),
                '"kind":' .. escStr(ev.kind),
                '"actor":' .. escStr(ev.actor),
                '"actorPlayer":' .. tostring(ev.actorPlayer == true),
                '"targetPlayer":' .. tostring(ev.targetPlayer == true),
                '"actorCategory":' .. escStr(ev.actorCategory or ""),
                '"targetCategory":' .. escStr(ev.targetCategory or ""),
                '"actorUnitId":' .. escStr(ev.actorUnitId or ""),
                '"targetUnitId":' .. escStr(ev.targetUnitId or ""),
                '"actorType":' .. escStr(ev.actorType),
                '"actorCoalition":' .. escStr(ev.actorCoalition),
                '"target":' .. escStr(ev.target),
                '"targetType":' .. escStr(ev.targetType),
                '"targetCoalition":' .. escStr(ev.targetCoalition),
                '"weapon":' .. escStr(ev.weapon),
            }
            if ev.lat and ev.lon then
                parts[#parts + 1] = '"lat":' .. numVal(ev.lat, 5)
                parts[#parts + 1] = '"lon":' .. numVal(ev.lon, 5)
            end
            items[#items + 1] = "{" .. table.concat(parts, ",") .. "}"
        end
        M.events = {}
        local dropped = M.droppedEvents or 0
        M.droppedEvents = 0
        return (dropped > 0 and ("dropped=" .. dropped .. "\n") or "") .. packItems(items, 40)
    end

    -- =========================================================================
    -- Auto-detecting Leka's Foothold 6.6+ / ZoneCommander v2 collector (_G.bc)
    -- Matches exact zoneCommanderv2.lua structures with safe fallbacks.
    -- =========================================================================
    function M.getFoothold()
        local bc = _G.bc
        if type(bc) ~= "table" then return "" end

        local zonesJson = {}
        local connsJson = {}
        local contribsJson = {}
        local jtacsJson = {}
        local csarsJson = {}
        local sideMissionsJson = {}
        local ctldCratesJson = {}
        local supportHintsJson = {}
        local zoneCoords = {}

        -- 1. Zones from bc.zones (ZoneCommander instances)
        pcall(function()
            if type(bc.zones) ~= "table" then return end
            for key, z in pairs(bc.zones) do
                if type(z) == "table" and z.isHidden ~= true then
                    pcall(function()
                        local zName = z.zone or z.name or tostring(key)
                        local tz = trigger and trigger.misc and trigger.misc.getZone(zName)
                        local pt = (tz and tz.point) or (z._cz and z._cz.point) or z.point
                        if not pt then return end
                        local lat, lon, alt = toLL(pt)
                        if not lat or not lon then return end
                        zoneCoords[zName] = { lat = lat, lon = lon }

                        local radius = (tz and tz.radius) or (z._cz and z._cz.radius) or z.radius or 2500
                        local sideNum = tonumber(z.side) or 0
                        local side = coalitionStr(sideNum)

                        -- Leka ZoneCommander v2 tracks upgradesUsed / upgradesUsedBlue / upgradesUsedRed
                        local level = tonumber(z.level)
                        if not level then
                            if sideNum == 2 then
                                level = tonumber(z.upgradesUsedBlue) or tonumber(z.upgradesUsed) or 0
                            elseif sideNum == 1 then
                                level = tonumber(z.upgradesUsedRed) or tonumber(z.upgradesUsed) or 0
                            else
                                level = 0
                            end
                        end
                        local maxLevel = tonumber(z._supplyMenuTotalUpgrades) or 0
                        if maxLevel <= 0 and type(z.upgrades) == "table" then
                            local sideUp = z.upgrades[sideNum == 2 and "blue" or "red"] or z.upgrades[sideNum] or z.upgrades
                            if type(sideUp) == "table" then
                                maxLevel = #sideUp
                            end
                        end
                        if maxLevel <= 0 then maxLevel = math.max(level, 3) end

                        local critTotal, critAlive = 0, 0
                        if type(z.criticalObjects) == "table" then
                            for _, objName in pairs(z.criticalObjects) do
                                critTotal = critTotal + 1
                                local st = StaticObject.getByName(tostring(objName))
                                if st and st:isExist() and (st:getLife() or 0) > 1 then
                                    critAlive = critAlive + 1
                                end
                            end
                        end

                        local active = (z.active ~= false)
                        local flavor = z.flavorText or z.description or (z.facility and z.facility ~= "none" and ("Facility: " .. tostring(z.facility)) or "")
                        zonesJson[#zonesJson + 1] = '{"name":' .. escStr(zName)
                            .. ',"lat":' .. numVal(lat, 5)
                            .. ',"lon":' .. numVal(lon, 5)
                            .. ',"altM":' .. numVal(alt, 0)
                            .. ',"radiusM":' .. numVal(radius, 0)
                            .. ',"side":' .. escStr(side)
                            .. ',"level":' .. numVal(level, 0)
                            .. ',"maxLevel":' .. numVal(maxLevel, 0)
                            .. ',"active":' .. (active and "true" or "false")
                            .. ',"criticalAlive":' .. numVal(critAlive, 0)
                            .. ',"criticalTotal":' .. numVal(critTotal, 0)
                            .. ',"flavorText":' .. escStr(flavor)
                            .. '}'
                    end)
                end
            end
        end)

        -- 2. Supply / frontline connections from bc.connections
        pcall(function()
            if type(bc.connections) ~= "table" then return end
            for _, c in ipairs(bc.connections) do
                if type(c) == "table" and c.from and c.to then
                    connsJson[#connsJson + 1] = '{"from":' .. escStr(c.from) .. ',"to":' .. escStr(c.to) .. '}'
                end
            end
        end)

        -- 3. Coalition credits & per-player unclaimed credits + Foothold rank
        local blueCredits, redCredits = 0, 0
        pcall(function()
            if type(bc.accounts) == "table" then
                redCredits  = tonumber(bc.accounts[1]) or tonumber(bc.accounts["red"])  or 0
                blueCredits = tonumber(bc.accounts[2]) or tonumber(bc.accounts["blue"]) or 0
            end
        end)
        pcall(function()
            local seenPlayers = {}
            local function addPlayerContrib(pName, unclaimed)
                if not pName or pName == "" or seenPlayers[pName] then return end
                seenPlayers[pName] = true
                local rankStr = ""
                pcall(function()
                    if bc.getPlayerRank then
                        local rIdx = bc:getPlayerRank(pName)
                        if rIdx and bc.rankNames and bc.rankNames[rIdx] then
                            rankStr = tostring(bc.rankNames[rIdx])
                        end
                    end
                end)
                contribsJson[#contribsJson + 1] = escStr(pName) .. ':{"credits":' .. numVal(unclaimed or 0, 0)
                    .. ',"rank":' .. escStr(rankStr) .. '}'
            end

            -- Leka Foothold stores bc.playerContributions[coalitionSide][playerName] = unclaimedCredits
            local credByName = {}
            if type(bc.playerContributions) == "table" then
                for _, sideId in ipairs({ 2, 1 }) do
                    local tbl = bc.playerContributions[sideId]
                    if type(tbl) == "table" then
                        for pName, cr in pairs(tbl) do
                            local n = tostring(pName)
                            if credByName[n] == nil then credByName[n] = tonumber(cr) or 0 end
                        end
                    end
                end
            end
            -- 1) Online players are always included (so their rank displays, even at 0 credits)
            for _, sideId in ipairs({ coalition.side.BLUE, coalition.side.RED }) do
                local okP, players = pcall(coalition.getPlayers, sideId)
                if okP and players then
                    for _, u in ipairs(players) do
                        local okN, pn = pcall(function() return u:getPlayerName() end)
                        if okN and pn and pn ~= "" then
                            addPlayerContrib(pn, credByName[pn] or 0)
                        end
                    end
                end
            end
            -- 2) Offline pilots: only the top N by unbanked credits. A long campaign can accumulate
            --    hundreds of entries, which would push foothold_meta past the 64 KB UDP datagram limit.
            local MAX_OFFLINE_CONTRIBS = 100
            local rest = {}
            for n, c in pairs(credByName) do
                if not seenPlayers[n] and c > 0 then rest[#rest + 1] = { n = n, c = c } end
            end
            table.sort(rest, function(a, b) return a.c > b.c end)
            for i = 1, math.min(#rest, MAX_OFFLINE_CONTRIBS) do
                addPlayerContrib(rest[i].n, rest[i].c)
            end
        end)

        -- 4. Active JTACs (Leka bc.pveJtacsById or CTLD JTAC tables)
        pcall(function()
            local function emitJtac(jId, jName, code, tgtName, tgtType, lat, lon, alt)
                if not lat or not lon then return end
                jtacsJson[#jtacsJson + 1] = '{"id":' .. escStr(jId)
                    .. ',"name":' .. escStr(jName)
                    .. ',"laserCode":' .. escStr(tostring(code or 1688))
                    .. ',"targetName":' .. escStr(tgtName or "Target")
                    .. ',"targetType":' .. escStr(tgtType or "")
                    .. ',"lat":' .. numVal(lat, 5)
                    .. ',"lon":' .. numVal(lon, 5)
                    .. ',"alt":' .. numVal(alt or 0, 0)
                    .. '}'
            end

            if type(bc.pveJtacsById) == "table" then
                for jId, j in pairs(bc.pveJtacsById) do
                    if type(j) == "table" and j.target then
                        pcall(function()
                            local u = (type(j.target) == "table" and j.target.getPoint and j.target) or Unit.getByName(tostring(j.target))
                            if u and u:isExist() then
                                local lat, lon, alt = toLL(u:getPoint())
                                emitJtac(tostring(jId), j.name or tostring(jId), j.laserCode, u:getName(), u:getTypeName(), lat, lon, alt)
                            end
                        end)
                    end
                end
            end
        end)

        -- 5. Active CSAR downed pilots (MOOSE CSAR or standalone csar global)
        pcall(function()
            local csarObj = _G.Foothold_csar or _G.my_csar or _G.csar
            local csarList = csarObj and (csarObj.downedPilots or csarObj.woundedGroups)
            if type(csarList) == "table" then
                for cKey, c in pairs(csarList) do
                    if type(c) == "table" and (c.point or c.coordinate) then
                        pcall(function()
                            local pt = c.point or (c.coordinate and c.coordinate:GetVec3())
                            local lat, lon = toLL(pt)
                            if lat and lon then
                                local side = tostring(c.coalition or c.side or ""):lower()
                                if side ~= "blue" and side ~= "red" then side = coalitionStr(tonumber(side)) end
                                csarsJson[#csarsJson + 1] = '{"id":' .. escStr(tostring(cKey))
                                    .. ',"coalition":' .. escStr(side)
                                    .. ',"pilotName":' .. escStr(c.desc or c.player or c.name or tostring(cKey))
                                    .. ',"freq":' .. escStr(tostring(c.frequency or c.freq or "ADF"))
                                    .. ',"lat":' .. numVal(lat, 5)
                                    .. ',"lon":' .. numVal(lon, 5)
                                    .. '}'
                            end
                        end)
                    end
                end
            end
        end)

        -- 6. Active Leka Foothold dynamic CAS / SEAD / RECON missions
        pcall(function()
            local function collectSlots(slotsTbl, kindLabel)
                if type(slotsTbl) ~= "table" then return end
                local list = slotsTbl.slots or slotsTbl
                if type(list) ~= "table" then return end
                for idx, slot in pairs(list) do
                    if type(slot) == "table" and slot.active == true and slot.targetZone then
                        local zName = tostring(slot.targetZone)
                        local zc = zoneCoords[zName]
                        sideMissionsJson[#sideMissionsJson + 1] = '{"id":' .. escStr(kindLabel .. "-" .. tostring(idx))
                            .. ',"title":' .. escStr(kindLabel .. ": " .. zName)
                            .. ',"kind":' .. escStr(kindLabel)
                            .. ',"reward":' .. numVal(tonumber(slot.reward) or 0, 0)
                            .. ',"zoneName":' .. escStr(zName)
                            .. (zc and (',"lat":' .. numVal(zc.lat, 5) .. ',"lon":' .. numVal(zc.lon, 5)) or "")
                            .. '}'
                    end
                end
            end
            collectSlots(bc.casMissions, "CAS")
            collectSlots(bc.seadMissions, "SEAD")
            collectSlots(bc.reconMissions, "RECON")
        end)

        -- 7. Live Tanker / Shell Radio & TACAN from Leka's bc.supportRadioSettings
        pcall(function()
            local srs = bc.supportRadioSettings
            if type(srs) ~= "table" then return end
            local function addHint(keyName, s)
                if type(s) ~= "table" then return end
                local tacan = s.tacan and tostring(s.tacan) or ""
                local freq = s.freq and (tostring(s.freq) .. " MHz") or ""
                if tacan ~= "" or freq ~= "" then
                    supportHintsJson[#supportHintsJson + 1] = escStr(keyName)
                        .. ':{"tacan":' .. escStr(tacan) .. ',"freq":' .. escStr(freq) .. '}'
                end
            end
            if type(srs.shell) == "table" then addHint("shell", srs.shell) end
            if type(srs.tankers) == "table" then
                local blueT = srs.tankers[2] or srs.tankers["blue"]
                if type(blueT) == "table" then
                    for kind, st in pairs(blueT) do
                        addHint(tostring(kind), st)
                    end
                end
            end
        end)

        -- 8. Dropped CTLD supply crates on the ground (Foothold_ctld)
        pcall(function()
            local ctldObj = _G.Foothold_ctld or _G.ctld
            local cratesTbl = ctldObj and (ctldObj.droppedCrates or ctldObj.spawnedCrates or ctldObj.InFieldCrates)
            if type(cratesTbl) ~= "table" then return end
            local count = 0
            for cKey, c in pairs(cratesTbl) do
                if count >= 40 then break end
                if type(c) == "table" then
                    pcall(function()
                        local stName = c.name or c.staticName or (c.static and c.static.GetName and c.static:GetName())
                        local st = stName and StaticObject.getByName(tostring(stName))
                        local pt = (st and st:isExist() and st:getPoint()) or c.point
                        if not pt then return end
                        local lat, lon = toLL(pt)
                        if not lat or not lon then return end
                        count = count + 1
                        ctldCratesJson[#ctldCratesJson + 1] = '{"id":' .. escStr(tostring(stName or cKey))
                            .. ',"name":' .. escStr(tostring(c.desc or c.type or c.crateType or "CTLD Crate"))
                            .. ',"coalition":' .. escStr(coalitionStr(c.side or 2))
                            .. ',"lat":' .. numVal(lat, 5)
                            .. ',"lon":' .. numVal(lon, 5)
                            .. '}'
                    end)
                end
            end
        end)

        return '{"active":true'
            .. ',"blueCredits":' .. numVal(blueCredits, 0)
            .. ',"redCredits":' .. numVal(redCredits, 0)
            .. ',"zones":[' .. table.concat(zonesJson, ",") .. ']'
            .. ',"connections":[' .. table.concat(connsJson, ",") .. ']'
            .. ',"playerContributions":{' .. table.concat(contribsJson, ",") .. '}'
            .. ',"jtacs":[' .. table.concat(jtacsJson, ",") .. ']'
            .. ',"csars":[' .. table.concat(csarsJson, ",") .. ']'
            .. ',"sideMissions":[' .. table.concat(sideMissionsJson, ",") .. ']'
            .. ',"ctldCrates":[' .. table.concat(ctldCratesJson, ",") .. ']'
            .. ',"supportHints":{' .. table.concat(supportHintsJson, ",") .. '}'
            .. '}'
    end

    _G.__DCSMovingMap = M
end
return "OK"
]=]

local lastInjectErr = nil
local missionInjected = false
local lastAir      = 0
local lastWeapon   = 0
local lastGround   = 0
local lastMeta     = 0
local lastStatic   = 0
local lastDetect   = 0
local lastDrawing
local lastFoothold = 0
local lastEvent    = 0
local lastPausedFull = 0
local frameCounter = 0
local lastFpsTime  = 0
local currentSimFps = 0
local peakFrameMs = 0

-- -----------------------------------------------------------------------------
-- Bridge into the Simulator Scripting Engine (SSE)
--
-- net.dostring_in("mission", ...) runs in the mission's *trigger* Lua state. Live testing on DCS 2.9
-- showed that state has no world/coalition/timer/env and no Foothold `bc`; its only way into the
-- scripting engine is a_do_script() — the same thing a trigger "DO SCRIPT" action (and DCSServerBot)
-- uses. So every collector call is wrapped: the trigger state runs a_do_script(code); the code runs in
-- the SSE under pcall, then hands its string result back with the SSE's own
-- net.dostring_in("mission", "string.__dcsmm_out = ...") — live probes showed the SSE is a separate Lua
-- state (no shared tables, a_do_script returns nil) that does have net.dostring_in. The trigger state
-- then returns `string.__dcsmm_out` to the hook. The shared-table / return-value paths remain as
-- fallbacks for DCS builds where both run in one state.
--
-- Returns (result, ok) like net.dostring_in. Errors inside the SSE come back as ok=false.
-- IMPORTANT: NEVER call net.dostring_in("server", ...) from a GameGUI hook — it causes a
-- C++ 0xC0000005 access violation in DCS_server.exe.
-- -----------------------------------------------------------------------------
local SSE_ERR_PREFIX = "__DCSMM_ERR:"
local SSE_NO_BRIDGE = "__DCSMM_NOBRIDGE"
local bridgeWarned = false

-- One-time, read-only probes (logged to dcs.log) to find a working way to read data back out of
-- the scripting engine. Nothing here changes mission state.
local bridgeProbed = false
local function probeBridge()
    if bridgeProbed then return end
    bridgeProbed = true
    -- 1) Every global visible in the trigger state ("mission" for net.dostring_in)
    local keys, okK = net.dostring_in("mission",
        "local t = {} for k, v in pairs(_G) do t[#t + 1] = tostring(k) .. ':' .. type(v) end table.sort(t) return table.concat(t, ' ')")
    logInfo("Bridge probe (trigger state globals, ok=" .. tostring(okK) .. "): " .. string.sub(tostring(keys), 1, 3500))
    -- 2) From INSIDE the scripting engine, report what it can see via env.info. If no
    --    "SSE probe" line appears in dcs.log, a_do_script did not run our code at all.
    local sseProbe = "pcall(function() env.info('[DCSMovingMap] SSE probe: world=' .. type(world)"
        .. " .. ' bc=' .. type(bc) .. ' net=' .. type(net)"
        .. " .. ' net.dostring_in=' .. type(net and net.dostring_in)"
        .. " .. ' timer.scheduleFunction=' .. type(timer and timer.scheduleFunction)"
        .. " .. ' trigger.action.setUserFlag=' .. type(trigger and trigger.action and trigger.action.setUserFlag)"
        .. " .. ' getfenv=' .. type(getfenv) .. ' debug=' .. type(debug) .. ' loadstring=' .. type(loadstring)"
        .. " .. ' string.__dcsmm_mark=' .. tostring(string.__dcsmm_mark)) end)"
    local res, okP = net.dostring_in("mission",
        "string.__dcsmm_mark = 'trigger-side' "
        .. "if type(a_do_script) ~= 'function' then return 'no a_do_script' end "
        .. "local r = a_do_script(" .. string.format("%q", sseProbe) .. ") "
        .. "string.__dcsmm_mark = nil "
        .. "return 'a_do_script returned ' .. type(r)")
    logInfo("Bridge probe (a_do_script call, ok=" .. tostring(okP) .. "): " .. tostring(res)
        .. " — look for a matching '[DCSMovingMap] SSE probe:' line from the scripting engine")
end

local function sseCall(code)
    local inner = "local __ok, __r = pcall(function() " .. code .. "\nend) "
        .. "local __out "
        .. "if __ok then __out = (__r == nil) and '' or tostring(__r) "
        .. "else __out = '" .. SSE_ERR_PREFIX .. "' .. tostring(__r) end "
        -- The scripting engine is a separate Lua state (confirmed live), so hand the result back to the
        -- trigger state with the engine's own net.dostring_in; the trigger state picks it up below.
        .. "if net and net.dostring_in then "
        .. "net.dostring_in('mission', 'string.__dcsmm_out = ' .. string.format('%q', __out)) "
        .. "end "
        .. "string.__dcsmm_out = __out "
        .. "return __out"
    local outer = "if type(a_do_script) ~= 'function' then return '" .. SSE_ERR_PREFIX .. "a_do_script unavailable' end "
        .. "string.__dcsmm_out = nil "
        .. "local __r = a_do_script(" .. string.format("%q", inner) .. ") "
        .. "local __v = string.__dcsmm_out "
        .. "string.__dcsmm_out = nil "
        .. "if __v == nil and __r ~= nil then __v = tostring(__r) end "
        .. "if __v == nil then return '" .. SSE_NO_BRIDGE .. "' end "
        .. "return __v"
    local res, ok = net.dostring_in("mission", outer)
    if not ok then return res, false end
    if type(res) ~= "string" then return res, false end
    if res == SSE_NO_BRIDGE then
        if not bridgeWarned then
            bridgeWarned = true
            logInfo("WARN: a_do_script ran but its result is not visible from the trigger state (no shared string table); collector data cannot be read.")
            pcall(probeBridge)
        end
        return "", false
    end
    if res:sub(1, #SSE_ERR_PREFIX) == SSE_ERR_PREFIX then
        return res:sub(#SSE_ERR_PREFIX + 1), false
    end
    return res, true
end

local function ensureMissionInjected()
    local res, ok = sseCall(MISSION_COLLECTOR_LUA)
    -- Success only when the collector itself reports "OK": a "NO_SSE: missing ..." result means this
    -- Lua state does not expose the scripting engine (logged once so it is visible in dcs.log).
    if ok and res == "OK" then
        missionInjected = true
        lastInjectErr = nil
        logInfo("Mission collector injected into the scripting engine (via a_do_script).")
        lastDrawing = nil -- first eligible frame, even if process uptime is under a minute
        return true
    else
        local errMsg = "Mission collector inject failed (ok=" .. tostring(ok) .. "): " .. tostring(res)
        if lastInjectErr ~= errMsg then
            lastInjectErr = errMsg
            logInfo(errMsg)
        end
        return false
    end
end

local function collectHookFallbackMeta()
    local theatre = "Caucasus"
    local startTime = 0
    local weather = nil
    pcall(function()
        if DCS.getCurrentMission then
            local cm = DCS.getCurrentMission()
            local m = cm and cm.mission
            if m then
                if m.theatre and m.theatre ~= "" then theatre = tostring(m.theatre) end
                if type(m.start_time) == "number" then startTime = m.start_time end
                if type(m.weather) == "table" then
                    local w = m.weather
                    local wind = (w.wind and w.wind.atGround) or {}
                    local windSpd = tonumber(wind.speed) or 0
                    local windDir = ((tonumber(wind.dir) or 0) + 180) % 360
                    local tempC = (w.season and tonumber(w.season.temperature)) or 20
                    local qnhMm = tonumber(w.qnh) or 760
                    local cloudBaseM = (w.clouds and tonumber(w.clouds.base)) or 0
                    weather = {
                        windDir = math.floor(windDir + 0.5),
                        windKts = math.floor(windSpd * 1.94384 + 0.5),
                        tempC = math.floor(tempC * 10 + 0.5) / 10,
                        qnhHpa = math.floor(qnhMm * 1.33322 + 0.5),
                        qnhInHg = math.floor((qnhMm / 25.4) * 100 + 0.5) / 100,
                        cloudBaseFt = math.floor(cloudBaseM * 3.28084 + 0.5),
                    }
                end
            end
        end
    end)
    local mTime = 0
    pcall(function() mTime = DCS.getModelTime() or 0 end)
    return {
        theatre = theatre,
        startTime = startTime,
        missionTime = mTime,
        weather = weather,
    }
end

-- A slot's unit name, group name and aircraft type. slotID is the unit id, with "_2" etc.
-- for a multi-crew seat; Combined Arms and other non-aircraft slots have no unit and match nothing.
local function slotDetails(slotID)
    local unitId = tostring(slotID or ""):match("^(%d+)")
    local function prop(key)
        if not unitId or not key or not DCS.getUnitProperty then return "" end
        local ok, v = pcall(DCS.getUnitProperty, unitId, key)
        if ok and v ~= nil then return tostring(v) end
        return ""
    end
    local slot = { unit = prop(DCS.UNIT_NAME):lower(), group = prop(DCS.UNIT_GROUPNAME):lower(), type = prop(DCS.UNIT_TYPE) }
    if slot.type == "" and unitId and DCS.getUnitType then
        local ok, t = pcall(DCS.getUnitType, unitId)
        if ok and t ~= nil then slot.type = tostring(t) end
    end
    return slot
end

local function collectPlayers()
    local list = {}
    local ok, ids = pcall(net.get_player_list)
    if not ok or not ids then return list end
    for _, pid in ipairs(ids) do
        local okP, info = pcall(net.get_player_info, pid)
        if okP and info and tostring(pid) ~= "1" then
            local side = "neutral"
            if info.side == 1 then side = "red"
            elseif info.side == 2 then side = "blue" end
            list[#list + 1] = {
                id = pid,
                ucid = tostring(info.ucid or ""),
                name = info.name or ("Player " .. tostring(pid)),
                coalition = side,
                slot = tostring(info.slot or ""),
                aircraft = side ~= "neutral" and slotDetails(info.slot).type or nil,
                ping = info.ping or 0,
            }
        end
    end
    return list
end

-- When a collector call returns nothing or fails, find out why (once per distinct reason) instead of
-- silently re-injecting every few seconds. Returns true if the collector table is still present, so
-- the caller only re-injects when it is really gone.
local lastCollectorDiag = nil
local function diagnoseCollector(where, raw, ok)
    local probe, okProbe = sseCall(
        "return type(_G.__DCSMovingMap) .. ',' .. type(_G.__DCSMovingMap and _G.__DCSMovingMap.getMeta) .. ',' .. type(world) .. ',' .. type(_G.bc)")
    local msg = where .. " returned ok=" .. tostring(ok) .. " result=" .. string.sub(tostring(raw), 1, 400)
        .. " | probe(collector,getMeta,world,bc)=" .. tostring(probe) .. " probeOk=" .. tostring(okProbe)
    if msg ~= lastCollectorDiag then
        lastCollectorDiag = msg
        logInfo("Collector diagnostic: " .. msg)
    end
    return okProbe and type(probe) == "string" and probe:sub(1, 5) == "table"
end

local function pushMeta()
    local missionMeta = nil
    if not missionInjected then
        ensureMissionInjected()
    end
    if missionInjected then
        local metaJson, ok = sseCall("return _G.__DCSMovingMap and _G.__DCSMovingMap.getMeta() or ''")
        if ok and metaJson and metaJson ~= "" then
            local okDec, decoded = pcall(net.json2lua, metaJson)
            if okDec and type(decoded) == "table" then
                missionMeta = decoded
            end
        else
            if not diagnoseCollector("getMeta", metaJson, ok) then
                missionInjected = false
            end
        end
    end

    -- Always fall back to DCS Hook API metadata so the server NEVER drops offline while paused/loading
    if not missionMeta then
        missionMeta = collectHookFallbackMeta()
    end

    local missionName = "Unknown Mission"
    pcall(function()
        local mn = DCS.getMissionName()
        if mn and mn ~= "" then missionName = mn end
    end)
    -- Full path of the loaded .miz: weather votes and real weather change this file
    local okMf, missionFile = pcall(DCS.getMissionFilename)
    if not okMf or type(missionFile) ~= "string" then missionFile = nil end

    sendJsonPacket({
        type = "meta",
        serverName = cfg.serverName,
        missionName = missionName,
        missionFile = missionFile,
        -- Fallback metadata has no collector classification. Preserve nil in that case.
        coalitionSlots = true,
        isFoothold = missionMeta.isFoothold,
        theatre = missionMeta.theatre or "Caucasus",
        missionTime = missionMeta.missionTime or 0,
        startTime = missionMeta.startTime or 0,
        simFps = currentSimFps,
        hookMs = socket.gettime and peakFrameMs or nil,
        paused = (DCS.getPause() == true),
        blueBullseye = missionMeta.blueBullseye,
        redBullseye = missionMeta.redBullseye,
        weather = missionMeta.weather,
        players = collectPlayers(),
    })
    peakFrameMs = 0
end

local function pushFoothold()
    local raw, ok = sseCall("return _G.__DCSMovingMap and _G.__DCSMovingMap.getFoothold() or ''")
    if not ok or not raw or raw == "" then return end
    local okDec, fh = pcall(net.json2lua, raw)
    if not okDec or type(fh) ~= "table" then return end

    -- Send Foothold overview (economy, connections, JTACs, CSARs, side missions)
    sendJsonPacket({
        type = "foothold_meta",
        blueCredits = fh.blueCredits or 0,
        redCredits = fh.redCredits or 0,
        connections = fh.connections or {},
        playerContributions = fh.playerContributions or {},
        jtacs = fh.jtacs or {},
        csars = fh.csars or {},
        sideMissions = fh.sideMissions or {},
        ctldCrates = fh.ctldCrates or {},
        supportHints = fh.supportHints or {},
    })

    -- Send Foothold zones in safe UDP batches
    local zones = fh.zones or {}
    local totalZones = #zones
    if totalZones > 0 then
        local bSize = math.max(5, math.min(cfg.batchSize or 20, 15))
        local totalBatches = math.ceil(totalZones / bSize)
        local bId = nextSeq()
        for b = 1, totalBatches do
            local chunk = {}
            local sIdx = (b - 1) * bSize + 1
            local eIdx = math.min(totalZones, b * bSize)
            for i = sIdx, eIdx do
                chunk[#chunk + 1] = zones[i]
            end
            sendJsonPacket({
                type = "foothold_zones",
                batchId = bId,
                batchIndex = b,
                batchTotal = totalBatches,
                items = chunk,
            })
        end
    end
end

local function pushCategory(msgType, fnCall, extraFields)
    local raw, ok = sseCall("return _G.__DCSMovingMap and " .. fnCall .. " or ''")
    if ok and raw and raw ~= "" then
        if msgType == "events" then
            local dropped = raw:match("^dropped=(%d+)\n")
            if dropped then
                logError("Event queue overflow: dropped " .. dropped .. " events")
                raw = raw:gsub("^dropped=%d+\n", "")
            end
        end
        sendRawBatchLines(msgType, raw, extraFields)
    elseif not ok then
        if not diagnoseCollector(fnCall, raw, ok) then
            missionInjected = false
        end
    end
end

-- The relay can restart while DCS is paused. Refresh on real time in both modes.
local function pushMapLayersIfDue(now)
    if lastDrawing and now - lastDrawing < cfg.drawingInterval then return false end
    lastDrawing = now
    pushCategory("drawings", "(_G.__DCSMovingMap.getDrawings and _G.__DCSMovingMap.getDrawings(20) or '[]')")
    pushCategory("weather_grid", "(_G.__DCSMovingMap.getWindGrid and _G.__DCSMovingMap.getWindGrid() or '[]')")
    return true
end

-- Check every supplied identifier on the same roster entry. A callsign is never a player number.
local function findPlayerId(cmd)
    local ok, ids = pcall(net.get_player_list)
    if not ok or not ids then return nil end
    local uid = tostring(cmd.targetUcid or ""):lower()
    local name = tostring(cmd.targetName or ""):lower()
    if uid == "" and name == "" then return nil end
    local found = nil
    for _, pid in ipairs(ids) do
        local okP, info = pcall(net.get_player_info, pid)
        if pid ~= 1 and okP and info
            and (not cmd.targetId or tostring(pid) == tostring(cmd.targetId))
            and (uid == "" or tostring(info.ucid or ""):lower() == uid)
            and (name == "" or tostring(info.name or ""):lower() == name) then
            if found then return nil end
            found = pid
        end
    end
    return found
end

local function pollIncomingCommands()
    if not cmdUdp then return end
    for _ = 1, 10 do
        -- Ask for the largest datagram; older LuaSocket builds still cap this at 8 KB,
        -- which is why the Command Center splits sync_bans into small parts.
        local data = cmdUdp:receive(65507)
        if not data then break end
        local okDec, cmd = pcall(net.json2lua, data)
        if okDec and type(cmd) == "table" then
            if cmd.serverId ~= cfg.serverId then
                logDebug("Dropped command for another server.")
            elseif cfg.token and cfg.token ~= "" and cmd.token ~= cfg.token then
                logDebug("Dropped unauthorized command packet.")
            else
                local action = cmd.command
                -- Result reported back to the Command Center when the command carries a cmdId
                local ackOk, ackDetail = true, nil
                if cmd.missionSession and cmd.missionSession ~= missionSession then
                    ackOk, ackDetail = false, "Mission changed. Command cancelled."
                elseif action == "send_chat" and cmd.message then
                    local okSend, sent = pcall(net.send_chat, tostring(cmd.message), true)
                    if not okSend or sent == false then ackOk, ackDetail = false, "Chat failed" end
                elseif action == "send_chat_to" and cmd.message then
                    local pid = findPlayerId(cmd)
                    if pid then
                        local okSend, sent = pcall(net.send_chat_to, tostring(cmd.message), pid)
                        if not okSend or sent == false then ackOk, ackDetail = false, "Private chat failed" end
                    else
                        ackOk, ackDetail = false, "Player not found or ambiguous"
                    end
                elseif action == "broadcast" and cmd.message then
                    -- trigger.action lives in the scripting engine too, so this must go through the bridge
                    local dur = tonumber(cmd.duration) or 15
                    local okHud, _, shown = pcall(sseCall, "trigger.action.outText(" .. string.format("%q", tostring(cmd.message)) .. ", " .. tostring(dur) .. ", false) return ''")
                    if not okHud or not shown then ackOk, ackDetail = false, "Banner unconfirmed. Chat may have been delivered." end
                    -- Chat shows one line per message
                    for line in tostring(cmd.message):gmatch("[^\n]+") do
                        local okSend, sent = pcall(net.send_chat, line, true)
                        if not okSend or sent == false then ackOk, ackDetail = false, "Chat failed. Banner may have been delivered." end
                    end
                elseif action == "kick" then
                    local pid = findPlayerId(cmd)
                    if pid then
                        local okK, errK = pcall(net.kick, pid, tostring(cmd.reason or "Kicked by server admin"))
                        if okK and errK ~= false then
                            logInfo("Kicked player " .. tostring(pid))
                        else
                            ackOk, ackDetail = false, "Kick failed: " .. tostring(errK)
                        end
                    else
                        ackOk, ackDetail = false, "Player not found or ambiguous"
                    end
                elseif action == "spectate" then
                    local pid = findPlayerId(cmd)
                    if pid then
                        local okS, errS = pcall(net.force_player_slot, pid, 0, "")
                        if okS and errS ~= false then
                            logInfo("Moved player to spectators: " .. tostring(pid))
                        else
                            ackOk, ackDetail = false, "Move to spectators failed: " .. tostring(errS)
                        end
                    else
                        ackOk, ackDetail = false, "Player not found or ambiguous"
                    end
                elseif action == "ban_ucid" and cmd.ucid then
                    local ucid = tostring(cmd.ucid):lower()
                    local entry = banEntry(cmd.reason, cmd.expiresAt)
                    if not expired(entry) then
                        bannedUcids[ucid] = entry
                        local pid = findPlayerId({ targetUcid = ucid })
                        if pid then pcall(net.kick, pid, "Banned: " .. entry.reason) end
                        logInfo("Added UCID ban: " .. ucid)
                    end
                elseif action == "unban_ucid" and cmd.ucid then
                    bannedUcids[tostring(cmd.ucid):lower()] = nil
                    logInfo("Removed UCID ban: " .. tostring(cmd.ucid))
                elseif action == "sync_bans" and type(cmd.bans) == "table" then
                    local parts = tonumber(cmd.parts) or 1
                    if parts <= 1 then
                        local fresh = {}
                        for ucid, reason in pairs(cmd.bans) do
                            fresh[tostring(ucid):lower()] = banEntry(reason, cmd.expiries and cmd.expiries[ucid])
                        end
                        bannedUcids = fresh
                        pendingBanSync = nil
                        logDebug("Synced UCID ban list.")
                    else
                        -- Multi-part sync: stage all parts, then swap atomically. If a part is lost,
                        -- the previous complete list stays active until the next sync.
                        local sid = tostring(cmd.syncId)
                        if not pendingBanSync or pendingBanSync.id ~= sid then
                            pendingBanSync = { id = sid, parts = parts, got = {}, count = 0, bans = {} }
                        end
                        local part = tonumber(cmd.part) or 1
                        if not pendingBanSync.got[part] then
                            pendingBanSync.got[part] = true
                            pendingBanSync.count = pendingBanSync.count + 1
                            for ucid, reason in pairs(cmd.bans) do
                                pendingBanSync.bans[tostring(ucid):lower()] = banEntry(reason, cmd.expiries and cmd.expiries[ucid])
                            end
                        end
                        if pendingBanSync.count >= pendingBanSync.parts then
                            bannedUcids = pendingBanSync.bans
                            pendingBanSync = nil
                            logDebug("Synced UCID ban list (" .. tostring(parts) .. " parts).")
                        end
                    end
                elseif action == "sync_slot_rules" then
                    -- Stage every part, then swap rules and allow list together. If a part is lost,
                    -- the previous complete set stays active until the next sync (every minute).
                    local sid = tostring(cmd.syncId)
                    if not pendingSlotSync or pendingSlotSync.id ~= sid then
                        pendingSlotSync = { id = sid, parts = tonumber(cmd.parts) or 1, got = {}, count = 0, rules = {}, allow = {} }
                    end
                    local part = tonumber(cmd.part) or 1
                    if not pendingSlotSync.got[part] then
                        pendingSlotSync.got[part] = true
                        pendingSlotSync.count = pendingSlotSync.count + 1
                        if type(cmd.rules) == "table" then
                            for _, r in ipairs(cmd.rules) do
                                if type(r) == "table" and type(r.pattern) == "string" and r.pattern ~= "" then
                                    local rules = pendingSlotSync.rules
                                    rules[#rules + 1] = {
                                        id = tostring(r.id),
                                        field = tostring(r.field or "group"),
                                        pattern = r.pattern:lower(),
                                        message = tostring(r.message or "[Slots] This slot is reserved."),
                                    }
                                end
                            end
                        end
                        if type(cmd.allow) == "table" then
                            for ucid, ids in pairs(cmd.allow) do
                                local set = {}
                                for rid in tostring(ids):gmatch("[^,]+") do set[rid] = true end
                                pendingSlotSync.allow[tostring(ucid)] = set
                            end
                        end
                    end
                    if pendingSlotSync.count >= pendingSlotSync.parts then
                        if #pendingSlotSync.rules ~= #slotRules then
                            logInfo("Reserved slots: " .. tostring(#pendingSlotSync.rules) .. " rule(s) active.")
                        end
                        slotRules = pendingSlotSync.rules
                        slotAllowed = pendingSlotSync.allow
                        pendingSlotSync = nil
                    end
                elseif action == "sync_chat_filter" then
                    -- Same staging as the other lists: the old filter stays until every part is in
                    local sid = tostring(cmd.syncId)
                    if not pendingFilterSync or pendingFilterSync.id ~= sid then
                        pendingFilterSync = { id = sid, parts = tonumber(cmd.parts) or 1, got = {}, count = 0, words = {} }
                    end
                    local part = tonumber(cmd.part) or 1
                    if not pendingFilterSync.got[part] then
                        pendingFilterSync.got[part] = true
                        pendingFilterSync.count = pendingFilterSync.count + 1
                        if type(cmd.words) == "table" then
                            for _, w in ipairs(cmd.words) do addFilterWord(pendingFilterSync.words, w) end
                        end
                    end
                    if pendingFilterSync.count >= pendingFilterSync.parts then
                        local was = chatFilter.enabled
                        chatFilter = {
                            enabled = cmd.enabled == true,
                            mode = (cmd.mode == "block") and "block" or "censor",
                            warn = tostring(cmd.warn or ""),
                            words = pendingFilterSync.words,
                        }
                        pendingFilterSync = nil
                        if chatFilter.enabled ~= was then
                            logInfo("Chat filter " .. (chatFilter.enabled and ("on, " .. tostring(#chatFilter.words) .. " word(s)") or "off") .. ".")
                        end
                    end
                elseif action == "load_mission" and cmd.missionPath then
                    logInfo("Loading mission: " .. tostring(cmd.missionPath))
                    local okL, resL = pcall(net.load_mission, tostring(cmd.missionPath))
                    if not okL or resL == false then
                        ackOk, ackDetail = false, "DCS refused to load " .. tostring(cmd.missionPath) .. (okL and "" or (": " .. tostring(resL)))
                    end
                elseif action == "check_mission" then
                    local okF, fname = pcall(DCS.getMissionFilename)
                    if not cmd.missionSession or not okF or not fname or fname == "" or fname ~= cmd.expectedFile then
                        ackOk, ackDetail = false, "Cannot confirm the loaded mission."
                    end
                elseif action == "restart_mission" then
                    local okF, fname = pcall(DCS.getMissionFilename)
                    if cmd.expectedFile and (not okF or fname ~= cmd.expectedFile) then
                        ackOk, ackDetail = false, "Mission file changed. Restart cancelled."
                    elseif okF and fname and fname ~= "" then
                        logInfo("Restarting current mission: " .. tostring(fname))
                        local okL, resL = pcall(net.load_mission, fname)
                        if not okL or resL == false then
                            ackOk, ackDetail = false, "DCS refused to reload " .. tostring(fname)
                        end
                    else
                        ackOk, ackDetail = false, "No mission is loaded"
                    end
                elseif action == "set_chat_prefix" and type(cmd.prefix) == "string" then
                    local p = cmd.prefix
                    -- 1 to 3 symbols, no letters, digits or spaces (the Command Center checks this too)
                    if #p >= 1 and #p <= 3 and not p:find("[%w%s]") then
                        if p ~= chatPrefix then logInfo("Chat command prefix: " .. p) end
                        chatPrefix = p
                    else
                        ackOk, ackDetail = false, "Invalid chat prefix"
                    end
                elseif action == "set_pause" then
                    local okP = pcall(DCS.setPause, cmd.paused == true)
                    if not okP then ackOk, ackDetail = false, "Pause command failed" end
                elseif action ~= "send_chat" and action ~= "broadcast" and action ~= "ban_ucid"
                    and action ~= "unban_ucid" and action ~= "sync_bans" then
                    ackOk, ackDetail = false, "Unknown or incomplete command: " .. tostring(action)
                end
                if cmd.cmdId ~= nil then
                    sendJsonPacket({
                        type = "cmd_ack",
                        cmdId = tostring(cmd.cmdId),
                        action = tostring(action),
                        ok = ackOk,
                        detail = ackDetail,
                    })
                end
            end
        end
    end
end

-- =============================================================================
-- DCS Server Callbacks
-- =============================================================================
local callbacks = {}

function callbacks.onPlayerTryConnect(addr, name, ucid, playerID)
    if not DCS.isServer() then return end
    local key = tostring(ucid or ""):lower()
    local entry = bannedUcids[key]
    if entry and expired(entry) then
        bannedUcids[key] = nil
        return
    end
    if entry then
        logInfo("Blocked banned player " .. tostring(name) .. " (" .. tostring(ucid) .. ")")
        return false, "Banned: " .. entry.reason
    end
end

-- Returns the rule that keeps this player out of this slot, or nil to let them in
local function reservedSlotRefusal(playerID, side, slotID)
    if #slotRules == 0 or playerID == 1 then return nil end
    if side == 0 or slotID == nil or slotID == "" then return nil end -- going to spectators
    local okI, info = pcall(net.get_player_info, playerID)
    local ucid = (okI and info and tostring(info.ucid or "") or ""):lower()
    local mine = slotAllowed[ucid]
    -- Coalition access and aircraft reservations must both pass.
    for _, rule in ipairs(slotRules) do
        if rule.field == "coalition" and tonumber(rule.pattern) == tonumber(side) then
            if not (mine and mine[rule.id]) then return rule end
        end
    end
    local slot = slotDetails(slotID)
    local refusal = nil
    for _, rule in ipairs(slotRules) do
        local value = (slot[rule.field] or ""):lower()
        if value ~= "" and value:find(rule.pattern, 1, true) then
            if mine and mine[rule.id] then return nil end -- one matching rule that lets them in is enough
            refusal = refusal or rule
        end
    end
    if refusal then
        local name = okI and info and info.name or ("player " .. tostring(playerID))
        logInfo("Reserved slot: kept " .. tostring(name) .. " out of " .. (slot.group ~= "" and slot.group or tostring(slotID)))
    end
    return refusal
end

function callbacks.onPlayerTryChangeSlot(playerID, side, slotID)
    if not DCS.isServer() then return end
    -- Return nothing to allow: an explicit true would stop other hooks (DCSServerBot's) from deciding.
    -- An error here must never decide either, so it lets the player in.
    local ok, refusal = pcall(reservedSlotRefusal, playerID, side, slotID)
    if ok and refusal then
        pcall(net.send_chat_to, refusal.message, playerID)
        return false
    end
end

-- Chat filter matching. Lower case plus common look-alikes (0 for o, 3 for e, @ for a, ...), one
-- character for one, so a match's position is the same in the original message.
-- ("!" and "|" are left out: they usually end a sentence or separate words, not spell one)
local LOOKALIKE = { ["0"] = "o", ["1"] = "i", ["3"] = "e", ["4"] = "a", ["5"] = "s", ["7"] = "t", ["8"] = "b",
    ["@"] = "a", ["$"] = "s" }
local function normalizeChat(text)
    return (text:lower():gsub("[01345780@%$]", LOOKALIKE))
end

-- A filter word: letters, digits and single spaces; a trailing * also matches longer words ("noob*")
addFilterWord = function(list, raw)
    local w = tostring(raw or "")
    local prefix = w:sub(-1) == "*"
    if prefix then w = w:sub(1, -2) end
    w = normalizeChat(w)
    if #w < 2 or #w > 40 or w:find("[^%w ]") then return end
    list[#list + 1] = prefix and ("%f[%w]" .. w .. "%w*") or ("%f[%w]" .. w .. "%f[%W]")
end

-- Returns the message with every match starred out and how many matches, or nil when it's clean
local function filterChat(text)
    local norm = normalizeChat(text)
    local hits, starred = 0, text
    for _, pat in ipairs(chatFilter.words) do
        local init = 1
        while true do
            local a, b = norm:find(pat, init)
            if not a then break end
            hits = hits + 1
            starred = starred:sub(1, a - 1) .. string.rep("*", b - a + 1) .. starred:sub(b + 1)
            init = b + 1
        end
    end
    if hits == 0 then return nil end
    return starred, hits
end

function callbacks.onPlayerTrySendChat(playerID, msg, all)
    if not DCS.isServer() then return end
    -- Trust the host identity only. Player-authored prefixes still go through moderation.
    if playerID == 1 then return end
    if not msg or msg == "" then return end
    local trimmed = tostring(msg):match("^%s*(.-)%s*$") or ""
    if trimmed == "" then return end
    local page = chatPrefix .. "911"
    local isPage = trimmed == page or (trimmed:sub(1, #page) == page and trimmed:sub(#page + 1, #page + 1):match("%s"))
    local ok, info = pcall(net.get_player_info, playerID)
    if ok and info then
        local side = "neutral"
        if info.side == 1 then side = "red"
        elseif info.side == 2 then side = "blue" end
        local isCmd = trimmed:sub(1, #chatPrefix) == chatPrefix
        -- Our own link command: hidden from public chat, and never filtered (a hex code like
        -- BADA55 reads as a word once look-alikes are applied). With another prefix, "-linkme"
        -- belongs to DCSServerBot and is left for it.
        local linkCmd = chatPrefix .. "linkme"
        local isLink = trimmed:lower():sub(1, #linkCmd) == linkCmd
        -- The filter never decides on an error: the message then goes through as typed
        local starred = nil
        if not isPage and not isLink and chatFilter.enabled and #chatFilter.words > 0 then
            local okF, res = pcall(filterChat, trimmed)
            if okF then starred = res end
        end
        sendJsonPacket({
            type = "chat",
            author = info.name or ("Player " .. tostring(playerID)),
            ucid = tostring(info.ucid or ""),
            coalition = side,
            all = (all == true and not isPage),
            isCommand = isCmd,
            -- What was filtered out is never sent on, so it can't reach Discord or the chat log
            message = starred or trimmed,
            filtered = starred and chatFilter.mode or nil,
        })
        if starred then
            if chatFilter.warn ~= "" then pcall(net.send_chat_to, chatFilter.warn, playerID) end
            if chatFilter.mode == "block" then return "" end
            return starred
        end
        if isLink then return "" end
    end
    if isPage then return "" end
end

function callbacks.onPlayerConnect(id)
    if not DCS.isServer() then return end
    local ok, info = pcall(net.get_player_info, id)
    if ok and info and info.name then
        sendJsonPacket({
            type = "events",
            items = {
                {
                    id = nextSeq(),
                    t = DCS.getModelTime() or 0,
                    kind = "player_join",
                    actor = info.name,
                    ucid = tostring(info.ucid or ""),
                    actorCoalition = "neutral",
                },
            },
        })
    end
end

-- The player has finished loading and is in the slot screen: the moment a welcome message can be read
function callbacks.onPlayerStart(id)
    if not DCS.isServer() or id == 1 then return end
    local ok, info = pcall(net.get_player_info, id)
    if ok and info then
        sendJsonPacket({
            type = "player_ready",
            id = id,
            name = tostring(info.name or ("Player " .. tostring(id))),
            ucid = tostring(info.ucid or ""),
        })
    end
end

function callbacks.onMissionLoadEnd()
    if not DCS.isServer() then return end
    logInfo("Mission loaded — resetting map state & injecting collector.")
    -- Also stamp batches so a lost reset datagram cannot mix two loads of the same file.
    local now = socket.gettime and socket.gettime() or os.time()
    missionSession = math.max(missionSession + 1, math.floor(now * 1000))
    missionInjected = false
    lastInjectErr = nil
    lastAir, lastWeapon, lastGround, lastMeta, lastStatic, lastFoothold, lastEvent, lastPausedFull = 0, 0, 0, 0, 0, 0, 0, 0
    lastDetect, lastDrawing = 0, nil

    local okMf, missionFile = pcall(DCS.getMissionFilename)
    sendJsonPacket({
        type = "mission_reset",
        serverName = cfg.serverName,
        missionName = DCS.getMissionName() or "Loading...",
        missionFile = (okMf and type(missionFile) == "string") and missionFile or "",
    })

    if ensureMissionInjected() then
        pushMeta()
        pushCategory("units", "_G.__DCSMovingMap.getAirUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "air" })
        pushCategory("units", "_G.__DCSMovingMap.getGroundUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "ground" })
        pushCategory("airbases", "_G.__DCSMovingMap.getAirbases(" .. tostring(cfg.batchSize) .. ")")
        pushCategory("marks", "_G.__DCSMovingMap.getMarks(" .. tostring(cfg.batchSize) .. ")")
        pushFoothold()
    else
        pushMeta()
    end
end

function callbacks.onSimulationStop()
    if not DCS.isServer() then return end
    missionInjected = false
    sendJsonPacket({
        type = "server_offline",
        serverName = cfg.serverName,
    })
end

function callbacks.onPlayerDisconnect(id)
    if not DCS.isServer() then return end
    local ok, info = pcall(net.get_player_info, id)
    if ok and info and info.name then
        sendJsonPacket({
            type = "events",
            items = {
                {
                    id = nextSeq(),
                    t = DCS.getModelTime() or 0,
                    kind = "player_leave",
                    actor = info.name,
                    actorCoalition = "neutral",
                },
            },
        })
    end
end

local lastFrameErrorAt = -1000
local frameBody

function callbacks.onSimulationFrame()
    -- Nothing in here may ever break the server's frame: log (at most every 30 s) and carry on
    local before = socket.gettime and socket.gettime()
    local ok, err = pcall(frameBody)
    if before then peakFrameMs = math.max(peakFrameMs, (socket.gettime() - before) * 1000) end
    if not ok then
        local t = DCS.getRealTime()
        if t - lastFrameErrorAt > 30 then
            lastFrameErrorAt = t
            logError("onSimulationFrame: " .. tostring(err))
        end
    end
end

frameBody = function()
    if not DCS.isServer() then return end
    -- Its own guard: a bad command packet must not stop the telemetry below on every frame
    local okCmd, errCmd = pcall(pollIncomingCommands)
    if not okCmd then
        local t = DCS.getRealTime()
        if t - lastFrameErrorAt > 30 then
            lastFrameErrorAt = t
            logError("pollIncomingCommands: " .. tostring(errCmd))
        end
    end

    local now = DCS.getRealTime()
    local isPaused = (DCS.getPause() == true)

    -- Always keep meta heartbeat alive even when paused (e.g. "pause when empty")
    -- and push a gentle full snapshot every 12s while paused so the F10 Map & Foothold
    -- dashboard remain populated even with 0 players online.
    if isPaused then
        frameCounter, lastFpsTime, currentSimFps = 0, 0, 0
        if now - lastMeta >= math.max(cfg.metaInterval, 4.0) then
            lastMeta = now
            pushMeta()
        end
        if missionInjected and (now - lastPausedFull >= 12.0) then
            lastPausedFull = now
            pushCategory("units", "_G.__DCSMovingMap.getAirUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "air" })
            pushCategory("units", "_G.__DCSMovingMap.getGroundUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "ground" })
            pushCategory("airbases", "_G.__DCSMovingMap.getAirbases(" .. tostring(cfg.batchSize) .. ")")
            pushCategory("marks", "_G.__DCSMovingMap.getMarks(" .. tostring(cfg.batchSize) .. ")")
            pushFoothold()
        elseif missionInjected then
            -- Keep the wind scan off the frame that scans all ground units.
            pushMapLayersIfDue(now)
        end
        return
    end

    frameCounter = frameCounter + 1
    if lastFpsTime == 0 then
        lastFpsTime = now
    elseif now - lastFpsTime >= 2.0 then
        currentSimFps = math.floor((frameCounter / (now - lastFpsTime)) * 10 + 0.5) / 10
        frameCounter = 0
        lastFpsTime = now
    end
    if not missionInjected then
        if now - lastMeta >= 2.0 then
            lastMeta = now
            ensureMissionInjected()
        end
        return
    end

    if now - lastMeta >= cfg.metaInterval then
        lastMeta = now
        pushMeta()
    end

    if now - lastAir >= cfg.airInterval then
        lastAir = now
        pushCategory("units", "_G.__DCSMovingMap.getAirUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "air" })
    end

    if now - lastWeapon >= cfg.weaponInterval then
        lastWeapon = now
        pushCategory("weapons", "_G.__DCSMovingMap.getWeapons(" .. tostring(cfg.batchSize) .. ")")
        pushCategory("lasers", "(_G.__DCSMovingMap.getLasers and _G.__DCSMovingMap.getLasers() or '[]')")
    end

    -- The heavier scans (ground units, detections, drawings, Foothold) never share a frame: one that is
    -- due waits a frame or two rather than stacking onto another and causing a hitch
    local heavyDone = false

    if now - lastGround >= cfg.groundInterval then
        heavyDone = true
        lastGround = now
        pushCategory("units", "_G.__DCSMovingMap.getGroundUnits(" .. tostring(cfg.batchSize) .. ")", { scope = "ground" })
    end

    if now - lastStatic >= cfg.staticInterval then
        lastStatic = now
        pushCategory("airbases", "_G.__DCSMovingMap.getAirbases(" .. tostring(cfg.batchSize) .. ")")
        pushCategory("marks", "_G.__DCSMovingMap.getMarks(" .. tostring(cfg.batchSize) .. ")")
    end

    if not heavyDone and now - lastDetect >= cfg.detectInterval then
        heavyDone = true
        lastDetect = now
        pushCategory("detections", "(_G.__DCSMovingMap.getDetections and _G.__DCSMovingMap.getDetections(40) or '[]')")
    end

    if not heavyDone then heavyDone = pushMapLayersIfDue(now) end

    if not heavyDone and now - lastFoothold >= cfg.footholdInterval then
        lastFoothold = now
        pushFoothold()
    end

    if now - lastEvent >= cfg.eventInterval then
        lastEvent = now
        pushCategory("events", "_G.__DCSMovingMap.drainEvents()")
    end
end

DCS.setUserCallbacks(callbacks)
logInfo("Hook registered for serverId=" .. tostring(cfg.serverId) .. " (" .. tostring(cfg.serverName) .. ")")
