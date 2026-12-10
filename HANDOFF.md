# Engineering Handoff — DCS Command Center (`v1.2.2`)

**Repository:** `https://github.com/elibolton/dcs-command-center`  
**Local Path:** `/Users/elibolton/Documents/Repos/DCS Moving Map`  
**Current Version / Tag:** `v1.2.2` (branch `main`)  
**Stack:** Node.js 24+ (built-in `node:sqlite`, `process.loadEnvFile`), TypeScript, React 19, Vite, Tailwind CSS, MapLibre GL JS, `discord.js` v14, pure Lua 5.1 DCS Server Hook.

---

## 1. Live Production Environment (User's Setup)
- **Host:** Windows Server 2025 Standard (`WIN-MFFNCATF2F2`, `192.168.4.169`, 24 GB RAM) running as Proxmox VM `112 (dcs-win)` on `pve1` (no GPU passthrough -> browsers on the VM use software WebGL / SwiftShader).
- **Install Path on Windows VM:** `C:\dcs-command-center` (registered as Windows Scheduled Task `DCSCommandCenter`, HTTP/WS on `:8080`, UDP telemetry ingest on `:41234`, per-server UDP command ports on `:41235+`).
- **3 Existing Live DCS Dedicated Servers (Leka's Foothold campaigns):**
  1. `DCS.dcs_serverrelease` — running `Foothold_AF_6.5.0_Coldwar-Modern-Vietnam` (also has `Foothold_AF_6.6.0` downloaded on Mac)
  2. `DCS.server1` — running `Foothold_PG_6.5.0_Coldwar-Modern-Vietnam` (`port = 10306`, `pause_on_load = true`, `resume_mode = 2`)
  3. `DCS.server2` — third Foothold server instance (currently stopped during testing)
- **Critical Production Constraints:**
  - **Zero disruption to existing Foothold saves:** Never modify `Saved Games\DCS*\Missions\Saves\`, `.miz` files, or `serverSettings.lua`.
  - **`MissionScripting.lua` exception (approved Dec 2026):** Foothold can only save with `io` + `lfs`, so `deploy\enable-foothold-persistence.ps1` comments out exactly `sanitizeModule('io')` and `sanitizeModule('lfs')`. `os`/`require`/`package` stay removed, and the original is kept as `MissionScripting.lua.dcscc-original`. With `FOOTHOLD_PERSISTENCE=true`, the Command Center re-applies this after DCS updates.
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
│   ├── wsHub.ts                     # WebSocket broadcaster (snapshots + 500 ms deltas, per-message deflate, admin vs public feed)
│   ├── appUpdate.ts                 # Version, last self-update result, starts the update task
│   ├── chatPrefix.ts                # In-game command prefix ("-", or "!" alongside DCSServerBot)
│   ├── hookUpdater.ts               # Keeps each server's dcs-moving-map-hook.lua in step with the repo
│   ├── httpSupport.ts               # Security headers, rate limits, gzip, static file serving
│   ├── routes/                      # publicRoutes.ts (health, replay, stats), adminRoutes.ts (/api/admin/*), context.ts
│   ├── worldParsing.ts              # Hook packet validation/parsing, unit-change test, spatial grid
│   ├── unitClasses.ts               # Shared unit-type patterns (SAM, tanker, AWACS, carrier, ...)
│   ├── fogOfWar.ts                  # Public-map fog of war: detections/sensor ranges, memory of last-seen, message filters
│   ├── replay.ts                    # Last-hour replay recorder (fog-filtered for the public)
│   ├── footholdStats.ts             # Foothold campaign statistics
│   ├── footholdPersistence.ts       # Keeps Foothold saving enabled in MissionScripting.lua (io/lfs only)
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
│   ├── components/ReplayBar.tsx, WeaponInspector.tsx, FootholdCampaign.tsx, FogNotice.tsx, MapListPanel.tsx
│   ├── components/AdminLogsTab.tsx, AdminMissionsTab.tsx, AdminModerationTab.tsx  # admin console tabs
│   ├── hooks/useDialogFocus.ts      # Focus in/out and Escape for the side panels
│   ├── hooks/useReplay.ts           # Replay index/frame loading and play clock
│   └── lib/                         # air3dLayer, geo, icons, mapLayers, mapList, mapStyle, mgrsGrid, missionOverlays, motion, northUpControl, replay, samRanges, search, targeting, theaters, view3d
└── deploy/
    ├── start-guided-setup.ps1       # Zero-disruption Guided Setup launcher
    ├── install-windows.ps1          # Firewall rules + DCSCommandCenter Scheduled Task installer
    ├── self-update.ps1              # Fetch, build, restart, health-check; rolls back on failure
    ├── install-auto-update.ps1      # Registers the DCSCommandCenterUpdate task (daily, plus 'Update now')
    ├── update-hooks.ps1             # Manual version of the automatic hook update (HOOK_AUTO_UPDATE=false)
    ├── .env.example, servers.example.json, Caddyfile, MIGRATING_FROM_DCSSERVERBOT.md
```

---

## 3. What Has Been Verified vs. Live Testing Status

### Verified Passing
- **Lua Tests:** `dcs-hook/test/hook_test.lua` loads the real hook and collector with DCS stubbed and checks the telemetry packets and command handling (token check, kick, ban sync, frame error guard). CI runs it with Lua 5.1: `lua5.1 dcs-hook/test/hook_test.lua dcs-hook/dcs-moving-map-hook.lua`.
- **Unit Tests:** `npm test` runs the server suite (vitest, including process-level crash, auth-matrix and header tests in `server/test/http.test.ts`) and the web suite (map logic: motion smoothing, targeting and bomb ballistics, overlays, replay, search, the live-update merge, log filtering). Run it for the current count.
- **Build & CI:** `npm run build` (`tsc` + `vite build`) clean; GitHub Actions CI (`.github/workflows/ci.yml`) green on Node 24.
- **Live on Windows Server 2025 (`192.168.4.169:8080`):**
  - Backend running cleanly (~5% VM CPU), Web UI reachable from Mac browser.
  - Windows `DCS_server.exe` PID adoption (`PID 3512`, `PID 13848`) and per-process RAM (`12.3 GB`, `3.8 GB`) confirmed working live.
  - LuaSocket + UDP `:41234` + `INGEST_TOKEN` auth confirmed working (`droppedAuth = 0`, `droppedMalformed = 0`, live `mission_reset` packets received with real mission names).

### Hotfix Applied in `v1.2.2` (Live Crash Discovery)
1. **CRITICAL FINDING — `net.dostring_in("server", ...)` causes `0xC0000005` (`3221225477`) Access Violation in DCS 2.9:**
   - Calling `net.dostring_in("server", ...)` from a GameGUI hook crashed both `DCS.dcs_serverrelease` and `DCS.server1` immediately on mission load.
   - `v1.2.2` removes `"server"` completely and only calls `net.dostring_in("mission", ...)`, logging any injection error at `INFO` level in `dcs.log` while always falling back to `DCS.getCurrentMission()` in `pushMeta()` so servers stay online.
   - Also sets `cwd: path.dirname(exe)` when spawning `DCS_server.exe` in `serverManager.ts`.
2. **Bare-Key `serverSettings.lua` Parser (`server/src/dcsSettingsReader.ts`):**
   - Real DCS 2.9 `serverSettings.lua` uses bare Lua keys (`port = 10306`, `current = 2`, `missionList = { ... }`) rather than `["port"] = 10306`. Fixed & unit-tested.

---

## 4. High-Priority Areas for Claude Code Review

> **Status (Dec 2026):** this audit has been completed and fixed in commits `521fcc1`, `15f6e50`, `3da9bf9` and `d4405d4`. The fixes are **not yet deployed** to the Windows VM; see **§6** below. The list is kept for reference.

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
# Run all unit tests (server + web)
npm test

# Production build (TypeScript + Vite)
npm run build

# Run locally with 3-server Foothold mock simulator (use PORT=8484 on Mac if :8080 is taken)
MOCK_DCS=true PORT=8484 node server/dist/index.js
```

---

## 6. Deploying the Audit Fixes to the Windows VM

These steps take the VM from `v1.2.2` (`d0f7b8f`) to `main` (`d4405d4` or later). Run everything in an **elevated PowerShell** on `WIN-MFFNCATF2F2`.

**Downtime:**
- The map and admin console are down for about a minute while the Command Center restarts.
- Each DCS server must also be restarted to load the new hook, and players on it are disconnected. Do this when the servers are empty.

### 6.1 Back up first

```powershell
cd C:\dcs-command-center
git rev-parse --short HEAD          # note this; it's what you roll back to
$stamp = Get-Date -Format yyyyMMdd-HHmm
mkdir "C:\dcs-cc-predeploy-$stamp" | Out-Null
Copy-Item .env, servers.json, data\dcs-command.db "C:\dcs-cc-predeploy-$stamp\"
```

(Copy the database while the Command Center is stopped if you want a guaranteed-clean copy. Alternatively, use **Admin → Missions & Backups → Create Backup** before stopping it.)

### 6.2 Update and rebuild the Command Center

```powershell
Stop-ScheduledTask -TaskName DCSCommandCenter   # DCS servers keep running (they are spawned detached)
cd C:\dcs-command-center
git pull
npm install                                     # no new dependencies, but keeps node_modules in sync
npm run build
```

### 6.3 Check `.env` before starting

- **`ADMIN_PASSWORD` must be set.** Outside mock mode the admin console no longer runs open without a password. If it's blank, the first start writes a one-time code to `data\setup-code.txt`; use that code to sign in and run Setup.
- **Quote passwords containing `#`, spaces or quotes**, e.g. `ADMIN_PASSWORD='abc#def'`.
  - The old code wrote these unquoted, so everything after `#` was dropped. If your password has a `#`, the old version was really using only the part before it.
  - After quoting, the full password is the one that works. Re-running Guided Setup writes quoted values automatically.
- **Optional new settings** (defaults shown in `deploy/.env.example`):
  - `TK_DECAY_PER_DAY`, `TK_SPECTATE_THRESHOLD`
  - `ADMIN_SESSION_HOURS`
  - `CHAT_RETENTION_DAYS`, `COMBAT_RETENTION_DAYS`
  - `BACKUP_KEEP`

### 6.4 Start the Command Center and check it

```powershell
Start-ScheduledTask -TaskName DCSCommandCenter
Start-Sleep 5
Invoke-RestMethod http://127.0.0.1:8080/api/health | ConvertTo-Json -Depth 4
```

Expect `ok: true`. On the first start, the database migration deletes old `hit` rows from `combat_log`. On a large database this can take a few extra seconds.

### 6.5 The hooks update themselves; restart each DCS server

When the Command Center starts (and every 10 minutes), it copies `dcs-hook\dcs-moving-map-hook.lua` into every managed server whose `Scripts\Hooks` already has `dcs-moving-map-config.lua`, if the copy there differs. It replaces only that one file: configs, Foothold saves, `.miz` files, DCSServerBot and other hooks are left alone. The server card in Admin → Servers then says "A new map hook was installed… Restart this server to load it". To manage hooks by hand instead, set `HOOK_AUTO_UPDATE=false` and run `.\deploy\update-hooks.ps1`.

**Restart every DCS server** (Admin → Servers → Restart, or `/server restart` in Discord), **one at a time**:
- A stop is now graceful. It can take up to ~20s, then falls back to a force-kill. Either result is reported.
- Until a server has restarted, its old hook still runs. An old hook mis-handles the new split ban list (only the last part's bans apply) and doesn't confirm commands. **Don't leave a server on the old hook.**

### 6.6 Verify on each server

1. **Check the mission collector.** This answers the open question from §4.1.

   ```powershell
   Get-ChildItem "$env:USERPROFILE\Saved Games\DCS*\Logs\dcs.log" | ForEach-Object {
     "== $($_.Directory.Parent.Name)"; Select-String -Path $_.FullName -Pattern 'DCSMovingMap' | Select-Object -Last 8
   }
   ```

   - `Mission collector injected into the scripting engine (via a_do_script).` means the collector is running.
   - `WARN: a_do_script ran but its result is not visible…` means the bridge can run code in the scripting engine but can't read results back. Report this line.
   - `Collector diagnostic: …` lines contain the exact Lua error from a failing collector call.

   > **Resolved Dec 2026:** live logs on DCS 2.9 showed that `net.dostring_in("mission", …)` reaches the mission's *trigger* state. That state has `a_do_script` but no `world`/`coalition`/`timer`/`env` and no Foothold `bc`. The hook now runs the collector inside the scripting engine through `a_do_script` (see `sseCall` in the hook), with no `MissionScripting.lua` edits.
2. **Check the admin console.** Every browser has to sign in once more, because the session store changed. After that, sign-ins survive restarts.
3. **Kick a test player** from **Admin → Moderation & Watchlist** or with `/kick`. The result should be confirmed (e.g. "kick confirmed by …" or "Player not found"). If it says *"did not confirm"*, the server is still on the old hook or the `INGEST_TOKEN` doesn't match.
4. **Run `/status` in Discord.** It should answer even with many pilots online. Long lists are now trimmed instead of crashing the bot.

### 6.7 Expected behaviour changes

- **Stats:**
  - Deaths are counted once per death, and friendly kills no longer add a kill.
  - Flight time only counts while a pilot is in a slot.
  - Existing totals are **not** recalculated.
- **Team-kill points:**
  - They fade by 10 per day.
  - One team kill now only warns; a second one moves the player to spectators.
- **Scheduler:**
  - Scheduled restarts skip servers an admin stopped on purpose.
  - "Restart when empty" waits for live data confirming 0 players.
- **The public map and stats no longer show UCIDs or Discord IDs.** Admins still see them in the console.
- **Freeze watchdog:** it only force-restarts when telemetry is silent **and** `DCS_server.exe` CPU is flat for 60s. Otherwise it posts one alert and leaves the server running.
- **After a DCS update,** servers relaunch one at a time, 15s apart.

### 6.8 Rollback

The database changes are additive (a new `admin_sessions` table and a `players.tk_updated_at` column), so the older version still runs on the migrated database.

```powershell
Stop-ScheduledTask -TaskName DCSCommandCenter
cd C:\dcs-command-center
git checkout <hash from 6.1>        # e.g. d0f7b8f
npm run build
Start-ScheduledTask -TaskName DCSCommandCenter   # puts the matching old hook back by itself
```

Then restart each DCS server. Use `git checkout main` to go forward again.

### 6.9 Still open after deploying

- **Foothold saves:** confirmed broken on the VM (`[Persistence] Campaign write failed: nil`, because stock `MissionScripting.lua` removes `io`/`lfs`). Fix: see **§6.10**.
- **Public map visibility:** all F10 marks and red units are visible to anyone with the map URL. Decide whether to hide red units or marks from the public view.
- **Optional Caddy IP allowlist:** if the map is exposed through Caddy, `deploy/Caddyfile` has a commented-out allowlist for `/api/admin/*` and `/api/setup/*`. Enable it if you only administer from known IPs.
- **Firewall rule tightening:** `install-windows.ps1` now limits the UDP ingest firewall rule to `LocalSubnet`. Existing installs keep their old rule unless the script is re-run. The hooks talk over `127.0.0.1`, so this only matters if remote hooks were ever intended.

### 6.10 Enable Foothold campaign saving

Foothold writes its campaign (`Missions\Saves\*.lua`, `Foothold_Ranks.lua`) with Lua `io` and finds the folder with `lfs`. DCS's stock `Scripts\MissionScripting.lua` removes both, so every save fails and each restart resets the campaign. Foothold's own scripts need nothing else; only the bundled MOOSE library uses `os`, and it guards those calls.

In an **elevated** PowerShell:

```powershell
cd C:\dcs-command-center
git pull
npm run build
.\deploy\enable-foothold-persistence.ps1 -Status   # shows the current state
.\deploy\enable-foothold-persistence.ps1           # comments out only sanitizeModule('io') and ('lfs')
```

Then add `FOOTHOLD_PERSISTENCE=true` to `.env` and restart the Command Center (`Stop-ScheduledTask` / `Start-ScheduledTask -TaskName DCSCommandCenter`). From then on it re-applies the change at startup and right after each DCS update, before servers relaunch, because updates restore the stock file.

Next, **restart each DCS server** so missions load with `io`/`lfs`. Check:
- `dcs.log` no longer shows `[Persistence] Campaign write failed`.
- `Saved Games\DCS.<server>\Missions\Saves\` gets fresh files within a few minutes of play.

**Notes:**
- **Every mission this server loads can now read and write files.** Only run missions you trust. That matters most for `.miz` uploads through the admin console.
- **Undo** with `.\deploy\enable-foothold-persistence.ps1 -Revert`, or copy `Scripts\MissionScripting.lua.dcscc-original` back. Set `FOOTHOLD_PERSISTENCE=false` too, or the next start re-applies it.
- **Campaigns that already reset aren't recovered.** Saving starts from the current in-mission state.

---

## 7. Operations Runbook

**Automatic updates**
- Turn on once, in PowerShell as Administrator, as the user that runs `DCSCommandCenter`: `cd C:\dcs-command-center; .\deploy\install-auto-update.ps1` (daily at 05:00 VM time; `-At 04:30` to change it, `-ManualOnly` for no daily run, `-Remove` to turn it off).
- `deploy\self-update.ps1` then fetches `main`, fast-forwards, runs `npm ci` only if `package-lock.json` changed, builds, restarts `DCSCommandCenter` and waits up to 2 minutes for `/api/health`. If the build fails or the new version doesn't answer, it resets to the previous commit, rebuilds it and starts it again.
- It refuses to update if tracked files were edited on the VM or the VM has commits GitHub doesn't. It never touches `.env`, `servers.json`, `data\` or Saved Games. DCS servers keep running; map viewers reconnect within seconds. The new map hook is copied in automatically and loads at each DCS server's next restart.
- Admin console header: installed version and commit, last result, **Update now**. Result file `data\update-status.json`, log `data\logs\self-update.log`.
- A commit on `main` goes to the VM at the next run, so keep `main` deployable (CI runs the tests on every push).

**Where things are logged**
- Command Center: stdout/stderr of the `DCSCommandCenter` scheduled task. The installer starts `node` directly, so that output is discarded. To keep it, with the previous run's log rotated on each start, point the task at PowerShell instead (run once, elevated):
  ```powershell
  $repo = 'C:\dcs-command-center'
  $cmd = "`$log = '$repo\data\service.log'; if (Test-Path `$log) { Move-Item `$log `"`$log.1`" -Force }; " +
         "& node '$repo\server\dist\index.js' *> `$log"
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -Command $cmd" -WorkingDirectory $repo
  Set-ScheduledTask -TaskName DCSCommandCenter -Action $action
  ```
  That keeps the current run (`service.log`) and the one before (`service.log.1`). Startup prints `[Security]` lines for placeholder secrets and the UDP bind address.
- Hook: each server's `Saved Games\<server>\Logs\dcs.log`, lines tagged `[DCSMovingMap]` (`[ERROR]` for frame or command failures, logged at most every 30 s). The admin console's **Live dcs.log** tab tails the same file.

**Restoring a backup**
Backups are `data\backups\dcs-backup-<time>.tar.gz` (every 6 h, the newest `BACKUP_KEEP` = 14 kept; also downloadable from Admin → Missions & Backups). Each holds `dcs-command.db` (stats, bans, watchlist, sessions), `saves\<serverId>\*.lua` (that server's Foothold `Missions\Saves` files) and `manifest.json`.
1. Stop the Command Center: `Stop-ScheduledTask -TaskName DCSCommandCenter`.
2. Unpack into an empty folder: `mkdir C:\restore; tar -xzf C:\dcs-command-center\data\backups\dcs-backup-<time>.tar.gz -C C:\restore`.
3. Database: keep the current one aside (`Move-Item data\dcs-command.db data\dcs-command.db.before-restore`), copy `C:\restore\dcs-command.db` into `data\`, and delete any `dcs-command.db-wal` / `-shm` next to it.
4. Foothold progress (only if you mean to roll the campaign back): stop that DCS server first, then copy `C:\restore\saves\<serverId>\*` into its `Saved Games\<server>\Missions\Saves\`. The Command Center never writes there itself; this step is always manual.
5. Start the Command Center again: `Start-ScheduledTask -TaskName DCSCommandCenter`. Admins sign in again only if the restored database predates their session.

**When the hook protocol changes** (`PROTOCOL_VERSION` in `dcs-moving-map-hook.lua`, now 2)
1. Update the Command Center (`git pull`, `npm run build`, restart the task). It accepts older hooks.
2. On startup it copies the new hook into every server (only `dcs-moving-map-hook.lua`; configs stay). `deploy\update-hooks.ps1` does the same by hand, for `HOOK_AUTO_UPDATE=false`.
3. Restart each DCS server when convenient. Until then its admin card says a new hook is waiting.

**Security checklist**
- Real `ADMIN_PASSWORD` and `INGEST_TOKEN` (the `change-me` examples are refused).
- Admin work over HTTPS (Caddy or Cloudflare Tunnel): over plain HTTP from another machine the console shows a warning, because the sign-in crosses the network unencrypted.
- UDP 41234 open only to the DCS machines (`-RemoteAddress`), or not at all when DCS runs on the same VM.

