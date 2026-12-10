# Engineering Handoff — DCS Command Center (`v1.2.1`)

**Repository:** `https://github.com/elibolton/dcs-command-center`  
**Local Path:** `/Users/elibolton/Documents/Repos/DCS Moving Map`  
**Current Version / Tag:** `v1.2.1` (branch `main`)  
**Stack:** Node.js 24+ (built-in `node:sqlite`, `process.loadEnvFile`), TypeScript, React 18, Vite, Tailwind CSS, MapLibre GL JS, `discord.js` v14, pure Lua 5.1 DCS Server Hook.

---

## 1. Live Production Environment (User's Setup)
- **Host:** Windows Server 2025 Standard (`WIN-MFFNCATF2F2`, `192.168.4.169`, 24 GB RAM) running as Proxmox VM `112 (dcs-win)` on `pve1` (no GPU passthrough -> browsers on the VM use software WebGL / SwiftShader).
- **Install Path on Windows VM:** `C:\dcs-command-center` (registered as Windows Scheduled Task `DCSCommandCenter`, HTTP/WS on `:8080`, UDP telemetry ingest on `:41234`, per-server UDP command ports on `:41235+`).
- **3 Existing Live DCS Dedicated Servers (Leka's Foothold campaigns):**
  1. `DCS.dcs_serverrelease` — running `Foothold_AF_6.5.0_Coldwar-Modern-Vietnam` (also has `Foothold_AF_6.6.0` downloaded on Mac)
  2. `DCS.server1` — running `Foothold_PG_6.5.0_Coldwar-Modern-Vietnam` (`port = 10306`, `pause_on_load = true`, `resume_mode = 2`)
  3. `DCS.server2` — third Foothold server instance (currently stopped during testing)
- **Critical Production Constraints:**
  - **Zero disruption to existing Foothold saves:** Never modify `Saved Games\DCS*\Missions\Saves\`, `.miz` files, `MissionScripting.lua`, or `serverSettings.lua`.
  - **Stock `MissionScripting.lua`:** Confirmed from live `dcs.log` (`DCSServerBot` failed with `attempt to index global 'lfs' (a nil value)`), so the SSE sandbox sanitizes `lfs`, `io`, `os`, `require`. Our Lua collector MUST remain pure Lua with zero `io`/`os`/`lfs`/`require`.
  - **Coexistence:** Existing `DCSServerBot` hook files may still be present in `Scripts\Hooks\`; our hook must coexist cleanly.

---

## 2. Repository Structure

```
.
├── Start-Guided-Setup.bat           # Double-clickable Windows launcher (bypasses Notepad/ExecutionPolicy)
├── dcs-hook/
│   ├── dcs-moving-map-hook.lua      # Pure Lua 5.1 DCS server hook (UDP telemetry + local command listener)
│   ├── dcs-moving-map-config.lua    # Per-server hook config template
│   └── INSTALL.md
├── server/src/
│   ├── index.ts                     # HTTP + REST + WS server, auth, API routes, subsystem wiring
│   ├── types.ts                     # Shared TypeScript protocol & domain types
│   ├── udpIngest.ts                 # UDP :41234 telemetry receiver with token auth & stats
│   ├── worldState.ts                # In-memory multi-server state, trails, Foothold watchdog alerts
│   ├── wsHub.ts                     # WebSocket broadcaster (snapshots + 1s deltas)
│   ├── commandBridge.ts             # Outbound UDP command sender (:41235+) to DCS Lua hooks
│   ├── database.ts                  # Built-in node:sqlite (players, combat_log, bans, watchlist, infractions, chat)
│   ├── serverManager.ts             # Windows DCS_server.exe & DCS_updater.exe manager, PID adoption, RAM, autoStart, watchdog
│   ├── dcsSettingsReader.ts         # Read-only Config\serverSettings.lua parser (bare & bracketed keys)
│   ├── scheduler.ts                 # Timed & wait-until-empty restarts, daily UTC auto-updater
│   ├── backupManager.ts             # WAL checkpoint + .tar.gz snapshots of DB & Foothold Missions/Saves/*.lua
│   ├── missionManager.ts            # .miz browser & upload (up to 150 MB)
│   ├── logTailer.ts                 # Live dcs.log tailer & level classifier
│   ├── moderationEngine.ts          # In-game -911, -linkme, -forgive, -help, TK points, watchlist alerts
│   ├── discordBot.ts                # discord.js v14 bot (status embeds, alerts, chat bridge, 16 slash cmds)
│   ├── setupManager.ts              # Read-only Saved Games discovery & strictly additive setup writer
│   └── mockSimulator.ts             # 3-server mock DCS simulator (MOCK_DCS=true)
├── web/src/
│   ├── App.tsx                      # Root layout, URL ?view= sync, lazy-mounted TacticalMap
│   ├── hooks/useTelemetry.ts        # WebSocket client, snapshot/delta merging, trails, event dedup
│   ├── components/
│   │   ├── TacticalMap.tsx          # MapLibre GL JS map (dirty-checked static layers, software-WebGL throttle)
│   │   ├── AdminConsole.tsx         # DCS Web GUI parity server cards, Scheduler, Missions, Backups, Moderation, dcs.log
│   │   ├── SetupWizard.tsx          # 5-step zero-disruption guided setup wizard
│   │   ├── StatsView.tsx            # Pilot leaderboards, pilot lookup, recent combat feed
│   │   ├── FootholdPanel.tsx        # Foothold zones, economy, JTAC, CSAR, side-missions, CTLD crates, watchdog
│   │   ├── ZoneStrikeBrief.tsx      # Click-a-zone strike card with UFC/CDU DDM/DMS/MGRS/Bullseye coords
│   │   ├── CockpitStrip.tsx         # Compact HUD strip for pinned player jet
│   │   ├── TopBar.tsx, LayerPanel.tsx, UnitInspector.tsx, EventFeed.tsx, CoordBar.tsx
│   └── lib/{geo,icons,samRanges,theaters}.ts
└── deploy/
    ├── start-guided-setup.ps1       # Zero-disruption Guided Setup launcher
    ├── install-windows.ps1          # Firewall rules + DCSCommandCenter Scheduled Task installer
    ├── update-hooks.ps1             # Updates ONLY dcs-moving-map-hook.lua across configured Saved Games\DCS*
    ├── .env.example, servers.example.json, Caddyfile, MIGRATING_FROM_DCSSERVERBOT.md
```

---

## 3. What Has Been Verified vs. Live Testing Status

### Verified Passing
- **Unit Tests:** `npm test` — **16/16 passing** (`server/test/worldState.test.ts` 5/5, `server/test/commandCenter.test.ts` 6/6, `web/src/lib/geo.test.ts` 5/5).
- **Build & CI:** `npm run build` (`tsc` + `vite build`) clean; GitHub Actions CI (`.github/workflows/ci.yml`) green on Node 24.
- **Live on Windows Server 2025 (`192.168.4.169:8080`):**
  - Backend running cleanly (~5% VM CPU), Web UI reachable from Mac browser.
  - Windows `DCS_server.exe` PID adoption (`PID 3512`, `PID 13848`) and per-process RAM (`12.3 GB`, `3.8 GB`) confirmed working live.
  - LuaSocket + UDP `:41234` + `INGEST_TOKEN` auth confirmed working (`droppedAuth = 0`, `droppedMalformed = 0`, live `mission_reset` packets received with real mission names).

### Just Fixed in `v1.2.1` (Not Yet Reboot-Tested on Live Windows VM)
1. **Lua Hook SSE Injection (`dcs-hook/dcs-moving-map-hook.lua`):**
   - On `v1.0.0` live test, `onMissionLoadEnd` sent `mission_reset` cleanly, but `ensureMissionInjected()` (`net.dostring_in("mission", MISSION_COLLECTOR_LUA)`) silently failed (it logged only to `logDebug`), causing `pushMeta()` to return early and servers to time out to `Offline` after 15s.
   - `v1.2.1` probes both `"server"` and `"mission"` via `detectSseState()`, logs failures at `INFO` level, adds a Hook-level `DCS.getCurrentMission()` fallback in `pushMeta()`, and pushes a gentle 12s full snapshot while paused (`pause_on_load = true`).
2. **Bare-Key `serverSettings.lua` Parser (`server/src/dcsSettingsReader.ts`):**
   - Real DCS 2.9 `serverSettings.lua` uses bare Lua keys (`port = 10306`, `current = 2`, `missionList = { ... }`) rather than `["port"] = 10306`. Fixed & unit-tested in `v1.2.1`.

---

## 4. High-Priority Areas for Claude Code Review

Please do a thorough, critical audit of the entire codebase, paying special attention to:

1. **DCS 2.9 `net.dostring_in` & Lua 5.1 Hook (`dcs-hook/dcs-moving-map-hook.lua`):**
   - **Critical check:** In DCS 2.9 Dedicated Server with stock `MissionScripting.lua`, verify whether `net.dostring_in("server", ...)` or `net.dostring_in("mission", ...)` actually has access to `world`, `coalition`, `coord`, `timer`, `env.mission`, and `_G.bc` — OR if DCS 2.9's `"mission"` state is the Triggers state (requiring `a_do_script(...)`) while `"server"` is restricted/different! If neither returns `SSE_OK` directly, design the cleanest zero-`MissionScripting.lua`-edit bridge to pull units & `_G.bc` out of SSE.
   - Check `MISSION_COLLECTOR_LUA` for any subtle Lua 5.1 pitfalls (e.g., `escStr` character class `[%z\1-\31]`, `math.atan2`, `table.concat`, upvalue limits — Lua 5.1 has a 60-upvalue / 200-local limit per function!).
   - Check UDP packet size safety: `foothold_meta` sends `connections`, `playerContributions`, `jtacs`, `csars`, `sideMissions`, `ctldCrates`, `supportHints` in a single UDP datagram. On a long-running Foothold campaign with hundreds of players in `bc.playerContributions`, this could exceed safe UDP MTU (~1400 bytes) or 65KB datagram limit! Consider batching or capping `playerContributions` to active/top players.
   - Check Foothold 6.5.0 vs 6.6.0 compatibility (user is running `Foothold_AF_6.5.0` and `Foothold_PG_6.5.0` live).
   - Check `DCS.getPause()` and `onSimulationFrame()` behavior when `pause_on_load = true` and `resume_mode = 2`.

2. **Windows Server 2025 Process Safety (`server/src/serverManager.ts`):**
   - `stopServer()` currently uses `taskkill /PID <pid> /T /F` (hard kill). Review whether force-killing `DCS_server.exe` risks interrupting Foothold save writes or leaving locks, and whether a graceful `taskkill /PID <pid>` (or `WM_CLOSE`) with a fallback to `/F` after timeout is safer.
   - `checkHealth()` invokes `powershell.exe -Command "Get-CimInstance Win32_Process ..."` every 15s on `win32`. Audit CPU/handle overhead of spawning PowerShell every 15s (e.g., consider spacing to 30–60s or using a lighter/guarded lock so overlapping PowerShell invocations can never pile up).
   - `adoptRunningProcesses()` + `checkHealth()` interaction: verify there are no race conditions when `restartServer()` stops an adopted process and spawns a new one.

3. **Security, Auth & Config Robustness (`server/src/index.ts`, `setupManager.ts`, `missionManager.ts`, `backupManager.ts`):**
   - Audit `.env` writing/loading (`setupManager.ts` writes unquoted values, while Node 24 `process.loadEnvFile` treats unquoted `#` as a comment — passwords containing `#` or spaces should be safely quoted!).
   - Audit admin session tokens (currently in-memory `Set<string>`, lost on Command Center restart), brute-force/rate-limiting on `/api/admin/login`, and WebSocket/CORS/header hardening.
   - Audit path handling in `missionManager.ts`, `backupManager.ts`, `logTailer.ts`, and `setupManager.ts` for Windows path edge cases and path traversal.
   - Audit `backupManager.ts`: uses `tar -czf` on Windows (Windows Server 2025 includes `bsdtar` `tar.exe` in System32, verify Windows path flags & spaces in `Saved Games` paths!).

4. **Discord Bot & SQLite (`server/src/discordBot.ts`, `database.ts`, `moderationEngine.ts`):**
   - Verify slash command registration, permissions (`DISCORD_ADMIN_ROLE_ID`), embed length limits (Discord 1024-char field / 6000-char total limit), and reconnect resilience.
   - Check `database.ts` prepared statements, WAL checkpointing, and migration safety.

5. **Frontend Architecture & Performance (`web/src/`):**
   - Review `TacticalMap.tsx` lazy-mounting, dirty-checking, and MapLibre lifecycle when switching views or servers.
   - Review `AdminConsole.tsx` polling (`4s` overview + `3s` logs) and error states (e.g., what happens if `/api/admin/overview` returns 500 or network error).
   - Check Vite bundle splitting (`index-*.js` is currently ~1.47 MB / 401 KB gzip because MapLibre GL is bundled in the main chunk — lazy-loading `TacticalMap` with `React.lazy()` would also cut initial Setup/Admin load size dramatically!).

---

## 5. Useful Commands

```bash
# Run all 16 unit tests (server + web)
npm test

# Production build (TypeScript + Vite)
npm run build

# Run locally with 3-server Foothold mock simulator (use PORT=8484 on Mac if :8080 is taken)
MOCK_DCS=true PORT=8484 node server/dist/index.js
```
