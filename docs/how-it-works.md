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
| Drawings and wind | every 60 s | the mission editor's drawings, trigger zones, wind at four altitudes |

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
5. writes career stats (flight time, kills, deaths, landings), chat and combat log to SQLite.

Positions are never written to disk: the live picture and the replay live in memory only, and
disappear when the Command Center restarts.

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

Each command carries an ID. The hook answers with the result, so the console can say "kick confirmed"
rather than guessing.

Bans live in the Command Center's database and are sent to every server's hook. A banned player is
turned away when they try to connect, on every server.

### Chat filter

The filter's word list is sent to every hook, like the ban list. The hook checks each chat message as
the player sends it (`onPlayerTrySendChat`): it lowers the case, swaps common look-alikes (0 for o, @
for a, ...) and looks for each word as a whole word. A match is starred out, or the message is hidden,
before DCS shows it to anyone. The hook only ever sends the starred version on to the Command Center,
which counts it against the player and kicks or bans them if the admin set limits. If the check fails,
the message goes through as typed.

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

If Discord can't be reached, pilots keep the roles last read. A hook that has just started has no rules
until the Command Center sends them, which happens as soon as the server reports in.

## Managing the DCS processes

On Windows, the Command Center can run the servers for you. Each server is listed in `servers.json`
with the path to `DCS_server.exe` and its Saved Games folder name.

- **Starting** runs `DCS_server.exe --norender --server -w <folder>`, detached, so DCS keeps running if
  the Command Center stops or updates.
- **Servers already running** when the Command Center starts are recognised by their command line and
  adopted, never started twice. The scan repeats every 30 seconds.
- **Stopping** first asks DCS to close normally and waits up to 20 seconds, then ends the process if it
  hasn't. The console says which happened.
- **Crash and freeze recovery** (optional, per server). After a crash, the server is started again. It
  counts as frozen only when telemetry has stopped **and** DCS's CPU use has stayed flat for 60 seconds.
  Otherwise it just posts an alert. If a server keeps crashing, each restart waits longer (5 seconds, then
  up to 10 minutes). After five in a row it stops trying and says so, until someone starts the server. Ten
  minutes of running clears the count.
- **Scheduled restarts** (optional) warn players in game 5 minutes and 1 minute ahead. They can wait
  until the server is empty, confirmed by live data. Servers an admin stopped on purpose are skipped.
- **DCS updates** run `DCS_updater.exe --quiet update`, then start the servers again one at a time,
  15 seconds apart. No server can be started while the update runs. The daily one runs only when every
  server is empty. If a running server sends no live data, players can't be ruled out, so it's skipped with
  an alert.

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

**Which file?** The hook reports the full path of the loaded mission. If it can't (an older hook), the
Command Center uses the current entry of the server's mission list in `serverSettings.lua`. After a
change it reloads the mission, the same as **Restart mission**.

### Votes

A player types `-vote weather rain` or `-vote time night`. The vote is open for 90 seconds (a setting)
and ends early once everyone on the server has voted. It passes when enough of those who voted said yes
(60% by default) and there are at least 2 yes votes, or every player when fewer are on. Then the mission
file is changed and the mission restarts 30 seconds later. Votes wait 30 minutes between each other on a
server (a setting), and an admin can cancel one.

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
- **How**: each file is copied after backing up whatever was there. The Command Center records every
  file and folder it wrote (`data\mods\.cc\installs.json`), so removing a mod deletes exactly those
  files and puts the backups back.
- **Updates**: GitHub mods are checked for a newer release every 12 hours, and **Check for updates**
  checks now. **Update to …** downloads it; servers get it the same way as a new install. For a `.zip` or
  folder in the mods folder, **Reinstall** picks up a new copy.
- **DCS updates**: mods in the DCS install are removed before the updater runs, and put back after.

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

Every 6 hours (a setting), and whenever an admin asks, the Command Center makes a `.tar.gz` archive
containing:

- a consistent copy of the database,
- a copy of every server's `Missions\Saves` folder, where Foothold keeps its campaign files and ranks.

It keeps the newest 14. Making a backup only reads the save files. Restoring them is always done by hand,
on purpose: see [Running it day to day](operations.md#restoring-a-backup).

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
require the Discord role you choose.
