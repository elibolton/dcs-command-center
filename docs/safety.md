# Why it's safe on live servers

This page is for server owners who need to know exactly what the Command Center will and won't do to a
running DCS server and its campaign before they install it. Every statement here matches the code. Where
something carries a real risk, it says so.

## The short version

- **It adds two files per DCS server**, both in that server's `Scripts\Hooks` folder. It never edits
  campaign saves, DCS's server settings or anyone else's hooks.
- **Missions and mods change only when you ask.** It changes a mission's weather or time of day when an
  admin does it, when a player vote you switched on passes, or when you set up real-world weather. It
  keeps a copy of the original first. Mods are copied only to the servers you tick, and every file a mod
  replaces is backed up.
- **Installing the hook does not restart DCS.** The next DCS process start loads it. Authorized
  commands can change or restart missions, pause simulation, broadcast messages and moderate players.
  Process controls and schedules can also stop or restart managed servers.
- **The hook runs inside DCS.** Error handling and non-blocking sockets limit disruption. Collection
  still takes frame time. Test busy missions on a staging server before deploying to a fleet.
- **`MissionScripting.lua` stays stock** unless you choose to turn on Foothold saving, which is a
  separate, reversible step.
- **Nothing runs open.** The admin console needs a password (or a one-time code on first run). Telemetry
  and commands need a shared token. The public map omits UCIDs and Discord IDs. Server connection numbers and public profile IDs can still appear.

## What it writes, and where

| Location | What the Command Center does there |
| :--- | :--- |
| `Saved Games\<server>\Scripts\Hooks\dcs-moving-map-hook.lua` | Creates it during setup. Afterwards, replaces it with a newer version when it changes (optional, see below). |
| `Saved Games\<server>\Scripts\Hooks\dcs-moving-map-config.lua` | Creates it during setup, and writes it again each time you apply Setup with that server included. The hook updater never touches it. |
| `Saved Games\<server>\Missions\` | When an admin uploads a `.miz` file in the console (uploads never overwrite an existing file). And when you change a mission's weather or time of day: see [Mission weather and time](#mission-weather-and-time). |
| `Saved Games\<server>\` (other folders) | Only the files of mods you tick for that server: see [Mods](#mods). |
| `<DCS install>\` | Only the files of mods you install there: see [Mods](#mods). |
| Its own folder (`.env`, `servers.json`, `data\`) | Settings, database, backups, logs. Setup keeps a `.bak` of the previous `.env` and `servers.json`. |
| `<DCS install>\Scripts\MissionScripting.lua` | **Nothing**, unless you turn on Foothold saving (see below). |

## What it never writes

- **Campaign saves** (`Missions\Saves\`, including Foothold's campaign and rank files). Backups copy
  them; nothing writes back. Restoring a backup is a manual step you do yourself.
- **`.miz` mission files**, apart from the weather and time changes described below. Nothing else in a
  mission is changed, and the original is kept.
- **`Config\serverSettings.lua`**: read only, to show the mission list and port in the console.
- **Other hooks**, including DCSServerBot's. Setup and the hook updater write only the two file names
  above.
- **DCS itself**, except through DCS's own updater, and only if you turn on scheduled DCS updates.

## Setup is read first, write last

Guided Setup looks before it changes anything:

1. **Find servers** lists the `Saved Games\DCS*` folders. It only reads them, and shows what's in each
   (campaign saves, existing hooks, whether DCSServerBot is there).
2. It offers a one-click backup of every campaign save before you go further.
3. **Review & apply** lists every file it will create or change, and won't apply until all the answers
   are valid.
4. Applying writes `.env`, `servers.json` and the two hook files, and nothing else. It doesn't stop or
   restart anything.

Running Setup again starts from your current settings and keeps everything it doesn't ask about.
Blank password and Discord token boxes keep the existing values, and the telemetry token stays the same,
so running servers stay connected.

> **Note:** the command-line installer `deploy\install-windows.ps1` also copies the hook into every
> `Saved Games\DCS*` folder it finds, unless you pass `-SkipHooks`. If you used Guided Setup, pass
> `-SkipHooks`, as the install guide says.

## The hook can't take DCS down

The hook runs inside `DCS_server.exe`, so it was written with that in mind:

- **No blocking calls.** Sockets are set to non-blocking. If the Command Center is stopped, slow or
  gone, packets are dropped and DCS doesn't wait.
- **Every frame is guarded.** The per-frame work, and separately the command handling, run inside
  `pcall`. An error is logged to `dcs.log` at most every 30 seconds, and the frame carries on.
  The reserved-slot check and the chat filter are guarded the same way: if one fails, the player is
  let in, or their message goes through as typed.
- **Small, spread-out work.** Each kind of data has its own timer (from every half second for missiles
  to every 60 seconds for drawings). Units go out 20 per packet, so no single frame does much.
- **A call known to crash DCS is never made.** In DCS 2.9, calling `net.dostring_in("server", ...)` from
  a hook crashes the server. The hook only uses the `"mission"` route, the same one triggers use.
- **Missing pieces are handled.** If the collector can't load, the hook logs why and still sends the
  mission name, clock and player list.

The hook's behaviour is covered by automated tests that run it in real Lua 5.1, the version DCS uses,
with DCS's functions stubbed.

## Inside the mission: read only

The collector, the part that runs in the mission, reads units, airbases, weather, drawings and
Foothold's state. It doesn't change units, flags, triggers or Foothold's data. It doesn't use `io`,
`os`, `lfs` or `require`, so it needs no special permissions.

It writes to the mission in only one case: an admin broadcast is shown on screen with
`trigger.action.outText`.

The commands the hook accepts from the Command Center are a fixed list: chat, broadcast, kick, move to
spectators, ban list, reserved slots, chat filter, load or restart a mission, pause, and the chat command prefix. There's no "run
this code" command. See [How it works](how-it-works.md#commands-from-the-command-center-to-dcs).

## `MissionScripting.lua` and Foothold saving

The map doesn't need `MissionScripting.lua` changed. Foothold does, to save its campaign.

Foothold writes its campaign files with Lua's `io` library and finds the Saved Games folder with
`lfs`. DCS's stock `MissionScripting.lua` removes both from missions, for safety. On a stock install,
every Foothold save fails (`[Persistence] Campaign write failed` in `dcs.log`), and the campaign starts
over at each restart. Many servers have already changed this file by hand, or through another tool.

If yours hasn't, the Command Center includes an optional fix:

- `deploy\enable-foothold-persistence.ps1` comments out exactly two lines,
  `sanitizeModule('io')` and `sanitizeModule('lfs')`. `os`, `require` and `package` stay removed.
- The original is kept as `MissionScripting.lua.dcscc-original`.
- `-Status` shows the current state. `-Revert` undoes the change.
- DCS updates put the stock file back. With `FOOTHOLD_PERSISTENCE=true`, the Command Center applies the
  change again at startup and after each DCS update it runs.

**The risk:** with `io` and `lfs` available, any mission this server loads can read and write files on
the machine. That's true however the file gets changed, by this script, by hand or by another tool.
Only load missions you trust. That includes `.miz` files uploaded through the admin console.

If `MissionScripting.lua` was already changed some other way, leave this off.

## Mission weather and time

These change the `.miz` file itself, in place, so they're off until you use them: an admin changes a
mission in the **Weather & Votes** tab, you switch on player votes, or you give a server an airport for
real-world weather.

- **Only two things change**: the mission's weather section and its start time. Everything else in the
  file (triggers, units, scripts, sounds) is copied across byte for byte.
- **The original is kept.** Before the first change to a mission, it's copied to
  `data\mission-backups`, and each change also keeps the version before it (the last 5). **Restore
  original** puts the first copy back. If the mission was replaced or re-saved since, it says so and
  leaves your newer file alone.
- **The new file is written next to the old one and checked** before it replaces it.
- **Foothold saves are never touched**: files in `Missions\Saves` are refused. Foothold reads its own
  save when the mission restarts, so the campaign carries on with the new weather.
- **A vote that passes restarts the mission** 30 seconds later, with a warning on screen. Players go back
  to slot selection.

## Mods

The mod manager copies files only where you tick it, and only while DCS isn't using them:

- **Files are copied only while the server is stopped.** For a running server, the change waits until
  the Command Center next starts it (or until it stops). A mod in the DCS install waits until every server
  using that install is stopped.
- **Nothing is lost.** A file a mod would replace is backed up first, and put back when you remove the
  mod. Folders the mod created are removed if they're empty.
- **Some places are refused outright**: `Missions\Saves`, `Config` (which holds `serverSettings.lua`),
  `Logs`, the Command Center's own hook, `Scripts\MissionScripting.lua` and DCS's `bin` folders. A mod
  with any file there isn't installed at all.
- **Archives are checked** before anything is unpacked: a path that would land outside the mod's folder
  stops the whole mod.
- **Mods in the DCS install are taken out before a DCS update** and put back after, so the updater
  doesn't see changed files.
- **GitHub mods are downloaded only when you add or update one** (a check every 12 hours only looks
  for new versions). They're code from someone else: add only mods you'd install by hand.

## Network and access

| Port | Who listens | Who can reach it |
| :--- | :--- | :--- |
| TCP 8080 | The web app and API | The Windows installer opens it in Windows Firewall, so devices on your network can use the map. Whether the internet can reach it depends on your router. For outside access, put it behind HTTPS (see [Install](install.md#reaching-it-from-outside-your-network)). |
| UDP 41234 | Telemetry from the hooks | Only `127.0.0.1` unless a real `INGEST_TOKEN` is set. The Windows installer limits it to the local subnet. |
| UDP 41235+ | Each hook's command port | Only `127.0.0.1` (the hook config's `commandHost`). |

### The admin console

- **A password is required.** With no password set, the console and Setup are locked behind a one-time
  code. The code is printed in the console window and saved in `data\setup-code.txt`, and stops working
  once a password is saved. The example values in `.env.example` (`change-me…`) are refused.
- **Sign-in attempts are limited**: after 10 failed attempts from one address in 15 minutes, that
  address has to wait.
- **The password is checked in constant time and only used to sign in.** Each sign-in gets a random
  session token. The database stores only a hash of it, and the session expires after 7 days (a
  setting).
- **HTTPS matters.** Over plain HTTP from another machine, the console shows a warning, because the
  password would cross the network unencrypted.

### Telemetry and commands

- Both directions carry the shared `INGEST_TOKEN`. The Command Center drops telemetry with the wrong
  token, and the hook ignores commands with the wrong token. Blank values and values beginning with `change-me` or `changeme` count as unset.
  In that mode, both telemetry and commands are restricted to loopback even if `UDP_BIND` is set.
- Packets are checked field by field before use. Malformed ones are dropped and counted.

### The public map

- **Fog of war** is applied on the server to public feeds. Check each server's policy before
  sharing a link. Signed-in administrators can receive the full picture. Test the public map
  and replay in a separate signed-out browser.
- **Public pages never include player UCIDs or Discord IDs.** Admins see them in the console.
- The web server sends standard security headers and compresses responses. Its file serving is
  restricted to the built web app folder.

## Running the DCS processes

If you let the Command Center manage your servers:

- It adopts servers that are already running instead of starting a second copy.
- Stopping asks DCS to close normally and waits 20 seconds before ending it.
- Crash recovery restarts a server only after `DCS_server.exe` has exited. Freeze recovery acts only
  when telemetry has stopped **and** CPU use has stayed flat for 60 seconds. Anything else just raises
  an alert.
- Scheduled restarts warn players 5 minutes and 1 minute ahead, and can wait until the server is empty.
- CPU cores and priority, if you set them, are applied to the running process only. A server with
  nothing set is never touched.
- Just before it starts a server, it installs mods waiting for it and, if you asked for it, refreshes
  the mission's real-world weather. If either fails, the server starts anyway.

All of it is off by default. With DCSServerBot managing the servers, it's switched off entirely: see
[Running alongside DCSServerBot](dcsserverbot.md).

## Updates you can trust

- **Self-update** installs a version only after its tests passed on GitHub. It builds the new version before switching to it, checks it answers, and goes back to
  the previous version if not. It never touches `.env`, `servers.json`, `data\` or Saved Games, and DCS
  keeps running.
- **The hook updater** replaces one file, only in servers already set up, and DCS loads it at the next
  restart. Turn it off with `HOOK_AUTO_UPDATE=false`.
- Every change to `main` is tested on Linux and Windows before it ships: server, web app and hook
  tests, plus a Lua 5.1 syntax check.

## Your data

- Stats, chat, bans and sessions stay in one SQLite file on your machine. Nothing is sent anywhere
  except to your own Discord server, if you set up the bot.
- Updates ask GitHub for the newest version and its test results. Two more features fetch from the
  internet, only when you use them: real-world weather asks
  aviationweather.gov for an airport code's report (nothing else is sent), and the mod manager asks
  GitHub for the releases of repositories you add.
- Owner logbooks retain route samples for 30 days. Enabling `REPLAY_ARCHIVE_MB` also
  persists full tactical frames outside the regular backup set. Protect both databases.
  [Staff sign-in](using.md#staff-access) uses Discord OAuth if enabled.
- Chat and combat logs are trimmed after 90 days by default.

## What's still up to you

- Use a real admin password and token, and HTTPS for access from outside.
- Only open TCP 8080 as far as you need. Keep UDP 41234 closed to the internet.
- If you turn on Foothold saving, only run missions you trust.
- Updates come from GitHub, so whoever can push to the repository can change what runs on your server. If
  you run your own copy of the project, turn on two-factor sign-in for every GitHub account that can push.
- Only add mods you trust, and keep your own copy of important missions too.
- Keep backups somewhere other than the server too. Backups made on the same disk won't survive that
  disk failing.
