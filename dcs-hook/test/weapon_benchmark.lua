-- From the repo root: lua5.1 dcs-hook/test/weapon_benchmark.lua
-- Synthetic collector CPU times only. Terrain queries return a fixed elevation.
-- Disabling the terrain API skips the entire prediction and path encoding block.
assert(dofile("dcs-hook/test/hook_test.lua") == "ok")
local collector = assert(_G.__DCSMovingMap)
local height = assert(land.getHeight)
local function sample(n, predict)
    collector.weapons = {}
    land.getHeight = predict and height or nil
    for i = 1, n do
        local obj = {
            isExist = function() return true end,
            getPoint = function() return { x = 20000 + i, y = 5900, z = 5000 } end,
            getPosition = function() return { x = { x = 1, y = 0, z = 0 } } end,
            getVelocity = function() return { x = 200, y = -5, z = 0 } end,
            getTarget = function() return nil end,
        }
        collector.weapons[tostring(i)] = {
            obj = obj, type = "Mk_82", cat = 3, coalition = "blue", beta = 3000,
            launcher = "Exercise", created = timer.getTime(),
        }
    end
    collectgarbage("collect")
    local times, bytes = {}, 0
    for trial = 1, 42 do
        local start = os.clock()
        local data = collector.getWeapons(25)
        local ms = 1000 * (os.clock() - start)
        local _, tracks = data:gsub('"type":"Mk_82"', "")
        local _, impacts = data:gsub('"itt":', "")
        assert(tracks == n, "missing weapon tracks")
        assert(impacts == (predict and n or 0), "unexpected impact count")
        bytes = #data
        if trial > 2 then times[#times + 1] = ms end
    end
    table.sort(times)
    print(string.format("%3d  %-3s  %8.3f  %8.3f  %d", n, predict and "yes" or "no", times[20], times[38], bytes))
end

print("  n  pred   p50_ms    p95_ms  bytes")
for _, n in ipairs({1, 25, 70, collector.maxWeapons}) do
    sample(n, false)
    sample(n, true)
end
land.getHeight = height
