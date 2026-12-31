-- Behaviour test for the DCS hook and its mission collector, outside DCS.
--
--   lua5.1 dcs-hook/test/hook_test.lua [path/to/dcs-moving-map-hook.lua]
--
-- Loads the real hook with the GameGUI API (DCS, net, lfs, LuaSocket) stubbed, lets it inject the real
-- mission collector through a stubbed a_do_script into a stubbed mission world, then drives frames and
-- UDP commands and checks what comes out of the telemetry socket. Exits non-zero on the first failure.

local HOOK_PATH = (arg and arg[1]) or HOOK_PATH or "dcs-hook/dcs-moving-map-hook.lua"
local IS_51 = _VERSION == "Lua 5.1"
math.atan2 = math.atan2 or function(y, x) return math.atan(y, x) end
package.cpath = package.cpath or "" -- absent in some embedded Lua builds

local failures, checks = 0, 0
local function check(cond, what)
    checks = checks + 1
    if not cond then
        failures = failures + 1
        print("FAIL: " .. what)
    end
end

local function loadIn(code, name, env)
    if setfenv then
        local f, err = loadstring(code, name)
        if f and env then setfenv(f, env) end
        return f, err
    end
    return load(code, name, "t", env or _G)
end

-- ---------------------------------------------------------------------------------------------------
-- A minimal JSON encoder for net.lua2json (sorted keys, so packets are predictable)
local function toJson(v)
    local t = type(v)
    if t == "nil" then return "null" end
    if t == "boolean" then return v and "true" or "false" end
    if t == "number" then
        if v == math.floor(v) and math.abs(v) < 1e15 then return string.format("%d", v) end
        return string.format("%.14g", v)
    end
    if t == "string" then
        return '"' .. v:gsub('[%c"\\]', function(c)
            local map = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }
            return map[c] or string.format("\\u%04x", c:byte())
        end) .. '"'
    end
    if t == "table" then
        if #v > 0 or next(v) == nil then
            local parts = {}
            for i = 1, #v do parts[i] = toJson(v[i]) end
            return "[" .. table.concat(parts, ",") .. "]"
        end
        local keys = {}
        for k in pairs(v) do keys[#keys + 1] = tostring(k) end
        table.sort(keys)
        local parts = {}
        for _, k in ipairs(keys) do parts[#parts + 1] = toJson(k) .. ":" .. toJson(v[k]) end
        return "{" .. table.concat(parts, ",") .. "}"
    end
    error("cannot encode " .. t)
end

-- ---------------------------------------------------------------------------------------------------
-- GameGUI side: DCS, net, lfs, LuaSocket
local T = 100            -- DCS.getRealTime
local LOG = {}
local SENT = {}          -- telemetry datagrams, in order
local INBOX = {}         -- command datagrams waiting to be received
local CMD_TABLES = {}    -- datagram text -> decoded table (net.json2lua)
local KICKED = {}
local PAUSE_ERROR = false

-- Aircraft slots by unit id, for reserved-slot checks (DCS.getUnitProperty)
SLOTS = {
    ["601"] = { unit = "Viper 1-1", group = "Viper 1", type = "F-16C_50" },
    ["602"] = { unit = "VIP Hornet 1-1", group = "[VIP] Hornet", type = "FA-18C_hornet" },
    ["603"] = { unit = "Apache 1-1", group = "Apache", type = "AH-64D_BLK_II" },
}
CHATS_TO = {}

local PLAYERS = {
    [1] = { id = 1, name = "Server", ucid = "host" },
    [2] = { id = 2, name = "Maverick", ucid = "ucid-maverick", side = 2, slot = "601" },
}

DCS = {
    isServer = function() return true end,
    getRealTime = function() return T end,
    getModelTime = function() return T - 100 end,
    getPause = function()
        if PAUSE_ERROR then error("boom from getPause") end
        return false
    end,
    getMissionName = function() return "Test Mission" end,
    getMissionFilename = function() return "C:\\Missions\\test.miz" end,
    getCurrentMission = function() return { mission = { theatre = "Caucasus" } } end,
    setPause = function() end,
    setUserCallbacks = function(cb) CALLBACKS = cb end,
    UNIT_NAME = 3, UNIT_TYPE = 4, UNIT_GROUPNAME = 8,
    getUnitProperty = function(id, key)
        local u = SLOTS[tostring(id)]
        if not u then return nil end
        return ({ [3] = u.unit, [4] = u.type, [8] = u.group })[key]
    end,
}

net = {
    log = function(msg) LOG[#LOG + 1] = msg end,
    lua2json = toJson,
    json2lua = function(s)
        -- Decode the collector fields used by the classification tests. Other strings
        -- still exercise the hook's normal metadata fallback / command table handling.
        local campaign = s:match('"isFoothold":(%a+)')
        if campaign then
            return { isFoothold = campaign == "true", missionTime = tonumber(s:match('"missionTime":([%d.]+)')) }
        end
        local t = CMD_TABLES[s]
        if not t then error("not JSON") end
        return t
    end,
    get_player_list = function() return { 1, 2 } end,
    get_player_info = function(id) return PLAYERS[id] end,
    kick = function(id, reason) KICKED[#KICKED + 1] = { id = id, reason = reason } end,
    send_chat = function() end,
    send_chat_to = function(msg, id) CHATS_TO[#CHATS_TO + 1] = { msg = msg, id = id } end,
    force_player_slot = function() end,
    load_mission = function() return true end,
}

-- The trigger state ("mission" for net.dostring_in) shares the string table with the scripting engine,
-- which is how the hook gets results back. Here both are environments in one Lua state.
local SSE_ENV = _G
local function aDoScript(code)
    if not IS_51 then code = code:gsub("%%z", "\\0") end -- %z is gone after Lua 5.1
    local f = loadIn(code, "a_do_script", SSE_ENV)
    if f then pcall(f) end
end
local TRIGGER_ENV = setmetatable({ a_do_script = aDoScript }, { __index = _G })
net.dostring_in = function(state, code)
    local f, err = loadIn(code, "dostring_in", TRIGGER_ENV)
    if not f then return err, false end
    local ok, res = pcall(f)
    if not ok then return tostring(res), false end
    return res, true
end

package.preload.lfs = function() return { writedir = function() return "C:\\Saved Games\\DCS\\" end } end
local boundPort
package.preload.socket = function()
    return {
        udp = function()
            local s = {}
            function s:settimeout() end
            function s:setpeername() return 1 end
            function s:setsockname(_, port) boundPort = port return 1 end
            function s:send(data) SENT[#SENT + 1] = data return #data end
            function s:receive() return table.remove(INBOX, 1) end
            function s:close() end
            return s
        end,
    }
end

-- The hook reads its config with io.open + dofile: hand it one with a token
local CONFIG = { commandPort = 41235, serverId = "test-server", serverName = "Test", token = "s3cret", batchSize = 20 }
local realOpen, realDofile = io and io.open, dofile
io = io or {}
io.open = function(path, mode)
    if tostring(path):find("dcs%-moving%-map%-config%.lua$") then
        return { close = function() end }
    end
    return realOpen and realOpen(path, mode) or nil
end
dofile = function(path)
    if tostring(path):find("dcs%-moving%-map%-config%.lua$") then return CONFIG end
    return realDofile(path)
end

-- ---------------------------------------------------------------------------------------------------
-- Mission side: the scripting engine's world
local COSL = math.cos(math.rad(42))
local HANDLER
world = {
    event = { S_EVENT_SHOT = 1, S_EVENT_HIT = 2, S_EVENT_KILL = 3, S_EVENT_CRASH = 4, S_EVENT_DEAD = 5,
              S_EVENT_EJECTION = 6, S_EVENT_TAKEOFF = 7, S_EVENT_LAND = 8, S_EVENT_PILOT_DEAD = 9,
              S_EVENT_BASE_CAPTURED = 10 },
    addEventHandler = function(h) HANDLER = h end,
    getAirbases = function()
        return { { getDesc = function() return { category = 0 } end, getPoint = function() return { x = 0, y = 20, z = 0 } end,
                   getName = function() return "Senaki-Kolkhi" end, getCoalition = function() return 2 end } }
    end,
    getMarkPanels = function() return {} end,
}
coalition = { side = { NEUTRAL = 0, RED = 1, BLUE = 2 }, getMainRefPoint = function() return nil end }
coord = { LOtoLL = function(p) return 42 + p.x / 111320, 42 + p.z / (111320 * COSL), p.y end }
timer = { getTime = function() return T - 100 end, getAbsTime = function() return 43200 + T end }
env = { info = function() end, mission = {
    drawings = { layers = {
        { name = "Blue", visible = true, objects = {
            { primitiveType = "Line", mapX = 1000, mapY = 2000, points = { { x = 0, y = 0 }, { x = 500, y = 500 } },
              colorString = "0x0000ffff", thickness = 4, style = "dash", closed = false },
            { primitiveType = "TextBox", mapX = 0, mapY = 0, text = "FARP North", fontSize = 14, colorString = "0xffffffff" },
        } },
        { name = "Red", visible = false, objects = { { primitiveType = "TextBox", mapX = 0, mapY = 0, text = "hidden layer" } } },
    } },
    triggers = { zones = { { name = "CAP zone", x = 10000, y = 10000, radius = 20000, type = 0, color = { 1, 0, 0, 0.15 } } } },
    weather = { clouds = { base = 1200, thickness = 800, density = 6 }, visibility = { distance = 80000 } },
} }
land = { getHeight = function() return 20 end }
atmosphere = {
    getWind = function() return { x = 5, y = 0, z = -5 } end,
    getTemperatureAndPressure = function(p) return 288.15 - 0.0065 * p.y, 101325 end,
}
Object = { Category = { UNIT = 1, WEAPON = 2 }, getCategory = function(o) return o.cat or 1 end }
Controller = { Detection = { VISUAL = 1, OPTIC = 2, RADAR = 4, IRST = 8, RWR = 16, DLINK = 32 } }
Unit = { SensorType = { OPTIC = 0, RADAR = 1, IRST = 2, RWR = 3 } }
Group = { Category = { AIRPLANE = 0, HELICOPTER = 1, GROUND = 2, SHIP = 3, TRAIN = 4 } }
StaticObject = {}
Airbase = { Category = { AIRDROME = 0, HELIPAD = 1, SHIP = 2 } }

local function mkUnit(id, name, typeName, side, pos, opts)
    opts = opts or {}
    local u = {}
    function u:isExist() return true end
    function u:isActive() return true end
    function u:getID() return id end
    function u:getName() return name end
    function u:getTypeName() return typeName end
    function u:getCoalition() return side end
    function u:getPlayerName() return opts.player end
    function u:inAir() return opts.player ~= nil end
    function u:getPoint() return { x = pos.x, y = pos.y, z = pos.z } end
    function u:getPosition() return { p = u:getPoint(), x = { x = 1, y = 0, z = 0 }, y = { x = 0, y = 1, z = 0 }, z = { x = 0, y = 0, z = 1 } } end
    function u:getVelocity() return opts.vel or { x = 0, y = 0, z = 0 } end
    function u:getFuel() return 0.75 end
    function u:getLife() return 10 end
    function u:getLife0() return 10 end
    function u:getRadar() return opts.radar == true, nil end
    function u:hasSensors() return opts.radar == true end
    function u:getDesc() return { attributes = opts.radar and { ["Air Defence"] = true } or {} } end
    return u
end
local function mkGroup(name, units, detected)
    return {
        getName = function() return name end,
        getUnits = function() return units end,
        getController = function()
            return { getDetectedTargets = function(_, method)
                if detected and (method == nil or method == Controller.Detection.RADAR) then return detected end
                return {}
            end }
        end,
    }
end
local viper = mkUnit(601, "Viper 1-1", "F-16C_50", 2, { x = 20000, y = 6000, z = 5000 }, { player = "Maverick", vel = { x = 200, y = 0, z = 0 } })
local sam = mkUnit(701, "SA-10 SR", "S-300PS 64H6E sr", 1, { x = 40000, y = 30, z = 9000 }, { radar = true })
local tank = mkUnit(702, "Tank 1", "T-72B", 1, { x = 41000, y = 30, z = 9500 })
local GROUPS = {
    [2] = { [0] = { mkGroup("Viper flight", { viper }) } },
    [1] = { [2] = { mkGroup("SA-10", { sam }, { { object = viper } }), mkGroup("Armor", { tank }) } },
}
coalition.getGroups = function(side, cat) return (GROUPS[side] and GROUPS[side][cat]) or {} end

-- ---------------------------------------------------------------------------------------------------
-- Helpers over the captured traffic
local function packets(typeName, from)
    local out = {}
    for i = from or 1, #SENT do
        if SENT[i]:find('"type":"' .. typeName .. '"', 1, true) then out[#out + 1] = SENT[i] end
    end
    return out
end
local function anyContains(list, text)
    for _, p in ipairs(list) do if p:find(text, 1, true) then return true end end
    return false
end
local function logged(text)
    for _, l in ipairs(LOG) do if l:find(text, 1, true) then return true end end
    return false
end
local cmdSeq = 0
local function sendCommand(cmd)
    cmdSeq = cmdSeq + 1
    local raw = "cmd#" .. cmdSeq
    cmd.command, cmd.action = cmd.action, nil
    if cmd.serverId == nil then cmd.serverId = CONFIG.serverId end
    CMD_TABLES[raw] = cmd
    INBOX[#INBOX + 1] = raw
end
local function frames(n, dt)
    for _ = 1, n do
        T = T + (dt or 0.1)
        CALLBACKS.onSimulationFrame()
    end
end
local function ackFor(cmdId)
    for i = #SENT, 1, -1 do
        if SENT[i]:find('"type":"cmd_ack"', 1, true) and SENT[i]:find('"cmdId":"' .. cmdId .. '"', 1, true) then return SENT[i] end
    end
end

-- ===================================================================================================
-- 1. Loading
local hookSource = HOOK_SOURCE -- set by a runner without file access
if not hookSource then
    local fh = assert(realOpen(HOOK_PATH, "r"), "cannot read " .. HOOK_PATH)
    hookSource = fh:read("*a")
    fh:close()
end
if arg and arg[2] then
    local stub, previous = dofile, nil
    for i, id in ipairs({ "dcs-a", "dcs-b" }) do
        local file = assert(arg[i+1])
        dofile = function() return realDofile(file) end
        CALLBACKS, boundPort = nil, nil
        assert(loadIn(hookSource, "@" .. HOOK_PATH, _G))()
        check(CALLBACKS and logged("serverId=" .. id .. ")"), "installed identity " .. id)
        check(boundPort and boundPort ~= previous, "unique installed command port")
        check(realDofile(file).port == 41301, "updated telemetry port")
        previous = boundPort
    end
    dofile, CALLBACKS = stub, nil
end
local validConfig = CONFIG
for _, broken in ipairs({
    { serverId = "missing-port" }, { commandPort = 41235 },
    { serverId = "bad", commandPort = 41235, token = "ChangeMe", commandHost = "0.0.0.0" },
}) do
    CONFIG = broken
    assert(loadIn(hookSource, "@" .. HOOK_PATH, _G))()
    check(not CALLBACKS and logged("Hook stopped"), "invalid configuration cannot silently use defaults")
end
if IS_51 and os.tmpname and realOpen then
    local path = os.tmpname()
    local f = assert(realOpen(path, "wb"))
    f:write('\239\187\191return {serverId="bom", commandPort=41237}')
    f:close()
    local stub = dofile
    dofile = function() return realDofile(path) end
    assert(loadIn(hookSource, "@" .. HOOK_PATH, _G))()
    check(not CALLBACKS, "Lua 5.1 BOM load failure stops the hook")
    dofile = stub
    os.remove(path)
end
CONFIG = validConfig
assert(loadIn(hookSource, "@" .. HOOK_PATH, _G))()
check(CALLBACKS ~= nil, "hook registers its callbacks with DCS.setUserCallbacks")
check(logged("UDP telemetry ready"), "hook opens the telemetry socket")
check(logged("Loaded config"), "hook reads the config file")

-- 2. Mission start: reset, collector injection, first full picture
CALLBACKS.onMissionLoadEnd()
check(#packets("mission_reset") == 1, "mission load sends one mission_reset")
check(logged("Mission collector injected"), "collector injects through a_do_script and reports OK")
check(_G.__DCSMovingMap ~= nil, "collector publishes _G.__DCSMovingMap in the scripting engine")
check(not anyContains(packets("meta"), '"name":"Server"'), "the host is omitted from the roster")
check(anyContains(packets("meta"), '"aircraft":"F-16C_50"'), "aircraft type from slot metadata")
check(anyContains(packets("meta"), '"isFoothold":false'), "collector reports an ordinary mission explicitly")
CALLBACKS.onPlayerConnect(2)
check(anyContains(packets("events"), '"ucid":"ucid-maverick"'), "joining identity travels separately")
check(not anyContains(packets("events"), '"actorType":"ucid-maverick"'), "no identity in display type")
local units = packets("units")
check(anyContains(units, '"inAir":true'), "player aircraft reports observed airborne state")
check(anyContains(units, '"scope":"air"') and anyContains(units, '"id":"601"'), "air units batch carries the player's F-16")
check(anyContains(units, '"player":"Maverick"'), "player name is reported")
check(anyContains(units, '"scope":"ground"') and anyContains(units, '"id":"701"') and anyContains(units, '"radar":true'),
    "ground batch carries the SAM radar with radar on")
for _, p in ipairs(SENT) do
    check(p:find('"token":"s3cret"', 1, true) ~= nil, "every packet carries the ingest token")
    check(p:find('"serverId":"test-server"', 1, true) ~= nil, "every packet carries the server id")
    check(p:find('"v":4', 1, true) ~= nil, "every packet carries protocol version 4")
    check(p:find('"missionSession":', 1, true) ~= nil, "every packet carries the load session")
    local idx, total = p:match('"batchIndex":(%d+),"batchTotal":(%d+)')
    if idx then check(tonumber(idx) >= 1 and tonumber(idx) <= tonumber(total), "batch index within its total") end
end

-- 3. Running frames: the periodic categories all go out, heavy scans in separate frames
local mark = #SENT + 1
HANDLER:onEvent({ id = world.event.S_EVENT_SHOT, initiator = viper, time = T - 100, weapon = {
    isExist = function() return true end, getTypeName = function() return "Mk_82" end,
    getDesc = function() return { category = 3 } end, getPoint = function() return { x = 20000, y = 5900, z = 5000 } end,
    getPosition = function() return { x = { x = 1, y = 0, z = 0 } } end,
    getVelocity = function() return { x = 200, y = -5, z = 0 } end, getTarget = function() return nil end,
} })
frames(120, 0.1) -- 12 s
check(#packets("meta", mark) >= 3, "meta heartbeat every ~2 s")
check(anyContains(packets("weapons", mark), '"Mk_82"'), "a released bomb is tracked in the weapons feed")
local det = packets("detections", mark)
check(anyContains(det, '"601"'), "the SAM radar's detection of the F-16 is reported")
local drawings = packets("drawings", mark)
check(anyContains(drawings, "FARP North"), "visible mission drawings are sent")
check(not anyContains(drawings, "hidden layer"), "drawings on hidden layers are not sent")
check(anyContains(drawings, "CAP zone"), "trigger zones are sent")
check(#packets("weather_grid", mark) >= 1, "the wind grid is sent")
check(#packets("events", mark) >= 1, "the shot event is drained into the event feed")

-- 4. Commands over the command socket
local function freshAcks() return #packets("cmd_ack") end
local before = freshAcks()
sendCommand({ action = "kick", targetName = "Maverick", cmdId = "c0" }) -- no token
frames(1)
check(#KICKED == 0 and freshAcks() == before, "a command without the token is dropped silently")

sendCommand({ action = "kick", targetName = "Maverick", cmdId = "c1", token = "s3cret", reason = "test" })
frames(1)
check(#KICKED == 1 and KICKED[1].id == 2, "kick reaches net.kick with the player's id")
check((ackFor("c1") or ""):find('"ok":true', 1, true) ~= nil, "a successful kick is acknowledged ok")

sendCommand({ action = "kick", targetName = "Nobody", cmdId = "c2", token = "s3cret" })
frames(1)
local nack = ackFor("c2") or ""
check(nack:find('"ok":false', 1, true) and nack:find("Player not found", 1, true), "kicking an unknown player is acknowledged as failed")

sendCommand({ action = "launch_nukes", cmdId = "c3", token = "s3cret" })
frames(1)
check(((ackFor("c3") or ""):find('"ok":false', 1, true)) ~= nil, "an unknown command is acknowledged as failed")

local loaded = tonumber(packets("mission_reset")[1]:match('"missionSession":(%d+)'))
sendCommand({ action = "check_mission", missionSession = loaded, expectedFile = DCS.getMissionFilename(), token = "s3cret", cmdId = "ready" })
sendCommand({ action = "check_mission", missionSession = loaded, expectedFile = "B.miz", token = "s3cret", cmdId = "wrong" })
frames(1)
check((ackFor("ready") or ""):find('"ok":true', 1, true), "matching session and mission confirmed")
check((ackFor("wrong") or ""):find('"ok":false', 1, true), "a different mission cannot pass the pre-edit check")
local originalList = net.get_player_list
PLAYERS[3] = { id = 3, name = "Maverick", ucid = "other" }
net.get_player_list = function() return { 1, 2, 3 } end
sendCommand({ action = "kick", targetName = "Maverick", token = "s3cret" })
frames(1)
PLAYERS[3], net.get_player_list = nil, originalList
sendCommand({ action = "kick", targetName = "Maverick", serverId = "other", token = "s3cret" })
sendCommand({ action = "kick", targetId = "2", targetUcid = "previous", token = "s3cret" })
sendCommand({ action = "kick", targetName = "Maverick", missionSession = -1, token = "s3cret" })
sendCommand({ action = "restart_mission", expectedFile = "other.miz", cmdId = "old", token = "s3cret" })
frames(1)
check(#KICKED == 1, "duplicate names, wrong server, reused id and stale mission cannot kick")
check((ackFor("old") or ""):find('"ok":false', 1, true), "wrong file cannot restart")
-- Multi-part ban sync swaps the list only once every part has arrived
check(CALLBACKS.onPlayerTryConnect("1.2.3.4", "Griefer", "ucid-bad", 5) == nil, "nobody is banned at first")
sendCommand({ action = "sync_bans", syncId = "s1", parts = 2, part = 1, bans = { ["ucid-bad"] = "griefing" }, token = "s3cret" })
frames(1)
check(CALLBACKS.onPlayerTryConnect("1.2.3.4", "Griefer", "ucid-bad", 5) == nil, "half a ban sync changes nothing")
sendCommand({ action = "sync_bans", syncId = "s1", parts = 2, part = 2, bans = { ["ucid-other"] = "x" }, token = "s3cret" })
frames(1)
local allowed, why = CALLBACKS.onPlayerTryConnect("1.2.3.4", "Griefer", "ucid-bad", 5)
check(allowed == false and tostring(why):find("griefing", 1, true), "a banned UCID is refused once the sync completes")

check(CALLBACKS.onPlayerTryConnect("", "Griefer", "UCID-BAD", 5) == false, "case variants cannot bypass a ban")
sendCommand({ action = "unban_ucid", ucid = "UCID-BAD", token = "s3cret" })
frames(1)
check(CALLBACKS.onPlayerTryConnect("", "Griefer", "ucid-bad", 5) == nil, "mixed case unban")
do
    local now = os.time
    os.time = function() return 1000 end
    sendCommand({ action = "ban_ucid", ucid = "Temp", expiresAt = 1001000, token = "s3cret" })
    frames(1)
    check(CALLBACKS.onPlayerTryConnect("", "Pilot", "TEMP", 5) == false, "temporary ban enforced")
    sendCommand({ action = "sync_bans", bans = { temp = "temporary" }, expiries = { temp = 1001000 }, token = "s3cret" })
    frames(1)
    os.time = function() return 1001 end
    check(CALLBACKS.onPlayerTryConnect("", "Pilot", "temp", 5) == nil, "temporary ban expires without another sync")
    os.time = now
end

-- Reserved slots: nothing is refused until rules arrive; a rule refuses everyone it doesn't list
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "602") == nil, "no slot is reserved before the first sync")
sendCommand({ action = "sync_slot_rules", syncId = "r1", parts = 2, part = 1, token = "s3cret", allow = {},
    rules = { { id = "1", field = "group", pattern = "[vip]", message = "[Slots] VIP only." },
              { id = "2", field = "type", pattern = "ah-64d", message = "[Slots] Apache crews only." } } })
frames(1)
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "602") == nil, "half a slot sync changes nothing")
sendCommand({ action = "sync_slot_rules", syncId = "r1", parts = 2, part = 2, token = "s3cret", rules = {},
    allow = { ["ucid-maverick"] = "2" } })
frames(1)
check(logged("Reserved slots: 2 rule(s) active"), "the completed slot sync is logged")
local chatsBefore = #CHATS_TO
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "602") == false, "a reserved group is refused to a pilot it doesn't list")
check(#CHATS_TO == chatsBefore + 1 and CHATS_TO[#CHATS_TO].msg == "[Slots] VIP only." and CHATS_TO[#CHATS_TO].id == 2,
    "the refused pilot is told why")
check(logged("Reserved slot: kept Maverick out of [vip] hornet"), "the refusal is logged")
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "603") == nil, "a listed pilot may take a reserved type")
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "603_2") == nil, "a multi-crew seat matches its aircraft")
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "601") == nil, "slots no rule matches stay open")
check(CALLBACKS.onPlayerTryChangeSlot(2, 0, "") == nil, "going to spectators is never refused")
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "artillery_commander_blue_1") == nil, "non-aircraft slots match nothing")
local realProp = DCS.getUnitProperty
DCS.getUnitProperty = function() error("boom from getUnitProperty") end
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "602") == nil, "an error while checking a slot lets the player in")
DCS.getUnitProperty = realProp
sendCommand({action="sync_slot_rules",syncId="sides",parts=1,part=1,token="s3cret",
    rules={{id="-2",field="coalition",pattern="2"},{id="-1",field="coalition",pattern="1"},
           {id="5",field="group",pattern="[vip]"}},allow={["ucid-maverick"]="-2"}})
frames(1)
check(CALLBACKS.onPlayerTryChangeSlot(2,1,"601")==false,"blue pilot refused red")
check(CALLBACKS.onPlayerTryChangeSlot(2,2,"601")==nil,"blue pilot permitted blue")
check(CALLBACKS.onPlayerTryChangeSlot(2,2,"602")==false,"blue pilot still needs reservation")
check(CALLBACKS.onPlayerTryChangeSlot(2,0,"")==nil,"coalition lock permits spectator")
sendCommand({ action = "sync_slot_rules", syncId = "r2", parts = 1, part = 1, token = "s3cret", rules = {}, allow = {} })
frames(1)
check(CALLBACKS.onPlayerTryChangeSlot(2, 2, "602") == nil, "an empty sync removes every reservation")

-- A player who finishes loading is reported, so the Command Center can welcome them
local readyMark = #SENT + 1
CALLBACKS.onPlayerStart(2)
CALLBACKS.onPlayerStart(1)
local ready = packets("player_ready", readyMark)
check(#ready == 1 and ready[1]:find('"ucid":"ucid-maverick"', 1, true) and ready[1]:find('"name":"Maverick"', 1, true),
    "a player who finished loading is reported once, the server host never")

-- Chat filter: off until synced; censors or hides, and never forwards the original words
check(CALLBACKS.onPlayerTrySendChat(2, "what the heck", true) == nil, "chat is untouched before the filter syncs")
sendCommand({ action = "sync_chat_filter", syncId = "f1", parts = 2, part = 1, token = "s3cret",
    enabled = true, mode = "censor", warn = "[Chat] Keep it clean.", words = { "heck", "darn*" } })
frames(1)
check(CALLBACKS.onPlayerTrySendChat(2, "what the heck", true) == nil, "half a filter sync changes nothing")
sendCommand({ action = "sync_chat_filter", syncId = "f1", parts = 2, part = 2, token = "s3cret",
    enabled = true, mode = "censor", warn = "[Chat] Keep it clean.", words = { "a b", "x", "bad;word" } })
frames(1)
check(logged("Chat filter on, 3 word(s)"), "the filter sync is logged with the words it kept")
local filterMark = #SENT + 1
local warnsBefore = #CHATS_TO
check(CALLBACKS.onPlayerTrySendChat(2, "What the HECK, h3ck!", true) == "What the ****, ****!", "matches are starred out, look-alikes too")
check(#CHATS_TO == warnsBefore + 1 and CHATS_TO[#CHATS_TO].msg == "[Chat] Keep it clean.", "the player is warned privately")
local fp = packets("chat", filterMark)
check(#fp == 1 and fp[1]:find('"filtered":"censor"', 1, true) and not fp[1]:find("HECK", 1, true),
    "the Command Center gets the starred text, marked as filtered")
for _, prefix in ipairs({ "[Admin]", "[Discord]", "[Scheduler]", "[TK]" }) do
    local mark = #SENT + 1
    check(CALLBACKS.onPlayerTrySendChat(2, prefix .. " heck", true) == prefix .. " ****", "filter " .. prefix)
    check(#packets("chat", mark) == 1, "log " .. prefix)
end
local cleanMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(2, "[Admin] hello", true) == nil and #packets("chat", cleanMark) == 1,
    "clean player message with official prefix logged without censoring")
local hostMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(1, "[Admin] heck", true) == nil and #packets("chat", hostMark) == 0, "ignore host echo")
check(CALLBACKS.onPlayerTrySendChat(2, "checkered flag", true) == nil, "words inside other words are left alone")
check(CALLBACKS.onPlayerTrySendChat(2, "darnedest thing", true) == "********* thing", "a trailing * matches longer words")
check(CALLBACKS.onPlayerTrySendChat(2, "a b c", true) == "*** c", "phrases match")
sendCommand({ action = "sync_chat_filter", syncId = "f2", parts = 1, part = 1, token = "s3cret",
    enabled = true, mode = "block", warn = "", words = { "heck" } })
frames(1)
check(CALLBACKS.onPlayerTrySendChat(2, "heck", true) == "", "block mode hides the whole message")
sendCommand({ action = "sync_chat_filter", syncId = "f2b", parts = 1, part = 1, token = "s3cret",
    enabled = true, mode = "censor", warn = "", words = { "badass" } })
frames(1)
local linkMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(2, "-linkme BADA55", true) == "", "a link code that reads as a filtered word is still hidden")
local lp = packets("chat", linkMark)
check(#lp == 1 and lp[1]:find("BADA55", 1, true) and not lp[1]:find('"filtered"', 1, true), "and reaches the Command Center unfiltered")
sendCommand({ action = "sync_chat_filter", syncId = "f3", parts = 1, part = 1, token = "s3cret", enabled = false, words = {} })
frames(1)
check(CALLBACKS.onPlayerTrySendChat(2, "heck", true) == nil, "turning the filter off lets everything through")

-- Chat commands: "-" until the Command Center says otherwise; only our own link command is hidden
local pageMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(2, " -911 help me", true) == "", "911 never enters public DCS chat")
check(anyContains(packets("chat", pageMark), '"all":false'), "911 packet has a private audience")
check(CALLBACKS.onPlayerTrySendChat(999, "-911", true) == "", "911 stays private without a player record")
local chatMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(2, "-linkme ABC123", true) == "", "our -linkme is hidden from public chat")
check(anyContains(packets("chat", chatMark), '"isCommand":true'), "a '-' message is marked as a command")
sendCommand({ action = "set_chat_prefix", prefix = "!", token = "s3cret", cmdId = "p1" })
frames(1)
check(((ackFor("p1") or ""):find('"ok":true', 1, true)) ~= nil, "the chat prefix can be changed to '!'")
check(CALLBACKS.onPlayerTrySendChat(2, "!911 private", true) == "", "alternate prefix stays private")
chatMark = #SENT + 1
check(CALLBACKS.onPlayerTrySendChat(2, "-linkme XYZ789", true) == nil, "with '!', DCSServerBot's -linkme is left alone")
check(anyContains(packets("chat", chatMark), '"isCommand":false'), "with '!', a '-' message isn't our command")
check(CALLBACKS.onPlayerTrySendChat(2, "!linkme XYZ789", true) == "", "with '!', our !linkme is hidden")
sendCommand({ action = "set_chat_prefix", prefix = "a b", token = "s3cret", cmdId = "p2" })
frames(1)
check(((ackFor("p2") or ""):find('"ok":false', 1, true)) ~= nil, "a prefix with letters or spaces is refused")
check(CALLBACKS.onPlayerTrySendChat(2, "!help", true) == nil and anyContains(packets("chat", chatMark), '"message":"!help"'),
    "a refused prefix leaves '!' in place")
sendCommand({ action = "set_chat_prefix", prefix = "-", token = "s3cret" })
frames(1)

-- A datagram that isn't JSON is ignored, and the frame carries on
INBOX[#INBOX + 1] = "garbage"
local okFrame = pcall(frames, 1)
check(okFrame, "a malformed command datagram doesn't break the frame")

-- 5. Nothing in a frame may raise into DCS
PAUSE_ERROR = true
local okGuard = pcall(frames, 3)
PAUSE_ERROR = false
check(okGuard, "an error inside the frame is caught by the hook")
check(logged("[ERROR] onSimulationFrame"), "the caught frame error is logged")

-- The same mission file may be loaded again with different campaign state.
local previousSession = packets("mission_reset")[1]:match('"missionSession":(%d+)')
local reloadMark = #SENT + 1
_G.bc = {}
net.get_player_list = function() return { 1 } end
CALLBACKS.onMissionLoadEnd()
net.get_player_list = originalList
check(anyContains(packets("meta", reloadMark), '"players":[]') or anyContains(packets("meta", reloadMark), '"players":{}'),
    "host-only roster is empty")
_G.csar = { downedPilots = { { point = { x = 1, y = 2, z = 3 }, player = "Rescue", frequency = 251, side = 2 } } }
check(_G.__DCSMovingMap.getFoothold():find('"coalition":"blue","pilotName":"Rescue"', 1, true),
    "mission CSAR report carries pilot coalition")
_G.csar = nil
do
    local m = _G.__DCSMovingMap
    m.drainEvents()
    HANDLER:onEvent({ id = world.event.S_EVENT_LAND, initiator = viper, place = world.getAirbases()[1] })
    for i = 1, 200 do HANDLER:onEvent({ id = world.event.S_EVENT_HIT, initiator = viper }) end
    HANDLER:onEvent({ id = world.event.S_EVENT_KILL, initiator = viper })
    local burst = m.drainEvents()
    check(burst:find('dropped=82', 1, true), "hit burst reports drops")
    check(burst:find('"target":"Senaki-Kolkhi"', 1, true), "landing carries place despite aircraft coordinates")
    check(burst:find('"actorPlayer":true', 1, true) and burst:find('"kind":"kill"', 1, true), "pilot kill survives burst")
    local old = env.mission.drawings
    local objects = {}
    for i=1,20 do objects[i] = { primitiveType = "TextBox", text = string.rep("X", 4000) } end
    env.mission.drawings = { layers = { { objects = objects } } }
    local chunks = m.getDrawings(20)
    env.mission.drawings = old
    check(chunks:find("\n", 1, true) and #chunks > 80000, "large drawing batch split without truncating")
    for line in chunks:gmatch("[^\n]+") do check(#line <= 60000, "drawing datagram respects payload budget") end
end
local nextSession = packets("mission_reset", reloadMark)[1]:match('"missionSession":(%d+)')
check(tonumber(nextSession) > tonumber(previousSession), "a same-file reload starts a fresh session")
check(anyContains(packets("meta", reloadMark), '"isFoothold":true'), "metadata detects Foothold independently of zone packets")
check(anyContains(packets("units", reloadMark), '"missionSession":' .. nextSession), "raw batches use the new session")

-- Pause-on-empty must populate a fresh relay even when no pilot ever unpauses DCS.
DCS.getPause = function() return true end
T = 1 -- first mission on a new process, before the first drawing interval
local pausedMark = #SENT + 1
CALLBACKS.onMissionLoadEnd()
frames(3)
local pausedGrid = packets("weather_grid", pausedMark)
check(#pausedGrid == 1 and anyContains(pausedGrid, "Senaki-Kolkhi"), "paused start publishes airfield weather")
check(anyContains(packets("drawings", pausedMark), "CAP zone"), "paused start publishes zones")
local relayRestart = #SENT + 1
frames(50, 1)
check(#packets("weather_grid", relayRestart) == 0, "paused full snapshots do not repeatedly scan weather")
frames(12, 1)
check(#packets("weather_grid", relayRestart) == 1, "a relay restarted while paused recovers the grid")
check(anyContains(packets("drawings", relayRestart), "CAP zone"), "a paused relay recovers drawings")
DCS.getPause = function() return false end
frames(10)
check(#packets("weather_grid", relayRestart) == 1, "unpause shares the refresh timer")

local activeReload = #SENT + 1
CALLBACKS.onMissionLoadEnd()
frames(4)
check(#packets("weather_grid", activeReload) == 1, "an active reload sends new weather without waiting a minute")
local pauseAgain = #SENT + 1
DCS.getPause = function() return true end
frames(10)
check(#packets("weather_grid", pauseAgain) == 0, "pausing does not duplicate a freshly sent grid")

print(string.format("%d checks, %d failed", checks, failures))
if failures > 0 then
    if os and os.exit then os.exit(1) end
    error("hook test failed")
end
return "ok"
