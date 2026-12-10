# Zero-Disruption Migration Guide (3 Live Foothold Servers + DCSServerBot)

This guide walks you through installing **DCS Command Center** on Windows Server 2025 **without disturbing your 3 running Leka's Foothold campaigns** or losing a single byte of campaign progress.

---

## Why Your Existing Foothold Campaigns Are 100% Safe

1. **Zero edits to `Missions\Saves\`:** Your Foothold persistence files (e.g. `Foothold_AF_6.6.0.lua`, `Foothold_Ranks.lua`) are **never modified** (only read-only copied when you run a backup).
2. **Zero edits to `.miz` or `MissionScripting.lua`:** Unlike many DCS mods, our hook needs zero edits to your mission files or `MissionScripting.lua`.
3. **Side-by-Side Safe with DCSServerBot:** Our hook writes **only two new files** (`dcs-moving-map-hook.lua` and `dcs-moving-map-config.lua`) into each server's `Scripts\Hooks\` folder. Existing `DCSServerBot` hooks stay completely untouched, so you can run **both** simultaneously until you're 100% ready to turn DCSServerBot off.
4. **No Forced Restarts:** The setup wizard never stops or restarts your running `DCS_server.exe` instances, and leaves `Crash Auto-Recovery` **OFF** by default until you verify live telemetry.

---

## Running Both: Leave the Servers to DCSServerBot

To keep DCSServerBot as the tool that runs your servers (or to try the Command Center without changing anything), put this in `.env` before the first start:

```ini
ALONGSIDE_DCSSERVERBOT=true
```

With it on:
- **The Command Center never starts, stops, restarts or updates DCS.** Auto-start, crash/freeze recovery, scheduled restarts and the DCS updater are all off, the admin console hides those controls, and Discord's restart commands say to use DCSServerBot. When DCSServerBot restarts a server, the card just shows it stopped and then running again, with no crash alert.
- **In-game commands start with `!`** (`!help`, `!911`, `!linkme`, `!forgive`), because DCSServerBot uses `-` for its own (`-help`, `-linkme`, …), and players would otherwise get two answers. Set `CHAT_COMMAND_PREFIX` to choose something else (1 to 3 symbols). The map hook hides only its own `!linkme` codes from public chat and leaves DCSServerBot's `-linkme` alone.
- Everything else works as usual: live map, stats, replay, Discord, bans, mission tools (load/reload a mission, pause, kick) and Foothold.

Also:
- Give the Command Center **its own Discord bot** (its own `DISCORD_TOKEN`), or leave Discord blank.
- If DCSServerBot already changed `MissionScripting.lua`, leave `FOOTHOLD_PERSISTENCE` off.
- Ports: the Command Center uses TCP 8080 (web) and UDP 41234 (hook telemetry); change `PORT` / `UDP_PORT` if either is taken.

To hand the servers over to the Command Center later, see *Retiring DCSServerBot* below.

---

## Step-by-Step Installation (5 Minutes)

### 1. Copy This Repository to Windows Server 2025
Install **Node.js 24 LTS** (https://nodejs.org/) if not already installed, then copy or `git clone` this repository onto your Windows Server (e.g. `C:\DCS-Command-Center\`).

### 2. Launch the Visual Guided Setup Wizard
Open **PowerShell** in `C:\DCS-Command-Center\` and run:

```powershell
.\deploy\start-guided-setup.ps1
```

Your browser will automatically open **`http://127.0.0.1:8080/?view=setup`**:

- **Step 1 (Discover & Backup):** Confirm all 3 of your `Saved Games\DCS*` Foothold servers are auto-detected, and click **Snapshot Foothold Saves Now** to save a read-only `.tar.gz` backup of all 3 campaigns first.
- **Step 2 (Your DCS Servers):** Name each of your 3 Foothold servers (`Foothold Afghanistan`, etc.), verify their unique `commandPort` (`41235`, `41236`, `41237`), and keep **Crash Auto-Recovery OFF** for now.
- **Step 3 (Security & Network):** Set your `ADMIN_PASSWORD` and `PUBLIC_MAP_URL`.
- **Step 4 (Discord Bot):** Paste your Discord Bot credentials (or click **Skip Discord & Continue** to test the web map first).
- **Step 5 (Apply & Verify):** Click **Apply Configuration Safely**. This writes `.env`, `servers.json`, and copies ONLY our 2 standalone Lua files into each server's `Scripts\Hooks\`.

### 3. Register as an Auto-Starting Windows Service
Press `Ctrl+C` in PowerShell, then open **PowerShell as Administrator** and run:

```powershell
.\deploy\install-windows.ps1 -SkipHooks
Start-ScheduledTask -TaskName DCSCommandCenter
```

*(Using `-SkipHooks` preserves the exact per-server hook configs you just customized in the wizard!)*

### 4. Let Each DCS Server Pick Up the Hook Naturally
You do **not** need to kick players off right now. The next time each of your 3 Foothold servers restarts naturally (or at the end of a session):
- DCS loads `dcs-moving-map-hook.lua` alongside your existing Foothold campaign saves (completely undisturbed).
- Open `http://127.0.0.1:8080` — the server appears live in the TopBar switcher with all Foothold zones, credits, JTACs, CSARs, and `simFps`!

### 5. Retiring DCSServerBot (When You're Ready)
Once all 3 servers are green on the Live F10 Map and your Discord bot is responding cleanly:
1. Stop the `DCSServerBot` service / task.
2. Remove `ALONGSIDE_DCSSERVERBOT=true` from `.env` (and `CHAT_COMMAND_PREFIX` to go back to `-`), then restart the Command Center.
3. Enable **Crash / Freeze Auto-Recovery Watchdog** and your preferred **Auto-Restart Every Xh (Wait until empty)** schedule inside the `ADMIN` → `Servers & Scheduler` tab.
4. Optional: Remove the old `DCSServerBot` hook files from `Scripts\Hooks\` on your next scheduled restart.
