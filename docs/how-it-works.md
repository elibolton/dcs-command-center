# How it works

The DCS Command Center has four parts:

1. **The map hook**: a Lua file in each DCS server's `Scripts\Hooks` folder. DCS loads it at startup.
2. **The collector**: Lua code the hook hands to each mission as it loads, to read the mission's units
   and Foothold data.
3. **The Command Center**: a Node.js program running on the same Windows machine. It receives the data,
   keeps the live picture, stores stats, serves the website, manages the DCS processes and runs the
   Discord bot.
4. **The web app**: the map, stats, admin console and setup pages, in your browser.

```mermaid
flowchart LR
    subgraph DCS["Each DCS server"]
        Mission["Mission scripting engine<br/>(collector runs here)"]
        Hook["Map hook<br/>Scripts\Hooks\dcs-moving-map-hook.lua"]
        Mission -- "units, events, Foothold" --> Hook
    end
    subgraph CC["DCS Command Center (Node.js)"]
        Ingest["UDP receiver :41234"]
        State["Live state + replay<br/>(memory)"]
        DB["SQLite<br/>stats, bans, chat"]
        Web["Web server + WebSocket :8080"]
        Proc["Process manager, scheduler,<br/>backups, Discord bot"]
    end
    Hook -- "telemetry (UDP, token)" --> Ingest
    Proc -- "commands (UDP, token)" --> Hook
    Ingest --> State --> Web
    State --> DB
    Web --> Browser["Browsers"]
    Proc --> Discord["Discord"]
```

## Upgrading to hook protocol 4

Version 4 adds optional event player flags, unit IDs and categories, landing place names and
hook timing diagnostics. A version 3 hook can still accept commands, but older event packets
may lack enough information to distinguish pilots with identical callsigns. The server skips
ambiguous attributions. Version 4 retains the version 3 command format.

Match `serverId` and `commandPort` between each profile's `Scripts\Hooks\dcs-moving-map-config.lua`
and `servers.json`. Give every local profile a unique ID and command port separate from the telemetry
port. Use Guided Setup to reconcile mismatches. Install the new `dcs-moving-map-hook.lua` with the
automatic updater or `deploy\update-hooks.ps1`, then restart each DCS process during maintenance.
A mission reload alone does not load a new hook.

Older hooks can still report telemetry. Until protocol 3 is active, commands including ban, slot rule
and chat filter synchronization are unavailable. Verify the warning clears on each server card and test
a chat announcement before opening the server to pilots.

## The map hook

DCS loads every `.lua` file in `Saved Games\<server>\Scripts\Hooks` when the server starts. These
"GameGUI hooks" are the supported way to extend a dedicated server. DCSServerBot and most server tools
use the same folder. The map hook:

- reads its settings from `dcs-moving-map-config.lua` next to it (server ID, name, ports, token),
- opens two UDP sockets through the LuaSocket library that ships with DCS: one to send telemetry to the
  Command Center, one to listen for commands from it,
- registers callbacks with DCS: one that runs every simulation frame, and others for players joining,
  finishing loading, picking a slot, chatting and leaving, and missions loading and ending.

The per-frame work is small and spread out. The hook keeps a clock for each kind of data and only does
the work that is due:

| Data | How often | What |
| :--- | :--- | :--- |
| Aircraft and helicopters | every 1 s | position, altitude, speed, heading, fuel, damage, radar on/off |
| Weapons in flight | every 0.5 s | missiles and bombs, their launcher and target |
| Ground units and ships | every 5 s | position and type |
| Mission info | every 2 s | mission name and clock, players and their slots, bullseye, weather |
| Airbases and F10 marks | every 10 s | who owns each airbase, marks players placed |
| Foothold | every 4 s | zones, credits, JTACs, CSAR, side missions, crates, support radios |
| Events | every 0.5 s | shots, hits, kills, takeoffs, landings, ejections, crashes |
| Detections | every 5 s | which units each side's radars, eyes and datalinks currently see |
| Drawings and wind | on the first available frame and every 60 s, including while paused | mission drawings, trigger zones, airfield reports and wind at four altitudes |

A relay restarted while DCS is paused can receive the basic mission weather before the airfield reports. Allow one full drawing interval for the map and `/atis` to repopulate. If they remain empty, verify that the updated hook is installed and that DCS has restarted since installation. Older protocol 4 builds skip these reports while paused.

All of these are set in the hook's config file. Units go out in batches of 20 per packet, so every UDP
packet stays small.

Sockets are non-blocking: if the Command Center isn't running, packets are simply dropped and DCS
carries on. Everything the hook does each frame runs inside `pcall`, Lua's error trap. If something
fails, the error is written to `dcs.log` (at most every 30 seconds) and the frame continues. A bug in the
hook can't stop the server.

## The collector

A GameGUI hook can see players and the server, but not units or mission scripts. Those live in the
mission's own scripting engine, a separate Lua environment. DCS gives hooks one way in:
`net.dostring_in("mission", code)`, which runs code in the mission's trigger environment. From there,
`a_do_script` runs code in the scripting engine. That's the same path a trigger's "DO SCRIPT" action
uses, and the same one DCSServerBot uses.

When a mission loads, the hook sends the collector along that path. The collector is plain Lua: it
doesn't use `io`, `os`, `lfs` or `require`, so it works with the stock, locked-down
`MissionScripting.lua`. It defines a few read functions (for example "list aircraft") and registers an
event listener, so shots, kills and landings are recorded as they happen. The hook then calls those
functions on its timers and reads back their text results.

The collector reads: `coalition`, `world`, `Unit`, `Group`, `Airbase`, `land`, `atmosphere`, `timer`,
`coord`, trigger zones, `env.mission`, and, when Foothold is running, Foothold's `bc` object. It only writes in one case: when an
admin sends a broadcast message, it shows it on screen with `trigger.action.outText`. It never changes
units, flags, Foothold's state or anything else in the mission.

If the collector can't be loaded (for example on an unusual DCS build), the hook says why in `dcs.log`
and still sends what it can see itself: the mission name, clock and player list.

## Telemetry from DCS to the Command Center

Each packet is a small JSON message sent over UDP to `127.0.0.1:41234` (port and address are settings).
It carries the server's ID, a sequence number and the shared token from `INGEST_TOKEN`.

The Command Center:

1. drops packets with the wrong token, or packets that don't parse, and counts both;
2. checks each field and keeps the latest picture of every server in memory;
3. adds trails, works out zone flips, Foothold alerts and "who can see what" for fog of war;
4. records each server's last hour in memory for replay;
5. writes career stats (cockpit, airborne and combat time, kills, deaths, landings), chat and combat log to SQLite.

The live ring disappears on restart. The private sortie log samples airborne routes for 30 days.
An optional [owner archive](using.md#replay-archive) records complete frames, including units
hidden on the public map. It is separate from the main SQLite database.

## From the Command Center to your browser

The website is served by the Command Center itself, on port 8080. When you open the map, the browser
opens a WebSocket connection, gets a full snapshot of the selected server, then receives only the changes
every half second. Between updates, the map moves aircraft smoothly along their heading and speed, so
they don't jump once a second.

Not everyone gets the same data:

- **Fog of war.** On Foothold servers the public map hides red units until blue detects them (by radar,
  sight, a JTAC, or because they fired), and shows their last known position afterwards. This is worked
  out on the server, for each connection, before anything is sent. The hidden units never reach the
  browser, so they can't be dug out of it. It can be set per server: off, hide red or hide blue.
- **Admins** (signed in) get the full picture, player IDs, moderation data and the admin console.
- **Public pages** never include player UCIDs or Discord IDs.

### Automatic fog during mission loading

Every mission load gets a new session ID, including a restart of the same file. The hook includes it
on telemetry batches so a missing reset packet does not carry the previous map into the new session.
A new session clears the replay and previous detections.

In `auto` mode the public map starts with red hidden. It can open after 30 seconds of **mission time**
only when the updated collector explicitly reports that Foothold’s `bc` object is absent. A positive
Foothold observation keeps fog on for the rest of the session. For missions that initialize their
campaign later, set `hide_red` explicitly. Older hooks do not confirm plain missions, so automatic
fog stays on until the updated hook loads at a DCS restart. Use `off` only for intentionally open maps.

Hidden ship and helipad airbase markers are omitted. Detected ships still appear as unit contacts.
Neutral zones show detected defender counts, while enemy garrisons are marked hidden.

## Commands from the Command Center to DCS

When an admin kicks a player, sends a chat message, loads a mission or syncs the ban list, the Command
Center sends a JSON command over UDP to that server's hook, on its own command port (41235, 41236, … one
per server). The hook only listens on `127.0.0.1`, and ignores any command without the right token.

The hook carries out commands with DCS's own server functions. These are the only things it will do:

| Command | DCS function |
| :--- | :--- |
| Chat to everyone or one player (also welcomes and announcements) | `net.send_chat`, `net.send_chat_to` |
| On-screen broadcast | `trigger.action.outText` (through the collector) |
| Kick, move to spectators | `net.kick`, `net.force_player_slot` |
| Ban list | stored in the hook, checked in `onPlayerTryConnect` |
| Reserved slots | stored in the hook, checked in `onPlayerTryChangeSlot` |
| Chat filter | stored in the hook, checked in `onPlayerTrySendChat` |
| Load or restart a mission | `net.load_mission` |
| Pause or unpause | `DCS.setPause` |
| Set the chat command prefix | stored in the hook |

For actions that request an acknowledgment, the hook answers with the command ID and the result.
**Sent** means the Command Center dispatched the command. **Accepted** means the hook accepted it.
A mission load is **verified** only when telemetry shows a newer session with the requested file.
A timeout without matching telemetry leaves the outcome **unconfirmed**. Check the live mission before
retrying. A refusal or dispatch error is a failure. Mission edits report the disk save separately,
so a failed reload can still leave a saved change for the next start.

Bans live in the Command Center's database and are sent to every server's hook. A banned player is
turned away when they try to connect, on every server.

### Chat filter

The filter's word list is sent to every hook, like the ban list. The hook checks each chat message as
the player sends it (`onPlayerTrySendChat`): it lowers the case, swaps common look-alikes (0 for o, @
for a, ...) and looks for each word as a whole word. A match is starred out, or the message is hidden,
before DCS shows it to anyone. The hook only ever sends the starred version on to the Command Center,
which counts it against the player and kicks or bans them if the admin set limits. If the check fails,
the message goes through as typed. Host echoes are recognized by the dedicated server's player ID.
Player messages beginning with `[Admin]`, `[Discord]`, `[Scheduler]` or `[TK]` still go through the filter.

### Reserved slots

A reserved-slot rule names some slots by text in their group name, unit name or aircraft type, and who
may fly them: Discord roles, UCIDs, or both. The Command Center works out who that is. Pilots listed by
UCID always count. Pilots who linked their DCS profile with `/linkme` count when they hold one of the
roles; their roles are read from Discord and kept for 10 minutes, and read again when they join a
server.

Each server's hook gets the rules that apply to it and the list of allowed UCIDs, once a minute and
right after any change. When a player picks a slot, the hook looks up the slot's group, unit and type
(`DCS.getUnitProperty`) and checks the rules. It never waits on the Command Center or Discord at that
moment, so picking a slot is never slow. A slot one rule lets the player into is allowed, even if
another rule also matches it. A refused player stays in the slot screen and gets the rule's message in
chat. If the check itself fails, the player is let in.

A join triggers a fresh lookup while retaining the last verified roles. If Discord cannot answer, the
Command Center retries after two minutes. Cached grants expire 30 minutes after the last successful
lookup. A confirmed role removal or departure from the guild takes effect on the next rule push.
Role checks resume after an outage. Explicit UCID grants remain independent of Discord.
A hook that has just started has no rules
until the Command Center sends them, which happens as soon as the server reports in.

## Managing the DCS processes

On Windows, the Command Center can run the servers for you. Each server is listed in `servers.json`
with the path to `DCS_server.exe` and its Saved Games folder name.

- **Starting** runs `DCS_server.exe --norender --server -w <folder>`, detached, so DCS keeps running if
  the Command Center stops or updates.
- **Servers already running** when the Command Center starts are recognised by their command line and
  adopted. The watchdog scans every 30 seconds. Before a launch, an inconclusive Windows process
  query gets one retry. If the result is still unknown, check the service account's access to Windows
  CIM and DCS process command lines before trying Start again.
- **Stopping** first asks DCS to close normally and waits up to 20 seconds, then ends the process if it
  hasn't. The console says which happened.
- **Crash and freeze recovery** (optional, per server). After a crash, the server is started again. It
  counts as frozen only when telemetry has stopped **and** DCS's CPU use has stayed flat for 60 seconds.
  Otherwise it just posts an alert. Crashes and confirmed freezes share the same retry counter. Each restart waits longer (5 seconds, then
  up to 10 minutes). After five in a row it stops trying and says so, until someone starts the server. Ten
  minutes of running clears the count.
- **Scheduled restarts** (optional) warn players in game 5 minutes and 1 minute ahead. They can wait
  until the server is empty, confirmed by live data. Servers an admin stopped on purpose are skipped.
  SQLite stores the next due time, warning progress, queue, retries and last result. An empty-server
  restart requires a fresh roster after reconnecting. A failed restart retries after one minute and
  then two minutes, with three attempts in total. Disabling the interval clears queued work. If the
  Command Center closes during a restart, check the server card before retrying manually.
- **DCS updates** check the configured updater files before stopping servers. The Command Center
  reserves the mod manager, stops running servers and removes install mods. If preparation succeeds,
  it runs `DCS_updater.exe --quiet update` for each distinct configured updater. It attempts mod
  restoration even after a failed preparation or updater exit. Only servers stopped by this operation
  are relaunched, 15 seconds apart. A failed second stop, for example, brings the first server back
  and leaves the rest alone. The console shows failures and scheduled failures trigger an alert.
  The daily update waits for confirmed empty rosters on running servers.

With `ALONGSIDE_DCSSERVERBOT=true`, none of this runs: see
[Running alongside DCSServerBot](dcsserverbot.md).

### CPU cores and priority

Each server can be kept to some of the machine's logical CPUs, and given a higher Windows priority.
With several servers on one machine, this stops one busy mission from slowing the others down. The
Command Center sets both on the running `DCS_server.exe` with PowerShell (`ProcessorAffinity` and
`PriorityClass`), reads them back to check, and shows the result on the server's card. It does this when
it starts or adopts a server, within 15 seconds of a server started some other way, and when you change
the setting. A server with nothing set is never touched; clearing the setting gives the process back all
cores and normal priority. If Windows refuses, the card says why and it tries again every 5 minutes.

This changes only the running process, not DCS's files. It also works with `ALONGSIDE_DCSSERVERBOT=true`,
because it doesn't start or stop anything.

## Mission weather and time

A `.miz` is a zip archive. Its `mission` file is one large Lua table, and two parts of it hold the
weather (`weather`) and the start time (`start_time`, seconds after midnight). The Command Center finds
those two values without running any Lua, replaces just them, and writes a new archive that copies every
other file across unchanged. It checks the new archive, then swaps it in.

Weather choices map to DCS's own cloud presets: few, scattered, broken and overcast, two rain presets,
and fog. Times of day follow the mission's date and map: dawn is just after sunrise there, dusk just
before sunset.

**Which file?** Live edits with a restart require the loaded path and session from the hook. The
startup mission from `serverSettings.lua` can still be used for changes before DCS starts.

### Votes

A player types `-vote weather rain` or `-vote time night`. The vote is open for 90 seconds (a setting)
and ends early once everyone on the server has voted. Only connected pilots count. The server
removes departed voters and recalculates the required votes from the current roster before deciding. It passes when enough of those who voted said yes
(60% by default) and there are at least 2 yes votes, or every player when fewer are on. The admin can cancel during voting or the
30-second countdown. The hook must confirm the original file and load session before the editor writes
the file. It checks both again before reloading. Votes wait 30 minutes between each other on a
server (a setting).

### Real-world weather

Give a server an airport code (ICAO, like `UGTB`). The Command Center asks aviationweather.gov for that
airport's latest report (METAR) and turns it into DCS weather:

- the worst cloud layer picks the cloud preset, and its height the cloud base;
- rain or thunderstorms pick a rain preset, and fog or mist turn on fog;
- visibility, temperature, pressure and surface wind come straight from the report;
- winds at 2,000 and 8,000 m are estimated from the surface wind, because METARs don't report them.

Reports are cached for 10 minutes, and one older than 6 hours isn't used. Apply it once with **Apply and
restart**, or tick **Refresh each time the Command Center starts this server** to have every start
(including scheduled restarts) use the latest weather.

## Mods

A mod is a folder of files to copy into either each server's Saved Games folder or the DCS install. You
add one from the mods folder (`data\mods` by default; a folder or a `.zip`) or from a GitHub repository's
latest release, then tick where it goes.

- **Into which folder**: a mod is copied into a folder you choose, such as `Mods\aircraft`. For a zip
  whose files sit inside one top folder, like `MyMod-1.2\Mods\...`, tick "use what's inside" to skip that
  folder.
- **When**: right away for stopped servers. For a running server, just before the Command Center next
  starts it, or as soon as it stops. A mod in the DCS install waits until every server using that install
  is stopped.
- **File protection** saves and verifies originals in a separate backup folder for each installation.
  The Command Center records the planned files and directories in `data\mods\.cc\installs.json` before
  changing a target. It stages replacements beside the destination and checks restored contents before
  retiring the record and deleting the backup.
- **Updates**: GitHub mods are checked for a newer release every 12 hours, and **Check for updates**
  checks now. **Update to …** downloads it; servers get it the same way as a new install. For a `.zip` or
  folder in the mods folder, **Reinstall** picks up a new copy.
- **DCS updates** reserve mod operations through server relaunch. Wait for the update to finish before
  changing mods. The reservation coordinates actions inside one Command Center process.

### Recovering a mod operation

After an interruption, the next reconciliation of a stopped target restores the original files first.
If the mod is still enabled, the manager then installs it again. A managed server start also checks
for pending recovery. Shared install files wait until all servers using them are stopped.

If recovery stays pending, keep the journal and the entire `.cc\backups` folder together. Free disk
space or release the file lock, then retry the operation from Mods. For a missing or corrupt original,
restore the matching backup from a known good copy. A pending restore blocks managed startup for that
target. Older records lack stored hashes, so verification can only compare the restored file with the
surviving backup. An untracked legacy backup needs manual review before installing the same mod again.

## Storage

Everything the Command Center keeps is in its own folder:

| Where | What |
| :--- | :--- |
| `.env` | settings and secrets |
| `servers.json` | your DCS servers |
| `data\dcs-command.db` | SQLite: pilot stats, combat log, chat, bans, watchlist, Discord links, admin sessions |
| `data\backups\` | backup archives |
| `data\logs\` | self-update log |
| `data\mission-backups\` | the original of each mission whose weather or time was changed, plus its last 5 versions |
| `data\mods\` | mods you've added; `.cc` inside it holds unpacked versions, backups of files mods replaced, and the install records |

Chat and combat log entries older than 90 days are removed (both are settings). Career stats are kept.

## Backups

By default the Command Center backs up SQLite and the Lua and JSON files under each profile's
`Missions\Saves` directory every six hours. It includes subfolders. The archive manifest records
the files, their SHA-256 hashes and any omissions. The manager extracts the archive into a temporary
directory, compares the file hashes and runs SQLite's `quick_check` on the restored database.

The console marks incomplete archives **Partial**. Missing saves are detected by comparison with the
last verified inventory for profiles still configured. A missing or empty save folder also appears as
an omission. Unreadable files are skipped individually. If nothing can be copied, the backup fails.
Partial or failed runs log a warning and notify the configured Discord alerts channel.

The manager keeps 14 archives by default and preserves the last verified archive even if it falls
outside that limit. Keep the adjacent `.tar.gz.json` file for the console's coverage display. The
archive itself contains the manifest needed for [manual restoration](operations.md#restoring-a-backup).
Allow temporary disk space for staging and the verification copy.

## Updates

Two things update automatically, both optional:

- **The Command Center** (`deploy\self-update.ps1`, run daily by a scheduled task, or from the console's
  **Update now** button):
  1. fetches the latest version from GitHub and checks that it passed its tests there;
  2. builds it and restarts;
  3. waits up to two minutes for the new version to answer;
  4. if the build fails or the new version doesn't answer, puts the previous version back.

  A version whose tests failed, or whose result GitHub can't give, isn't installed. If the tests are still
  running, it waits up to five minutes. It also refuses to run if files in the folder were edited by hand. DCS servers keep running throughout.
- **The map hook**: every 10 minutes, the Command Center compares each server's
  `dcs-moving-map-hook.lua` with its own copy, and replaces it if they differ. That's one file, written
  safely (a temporary copy, then a rename), and only in servers that already have the hook's config file.
  DCS loads the new hook at the server's next restart. Until then, the console shows that a restart is
  waiting.

## Discord

The bot is part of the Command Center and only runs if you give it a bot token. It posts a status
message per server and keeps it up to date, posts alerts (crashes, zone captures, CSAR, `-911` calls,
watchlist joins), bridges a channel with in-game chat, and answers slash commands. Admin commands
work only in the configured Discord server and require the chosen role. Without a configured
role, Discord Administrator permission is required.

Cards use the last DCS heartbeat for freshness. On graceful shutdown the bot waits for pending
edits and attempts to mark existing cards offline before disconnecting. CSAR announcements
use the public map snapshot and track active incident IDs and pilot names in memory per server.
Mission changes clear that state. See the [Discord guide](using.md#discord) for visibility rules.

Temporary bans carry an absolute expiry in Unix milliseconds in immediate commands and in
the expiry map accompanying ban sync. The hook checks that time locally on connection.
