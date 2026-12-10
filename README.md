# DCS Command Center

**A unified Live F10 Moving Map, Leka's Foothold Campaign Dashboard, Persistent Pilot Stats & Killboard, Windows Server 2025 Process Manager, and Discord Bot for DCS World Dedicated Servers.**

Built to run as a single lightweight **Node.js 24** process using built-in `node:sqlite` — **no PostgreSQL installation, no Python virtualenvs, no `MissionScripting.lua` edits, no `.miz` modifications, and zero disruption to existing Foothold campaigns or DCSServerBot setups.**

---

## Highlights

### 🗺️ Live F10 Tactical Moving Map (`MAP`)
* **60 FPS WebGL MapLibre GL JS** map with client-side dead-reckoning interpolation, aircraft breadcrumb trails, SAM engagement rings, airbases, bullseyes, F10 marks, and active in-flight missiles.
* **MAP / ALT / SAT Basemaps:** Instant zero-flicker switching between Esri Dark Gray Tactical, OpenTopoMap (ALT), and Esri World Imagery (SAT).
* **Pilot Tools:** BRAA / Range Ruler (`R` hotkey), live cursor Lat/Lon DMS + **MGRS** + **Bullseye BRAA** readout, unit search, telemetry inspector (Alt MSL, GS, Mach, Heading, Fuel, Health, Emitter status), and **Follow Camera**.
* **Mission picture:** the mission editor's drawings (lines, shapes, text) and, on request, trigger zones; a **wind & weather** layer with wind arrows at the surface, 10k, 20k and 30k ft plus airfield temperature, QNH and wind; and **sensor rings** showing which units each side has actually detected (radar, visual, optics, IRST, RWR, datalink).
* **Weapons & targeting:** click any missile or bomb for its target, time to impact and (for bombs) the predicted impact point; radar-lock and guidance lines; JTAC and script laser spots with their codes.
* **3D view:** terrain in 3D with aircraft drawn at their altitude and SAM threat domes (right-drag to tilt).
* **Fog of war for the public map:** per server (`fogOfWar` in `servers.json`, default on for Foothold), the public sees only what the other side has detected or what is within sensor range of its players; admins always see everything.
* **Replay:** the last hour of every server is kept in memory; the timeline under the map replays it at 1–60× with shots and kills marked.
* **Multi-Server Switcher:** Monitor all of your DCS servers from one browser tab with automatic theater panning (Afghanistan, Syria, Caucasus, Persian Gulf, Sinai, Nevada, Marianas, Kola, South Atlantic, Iraq, Normandy, The Channel, Germany CW).

### 🚩 Native Leka's Foothold 6.6+ Campaign Mode
* **Auto-detects `_G.bc` (`ZoneCommander v2`)** with zero `.miz` edits — falls back seamlessly to standard F10 mode on non-Foothold missions.
* **Zone Network & Supply Lines:** Capturable zone circles colored Blue / Red / pulsing Amber (Neutral — ready for crate capture) + dashed frontline/supply connections.
* **Click-a-Zone Strike Brief:** Upgrade tier, elevation (ft MSL), critical infrastructure health, live defender breakdown (`SAM / Armor / Infantry / Heli`), and one-click copyable **DDM / DMS / MGRS / Bullseye** coordinates formatted for Hornet/Viper/A-10/Apache UFC/CDU entry.
* **Foothold Command & Watchdog Drawer:** Campaign progress bar, Blue/Red coalition credits, active **JTAC laser codes**, **CSAR beacons**, dynamic **CAS/SEAD/RECON** missions, live **Tanker/AWACS/Carrier** radios (`bc.supportRadioSettings`), dropped **CTLD crates**, player ranks + unbanked credits, and automated Admin Watchdog alerts (stalled convoys, lone defenders holding up zone flips, neutral capture opportunities).
* **Cockpit Mode HUD:** Pin your own jet for a compact single-line HUD strip showing your Bullseye, unbanked credits RTB reminder, and nearest threat BRAA.

### 🏆 Persistent Pilot Stats & Killboards (`STATS`)
* Built-in `node:sqlite` (`data/dcs-command.db`) tracks career flight hours, Air-to-Air, SAM/SEAD, Ground, and Ship kills, takeoffs, landings, ejections, deaths, K/D ratio, Foothold ranks, and cross-server killboards.

### 🖥️ Server Admin Console, Scheduler, Backups & Moderation (`ADMIN`)
* **Process Watchdog, Auto-Start & DCS Auto-Updater:** Start / Stop / Restart / Reload `.miz` on Windows Server 2025 `DCS_server.exe` instances, per-server **Auto-Start on Boot** (staggered 15s launch with automatic adoption of already-running `DCS_server.exe` PIDs so live servers are never duplicated), real **DCS Simulation FPS (`simFps`)** readout, crash/freeze auto-recovery, and one-click or scheduled unattended `DCS_updater.exe --quiet update`.
* **Scheduler:** Per-server timed restarts with 5m/1m in-game countdowns and **Wait Until Empty** / **Restart When Empty** queueing.
* **Mission Browser & `.miz` Upload:** Browse, upload (up to 150 MB), and load `.miz` files directly from the browser — no RDP needed.
* **Automated Foothold Save & DB Backups:** Scheduled `.tar.gz` backups of `Saved Games\*\Missions\Saves\*.lua`, `Foothold_Ranks.lua`, and `dcs-command.db` with 1-click download.
* **Moderation & Live `dcs.log`:** Bidirectional DCS ↔ Discord ↔ Web chat bridge, Kick/Spectate, permanent & expiring **Temp UCID Bans**, **Player Watchlist** connect alerts, Teamkill auto-punish with `-forgive`, `-911` admin paging, and a color-coded live `dcs.log` viewer.

### 🤖 Built-In Discord Bot & 5-Step Guided Setup (`SETUP`)
* Auto-updating live server & Foothold status embeds with direct F10 Map deep-link buttons, zone-flip/CSAR/crash alerts, bidirectional chat bridge, and 16 slash commands.
* Visual **5-Step Guided Setup Wizard** (`/?view=setup`) that auto-discovers existing `Saved Games\DCS*` servers read-only, snapshots Foothold saves first, and installs hooks strictly additively — **safe to run side-by-side with DCSServerBot**.

---

## Architecture

```mermaid
flowchart LR
    subgraph DCS["DCS Dedicated Server(s) (Windows Server 2025)"]
        Hook["Pure Lua Hook<br/>(Scripts/Hooks/dcs-moving-map-hook.lua)"]
        Proc["DCS_server.exe + DCS_updater.exe"]
    end

    subgraph Core["DCS Command Center (Node.js 24 + TypeScript)"]
        UDP["Bidirectional Non-Blocking UDP<br/>(Telemetry :41234 / Commands :41235+)"]
        DB["Built-in node:sqlite<br/>(Stats, Killboard, Bans, Watchlist, Chat)"]
        Mgr["Process Watchdog, Scheduler,<br/>Backups, .miz Manager & Log Tailer"]
        Bot["Discord Bot (discord.js)"]
        WebSrv["HTTP + WebSocket Server (:8080)"]
        Hook <--> UDP
        Proc <--> Mgr
        UDP <--> DB
        UDP <--> Bot
        UDP <--> WebSrv
        Mgr <--> WebSrv
        Mgr <--> Bot
        DB <--> WebSrv
        DB <--> Bot
    end

    subgraph Users["Clients"]
        UI["Web App (MAP · STATS · ADMIN · SETUP)"]
        Disc["Discord Server"]
        WebSrv <--> UI
        Bot <--> Disc
    end
```

---

## Quick Start 1: Try the 3-Server Demo Locally (macOS / Linux / Windows)

Requires **Node.js 24+**.

```bash
git clone https://github.com/elibolton/dcs-command-center.git
cd dcs-command-center
npm install
npm run dev
```

Open **http://localhost:5173** to explore 3 simulated DCS servers (**Leka's Foothold — Afghanistan**, **Leka's Foothold — Syria**, and **Caucasus Training**) with live aircraft, SAM rings, missiles, Foothold zones, SQLite leaderboards, and the full Admin & Setup Wizard UIs.

---

## Quick Start 2: Zero-Disruption Install on Windows Server 2025

Designed so existing live Foothold servers and `DCSServerBot` remain **100% undisturbed** during setup.

### 1. Prerequisites
* **Node.js 24 LTS** (https://nodejs.org/)
* **Git** (or download the ZIP release from GitHub)

### 2. Clone & Launch the Visual Guided Setup Wizard
Download the release ZIP (or `git clone`), then **double-click `Start-Guided-Setup.bat`** — or open **PowerShell** on your Windows Server 2025 machine:

```powershell
git clone https://github.com/elibolton/dcs-command-center.git
cd dcs-command-center
.\deploy\start-guided-setup.ps1
```

This builds the app and opens Setup at **`http://127.0.0.1:8080/?view=setup`**. The first time, it asks for a one-time setup code, which is printed in the PowerShell window (and saved in `data\setup-code.txt`). Setup never stops or restarts DCS, and never changes missions, campaign saves, `MissionScripting.lua` or other hooks:
1. **Find servers:** lists each `Saved Games\DCS*` folder (read-only), with an optional one-click backup of campaign saves.
2. **Your servers:** whether DCSServerBot keeps running the servers (it's preselected when found) or the Command Center does; each server's name on the map and its short ID.
3. **Access & network:** the admin password, and the map address used in Discord links (your network address is suggested). Ports and the telemetry token are under "advanced".
4. **Discord (optional):** bot token and IDs, with a how-to and an invite link.
5. **Review & apply:** shows what will change, and won't apply until everything is filled in correctly. It then writes `.env` and `servers.json`, adds the two map hook files to each server's `Scripts\Hooks`, and shows each server joining the map at its next restart.

**Running Setup again** (to add a server or change a setting) starts from your current settings. It keeps everything it doesn't ask about, keeps the admin password and Discord token when those boxes are left blank, and keeps the telemetry token, so running servers stay on the map. When the Command Center already runs as a service, the launcher just opens Setup in it.

### 3. Register as an Auto-Starting Windows Service
Press `Ctrl+C` in PowerShell, then open **PowerShell as Administrator**:

```powershell
.\deploy\install-windows.ps1 -SkipHooks
Start-ScheduledTask -TaskName DCSCommandCenter
```

The next time each DCS server restarts naturally, it loads the hook automatically while preserving all Foothold saves and lights up live on your map!

### 4. (Optional) Turn On Automatic Updates

```powershell
.\deploy\install-auto-update.ps1          # every day at 05:00; add -At 04:30 to change the time
```

Each run fetches the latest version from GitHub, builds it and restarts the Command Center, then checks that it answers. If anything fails, it goes back to the version that was running. DCS servers stay up, and each picks up the new map hook at its next restart. The admin console shows the installed version and the last result, and has an **Update now** button. `-ManualOnly` keeps just the button; `-Remove` turns it off.

> See **[deploy/MIGRATING_FROM_DCSSERVERBOT.md](deploy/MIGRATING_FROM_DCSSERVERBOT.md)** for a complete side-by-side cutover guide from DCSServerBot, and **[dcs-hook/INSTALL.md](dcs-hook/INSTALL.md)** for manual hook installation.

---

## Exposing Publicly Over HTTPS

Use **[deploy/Caddyfile](deploy/Caddyfile)** with [Caddy](https://caddyserver.com/) (automatic free Let's Encrypt HTTPS + `wss://` WebSocket proxying):

```caddyfile
map.yourdomain.com {
    encode gzip
    reverse_proxy 127.0.0.1:8080
}
```

The shipped Caddyfile also adds security headers and has an optional, commented-out block that limits `/api/admin/*` and `/api/setup/*` to IP addresses you trust.

Or point a **Cloudflare Tunnel** (`cloudflared`) at `http://127.0.0.1:8080` — no router port-forwarding required.

---

## On an iPad (Home Screen App)

The map, stats and admin console are built for touch as well as mouse: larger tap targets on touch screens, a tap radius around unit symbols, tap-for-coordinates, two-finger tilt in 3D, and layouts checked in portrait and landscape from iPad mini to iPad Pro.

To install it as an app: open the map in **Safari**, tap **Share → Add to Home Screen**. It then opens full screen, without Safari's toolbars, under its own icon ("DCS Map").

- Use the **HTTPS** address (see below). Over plain HTTP it still installs and works, but iPadOS won't cache the app for quick launch, and admin sign-in would cross the network unencrypted.
- Live data always comes straight from the server: the app caches only its own files, never positions, stats or admin data.
- After an update, close and reopen the app once to pick up the new version.

## Discord Bot Commands & In-Game Chat Commands

### Discord Slash Commands
| Command | Access | Description |
| :--- | :---: | :--- |
| `/status [server]` | Public | Live server & Foothold status card + F10 Map link |
| `/map [zone]` | Public | Direct link to Live F10 Map (optionally deep-linked to a zone) |
| `/brief <zone>` | Public | Foothold zone UFC/CDU coordinates & defender breakdown |
| `/pilots` | Public | Online pilots, airframes, ranks, and unbanked Foothold credits |
| `/leaderboard [metric]` | Public | Top 10 career pilots (Kills, Flight Hours, A/A, SAM, Ground, Landings) |
| `/stats <pilot>` | Public | Career pilot profile from SQLite |
| `/linkme` | Public | Generates a 10-minute code to link Discord ↔ DCS UCID |
| `/server <action> [server_id]` | Admin | Start, Stop, Restart, Restart Mission, or Run DCS Auto-Updater |
| `/missions [server_id]` | Admin | List available `.miz` mission files on a server |
| `/loadmission <filename> [server_id]` | Admin | Load a `.miz` file live |
| `/backup` | Admin | Trigger immediate Foothold saves + SQLite `.tar.gz` backup |
| `/kick <pilot> [reason]` | Admin | Kick player from DCS |
| `/ban <target> <reason> [duration_hours]` | Admin | Permanent or temporary UCID ban synced across all servers |
| `/unban <ucid>` | Admin | Remove a UCID ban |
| `/watch <add\|remove\|list>` | Admin | Manage player watchlist (alerts Discord on join) |
| `/say <message> [server_id]` | Admin | Broadcast message to DCS in-game HUD + chat |

### In-Game DCS Chat Commands
Shown with the default `-`. With `ALONGSIDE_DCSSERVERBOT=true` they start with `!` instead (`!help`), or with whatever `CHAT_COMMAND_PREFIX` says.

| Command | Description |
| :--- | :--- |
| `-911 <message>` | Immediately pages Admins in Discord with your server, callsign, and UCID |
| `-linkme <CODE>` | Links your DCS UCID to your Discord account (hidden from public chat) |
| `-forgive` | Forgives a friendly-fire teamkill within 60 seconds and refunds TK points |
| `-help` | Sends a private list of available in-game commands |

---

## Configuration Reference

See **[deploy/.env.example](deploy/.env.example)** and **[deploy/servers.example.json](deploy/servers.example.json)**.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `8080` | Web UI, REST API, and WebSocket port |
| `UDP_PORT` | `41234` | UDP telemetry ingest port from DCS hooks |
| `INGEST_TOKEN` | *(empty)* | Shared secret between Lua hooks and relay. Without it, UDP ingest only listens on 127.0.0.1 |
| `UDP_BIND` | `0.0.0.0` with a token, `127.0.0.1` without | Address the UDP ingest listens on |
| `ALONGSIDE_DCSSERVERBOT` | `false` | DCSServerBot runs the same DCS servers: the Command Center never starts, stops, restarts or updates DCS, and chat commands default to `!` ([guide](deploy/MIGRATING_FROM_DCSSERVERBOT.md#running-both-leave-the-servers-to-dcsserverbot)) |
| `CHAT_COMMAND_PREFIX` | `-` (`!` alongside DCSServerBot) | What starts an in-game command, 1–3 symbols |
| `HOOK_AUTO_UPDATE` | `true` | Keep each server's `dcs-moving-map-hook.lua` the same as this install's (servers already set up only; a restart loads it) |
| `ADMIN_PASSWORD` | *(empty)* | Password protecting `/api/admin/*` and the `ADMIN` / `SETUP` UI |
| `PUBLIC_MAP_URL` | `http://localhost:8080` | Public URL used in Discord embeds and `/map` deep links |
| `MOCK_DCS` | `false` | Set `true` to run the 3-server local simulator |
| `SERVERS_CONFIG` | `./servers.json` | Path to managed DCS server instances JSON |
| `DB_PATH` | `./data/dcs-command.db` | Persistent SQLite database path |
| `BACKUP_INTERVAL_HOURS` | `6` | Automated Foothold saves + DB backup interval |
| `BACKUP_KEEP` | `14` | Number of backup archives kept |
| `TK_KICK_THRESHOLD` | `30` | Friendly-fire points that trigger an auto-kick |
| `TK_SPECTATE_THRESHOLD` | `20` | Friendly-fire points that move a player to spectators |
| `TK_DECAY_PER_DAY` | `10` | Friendly-fire points forgiven per day (`0` = never) |
| `ADMIN_SESSION_HOURS` | `168` | How long an admin web sign-in lasts |
| `FOOTHOLD_PERSISTENCE` | `false` | Keep Foothold saving enabled: re-applies the `io`/`lfs` change to `MissionScripting.lua` at startup and after DCS updates (see `deploy\enable-foothold-persistence.ps1`) |
| `CHAT_RETENTION_DAYS` / `COMBAT_RETENTION_DAYS` | `90` | Chat / combat log history kept (`0` = forever); career stats are always kept |
| `DISCORD_TOKEN` / `DISCORD_CLIENT_ID` | *(empty)* | Enables the built-in Discord bot when set |
| `DISCORD_GUILD_ID` / `DISCORD_ADMIN_ROLE_ID` | *(empty)* | Guild for instant slash-command sync + Admin role gate |
| `DISCORD_STATUS_CHANNEL_ID` / `DISCORD_ALERTS_CHANNEL_ID` / `DISCORD_CHAT_CHANNEL_ID` | *(empty)* | Channels for live status embeds, alerts, and chat bridge |

---

## Troubleshooting

* **Server not showing up on the map?** Check `Saved Games\<Server>\Logs\dcs.log` for `[DCSMovingMap]`. Confirm `dcs-moving-map-config.lua` has matching `port = 41234` and `token = <INGEST_TOKEN>`.
* **Running side-by-side with DCSServerBot?** Totally supported — both hooks run cleanly in `Scripts\Hooks\`. Keep `Crash Auto-Recovery` disabled in `ADMIN` until you stop DCSServerBot so both don't try to manage the same `DCS_server.exe` process.
* **Port 8080 already in use?** Change `PORT=8484` in `.env` (or pass `-Port 8484` to `start-guided-setup.ps1`).

---

## License

[MIT](LICENSE)
