# Using it

## The map

Open the Command Center's address in any browser. The server list at the top switches between your DCS
servers. The search box finds a pilot, unit or Foothold zone. The header clock shows DCS
mission-local time (L). Select the freshness badge for the full server and mission names,
counts and sample age. The event feed uses mission time. Combat history uses browser-local
time. The daily DCS updater uses UTC.

- **Tap or click a unit** for its details: type, pilot, altitude, speed, heading, fuel, and what it's
  firing at. **Follow** keeps the map centred on it.
- **Tap a missile or bomb** to see its launcher and target.
- **Tap anywhere else on the map** for that point's coordinates (lat/long, MGRS, and bearing and range
  from bullseye).
- **Layers** (the stack button on the left or the phone toolbar) turn things on and off: aircraft, helicopters, ground,
  naval, missiles, airbases, bullseye, SAM rings, trails, labels, F10 marks, the mission's drawings and
  trigger zones, an MGRS grid, wind and weather, and the Foothold layers. You can also switch between
  the dark map, satellite imagery and topographic maps.
- **3D view** shows terrain, a tilted camera, aircraft at their real altitude and SAM coverage as domes.
  Two-finger drag tilts it on a touch screen. It's slow on computers without a graphics card, and the
  map says so.
- **Battery saver** (on by default) moves units twice a second, as new positions arrive, so aircraft
  hop rather than glide. It keeps iPads and laptops cool and their batteries lasting. Turn it off in
  Layers for smooth motion; each device remembers its choice.
- Open **Layers** for Pilot, GCI, Commander, Spectator or Cinematic presets. **Save custom**
  stores the current toggles in this browser. **Display and instruments** controls flight
  units, label density, ground group labels, icon size and the ownship instrument strip. Presets respect the server's visibility rules.
  Press **F** for focus mode. Use **Restore controls**, **F** or **Esc** to return.
- Press **R** for the ruler. Select two points for bearing and range. Ending on a rendered
  unit symbol also shows its reported altitude above sea level.
- Open **Replays** to scrub up to an hour of the current mission. Air and weapon tracks
  interpolate on the playback clock. Live campaign ownership, airbases, marks, drawings,
  sensors and weather are hidden. Select an event to seek there, or copy **Time link** to
  share the playhead. The recipient gets their own visibility permissions. The in-memory
  recording clears on mission reload or relay restart. **Live** returns to current telemetry.
- **High contrast** in Layers dims background imagery and removes its reference labels.
  If tiles fail, switch basemaps. The feed badge tracks DCS telemetry separately.
- **Esc** closes panels and the ruler.

With automatic visibility on Foothold servers, the public map hides red units until blue detects them. Administrators can change the visibility policy.
[How it works](how-it-works.md#from-the-command-center-to-your-browser) explains what that means.

### Foothold

When a server runs Leka's Foothold, the map adds zones (coloured by owner, with their upgrade level),
supply lines and front lines. The Foothold button opens the campaign panel: credits for each side,
players online with their rank and unbanked credits, active JTACs and their laser codes, downed pilots
waiting for rescue, side missions, and CTLD crates. Tap a zone for its strike brief: coordinates in the
formats cockpit systems take, and what's defending it.

### On an iPad or phone

Everything works by touch. To install it as an app on an iPad or iPhone, open the map in Safari and tap
**Share → Add to Home Screen**. It then opens full screen under its own icon.

Use the HTTPS address if you have one: over plain HTTP it still works, but iPadOS won't keep the app's
files for quick launch. The app only caches its own files, never positions, stats or admin data. After
an update, close and reopen it once.

## Pilots

The **Pilots** page has a leaderboard (kills, cockpit hours, air, SAM and ground kills, landings), a
profile for each pilot, and the recent combat log. Stats count across every server, from the first day
the Command Center sees each pilot. The public pages don't show UCIDs or Discord IDs.

Cockpit hours retain the original in-slot counter. They include ramp time. New sessions also
record connected time including spectators, airborne time from observed takeoff until landing
or loss, and combat time while airborne within 60 seconds of a shot, hit or kill involving the
pilot. The combat window uses wall time. Paused intervals earn no observed time. A disconnect,
slot change, missing landing at mission end or relay restart ends the observation without
inventing a landing. A midair reconnect needs a new takeoff to resume airborne time.
Telemetry gaps contribute at most ten seconds per sample.

Kill categories now use object metadata and type. Earlier totals stay unchanged because
older events lack reliable category and player identity. Choose a leaderboard row to open
that specific profile when callsigns are duplicated. **Campaign** shows Foothold save data.

### Replay archive

Set `REPLAY_ARCHIVE_MB` to enable full recordings in `replay-archive.db` beside the main
database. In **Admin → Sortie logbook → Mission replay archive**, open a recording, jump
to a recent event or delete it. Opening a recording requires a server still listed in the
map. The viewpoint may start over the current theater. Pan to the recorded area if needed.
Each **Owner link** requires a valid owner session on the recipient's device. Links never
include a credential. Disk history is unavailable to guests and scoped staff.

Oldest samples expire first. The first minutes may be missing. The list shows the newest
200 recordings per server and up to 5,000 recent events from 2,000 event-bearing samples.
Deletion removes the recording from the archive and stops capture for its current run.
It cannot recall downloaded data or clear the independent one-hour buffer. Disabling
recording leaves existing files on disk. Protect them separately from routine backups.

### Imported campaign results

In Timeline, owners can track Liberation or Retribution and import a debrief JSON file for the selected live mission. Confirm the mission, then import results in flight order. The browser sends only `base_capture_events`. Files must be under 20 MB with 1–5,000 records and up to 1,000 distinct control points. Later observations replace the last reported owner for each ID. An import cannot establish full territory ownership or prove that a file came from the selected mission.

See the [Liberation parser](https://github.com/dcs-liberation/dcs_liberation/blob/develop/game/debriefing.py) and [Retribution parser](https://github.com/dcs-retribution/dcs-retribution/blob/dev/game/debriefing.py#L425-L450).

## Mission debriefs and campaign history

Under **Admin → Sortie logbook → Mission debriefs**, select a session to see connected
participants, sorties, losses, weapons, friendly fire, captures and flight paths. A path uses
sampled positions, north up, with breaks for gaps over 90 seconds. Combat observations
use `COMBAT_RETENTION_DAYS`. Multiple damage events can refer to the same attack.

In **Admin → Discord**, turn on flight or mission summaries and optionally turn off
individual events. Summaries go to the assigned mission log channel. Treat it as private.
Flight posts include aircraft type and outcome. Mission posts provide totals on mission
change. Neither includes pilot identity or routes. Flight delivery waits at least 35 seconds
for reconnects. Each post gets one attempt. Downtime and delivery failures can leave gaps.

In **Admin → Campaign timeline**, choose a detected source and give this campaign a name.
Foothold includes credits, crates, links, facility counts and fronts. Contested means both
coalitions have living ground units within the zone radius. **DCS airbases** follows native
airfield ownership in non-Foothold campaigns, including missions using the simulator's
built-in capture system. Other missions need no setup. Campaigns are private by default.

The server, mission name and theater must match. A new mission session continues the same
campaign across restarts. Archive it before reusing the mission name for a fresh campaign.
Each server tracks one active campaign. The timeline retains up to 2,016 distinct snapshots,
sampled once per minute. Short ownership changes between samples can be missed.
Play changes, add a milestone, inspect standings or select a past campaign. **Weekly campaigns**
opts into one Discord aggregate per seven days for active campaigns, using the campaign
channel or the staff alerts fallback.

### Sortie logbook

Each observed takeoff starts a flight. Touch-and-go landings split flights even between roster
updates. **Admin → Sortie logbook** lists 25 observations at a time with airfields, local times,
losses, disconnects and weapon counts. A hit event is not a unique successful shot.
The app samples airborne positions about once a minute when a fresh unit matches the slot.
It keeps these staff-only route samples for 30 days. Backups may retain older copies.
A matching UCID, seat, callsign, aircraft and mission can resume a disconnected flight within
30 seconds if the updated hook observes the aircraft airborne again. Gaps remain marked
incomplete and contribute no airborne time. A new takeoff starts a separate observation.
After a flight closes, an owner can enter or correct a verified rescue count. Unknown and
zero are distinct. No rescue credit is inferred when a CSAR beacon disappears.

Public profiles show the latest 100 closed flights after a 24-hour delay. Filter by server,
aircraft or local date. These filters apply only to the recent flights. Profiles omit flight
routes, airfields and weapon breakdowns. Lifetime rankings still cover every server.

## Private cases and shared bans

In the configured Discord guild, use `/case` with **report**, **support** or **appeal**.
Include server, callsign and time. Never include credentials. The bot responds privately
with a case number. Use **status** and that number from the same account. Reports are
unverified claims. The service accepts five per account each hour. The bot must refresh
its slash commands before this becomes available.

Under **Admin → Moderation → Reports, appeals and shared bans**, investigate and decide.
Accepting an appeal records the decision. Verify the affected identity and separately
clear points or remove the ban. Review threshold settings in [configuration](configuration.md).

For optional community sharing, paste a JSON array of up to 100 recommendations with
`ucid` (32 hexadecimal characters), `reason` and `expiresAt` (Unix milliseconds within
the next 90 days). Staging has no enforcement effect. Check evidence independently.
Approval applies one time-limited fleet ban and syncs the ban list. Existing bans are
never overwritten by this workflow. Closed cases and ban history use `ACTION_RETENTION_DAYS`.
Open cases stay until decided.

## Staff access

The owner can keep using the local admin password with Discord offline. To enable separate
staff sign-ins, configure HTTPS, register `https://map.example.org/api/staff/callback` in the
Discord application's [OAuth2 settings](https://docs.discord.com/developers/topics/oauth2)
using your actual hostname, and set `STAFF_ORIGIN`, `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`
in the host environment. Restart the service. Exclude callback query strings from proxy logs.

1. Under **Admin → Activity → Staff access**, assign a Discord **user** ID to one role per
   server. Check the numeric ID before confirming. Each account has its own local ID.
2. Open `/?staff` on the configured origin. The authorization code flow requests `identify`
   and reads the [current user ID](https://docs.discord.com/developers/resources/user#get-current-user).
   The server discards provider tokens after identification. No DCS pilot link is required.
3. Confirm the server list from a separate browser. Moderators can kick and move connected
   pilots to spectators. Mission administrators can veto a playlist choice. Server administrators
   can do both. All three see simulation FPS. Remaining roles have read-only status unless assigned a [flight planning role](crew.md).
4. Use **Sign out** to terminate access or **Remove** to revoke a grant. Both end the current
   staff session across servers. Changing assignments also ends the session. If a Discord
   account is lost, remove all its grants, verify the replacement ID independently and
   grant access again. For [owner recovery](operations.md#troubleshooting) use the host.

One browser session per account lasts up to eight hours and ends on service restart.
Assignments live in the database. Review them after a restore and before reusing a server ID.
To disable web staff sign-in, remove `STAFF_ORIGIN` and restart. Staff cookies grant no owner,
Setup, unrestricted map or replay access. A flight code also grants private Discord briefing access.
A separate checkbox permits moderators and server administrators to kick in Discord on their assigned server.
These Discord grants persist if web sign-in is disabled. Removing a guild role leaves the assignment in place.
Revoke both when someone leaves.

## The admin console

Sign in under **Admin** with the admin password. Sessions last 7 days on that browser.
Use **Activity** to review authenticated web actions, process events and moderation references,
or revoke another browser session. Session labels identify logins, not individual people.
History also covers Discord operations and staff moderation. Search by server, mission number,
actor, action, reason category or result. Review requests, announcements, unconfirmed
dispatches and verified results are separate entries. Never retry an unconfirmed action
without checking the server. Only approved labels and result codes are saved. Free-text reasons stay in the
moderation records. **Accepted** describes an HTTP request. Check the process events for
the outcome of a background task. Set `ACTION_RETENTION_DAYS` to control retention
(default 90 days, zero disables pruning).

**Health** displays minute samples for the selected server and its host. History is retained
for seven days, with up to 1,440 readings per chart. Disk space is for the data volume.
Replay track memory estimates tuple storage only and excludes strings, events and engine overhead.
WebSocket output counts uncompressed payloads. SQLite changes count affected rows.
The hook reports its peak frame time between heartbeats when LuaSocket timing is available.
Three consecutive active readings below 20 FPS, high host utilization (95% CPU or RAM),
less than 5 GB free, or rapid DCS memory growth trigger warnings. The growth check compares
14–15 minutes of continuous online readings for the same process and mission. It warns when
memory increases by both over 1 GiB and over 30%. Host RAM warnings remain active during
mission loads and restarts. Use **Open DCS log**
to investigate. **Host maintenance** holds updates that can affect the whole fleet.

Under **Host maintenance → DCS updates**, choose **New stable release** to check [Eagle Dynamics](https://updates.digitalcombatsimulator.com/) when all running instances have fresh empty rosters. Spectators count as connected. The first check runs on the next eligible scheduler tick, then every 30 minutes while empty. A newer stable version triggers the configured DCS updater and relaunches previously running instances. Allow six hours between automatic update attempts. If a version cannot be verified, the servers stay up and the scheduler reports the problem. This mode supports the stable release and dedicated server release branches.

The new release mode also checks `Scripts/MissionScripting.lua` before stopping the fleet. If Foothold saving is enabled manually, the updater can erase it. Command Center pauses the update unless you opted into restoration with `FOOTHOLD_PERSISTENCE=true`. This gives mission scripts file access as the DCS user. Only opt in for trusted missions. A missing or unfamiliar script also pauses the update for review.

Choosing a UTC hour instead runs the updater once in that hour if the fleet is empty, even if DCS is current. **Off** disables automatic DCS updates. Command Center has a separate application updater.

| Tab | What's there |
| :--- | :--- |
| **Servers & Scheduler** | Compare live servers, warnings and recent actions. Choose a row to open its details, chat, settings and schedule. Start, stop, restart, restart mission, pause. Per-server settings: Auto-Start on Boot, crash and freeze recovery, scheduled restarts (and whether to wait until empty), fog of war, CPU cores and priority. A note when the server needs a restart to load a newer hook. The live chat bridge. |
| **Missions & Backups** | `.miz` files in each server's `Missions` folder: load one, or upload a new one. **Backup Now**, and the list of backups. |
| **Moderation & Watchlist** | Players online (kick, move to spectators, ban), the ban list, the watchlist, incident history and the chat filter. |
| **Reserved Slots** | Rules that keep some aircraft slots for Discord roles or named pilots. See below. |
| **Messages** | A welcome message for joining players, and announcements repeated on a timer. See below. |
| **Weather & Votes** | Each server's mission: change its weather or time of day, restore the original, player votes and real-world weather. See below. |
| **Mods** | Mods from the mods folder or GitHub, and which servers have them. See below. |
| **Live dcs.log** | Each server's `dcs.log`, live, with search and filters. |

### Daily restarts

Open a server's **Schedule** and set a daily time, IANA time zone such as `America/New_York`,
maintenance window (1–720 minutes) and up to six warning times. A daily schedule replaces interval
restarts. Disable it before choosing another interval. Setup preserves existing daily times when
you leave **Keep daily** selected. The next due time on the server card uses the browser time zone.

**Wait until empty** requires fresh telemetry confirming no pilots. If the window closes, the
scheduler skips that day and sends a notice. Without this setting, restarts can interrupt flights.
Warnings go out only for forced restarts. A missing local time during the spring clock change is
skipped. During the autumn clock change the first occurrence counts. Manual restart queues and the
fleet-wide UTC updater are independent of the daily restart window.

### Confirming a disruptive action

The web console and Discord show the target servers, current missions and connected pilot counts before
a stop, restart, mission load or update. DCS updates affect all managed servers. **Announce only** asks
pilots to land and disconnect. It leaves the action unscheduled. Run it again when ready, or use the
server card to queue a restart when empty. Confirmation expires after one minute. Review the action
again if the target or pilot count changes.

With `ALONGSIDE_DCSSERVERBOT=true`, the start, stop, restart, update and recovery controls are hidden.
See [Running alongside DCSServerBot](dcsserverbot.md).

To change settings that Setup covers (password, Discord, servers), open **Admin → Setup**, or run `Start-Guided-Setup.bat`.

### CPU cores

Running several DCS servers on one machine? Give each its own cores so they don't slow each other down.
On each server's card, type the cores it may use, such as `2-5`, and save. Windows numbers logical CPUs
from 0; hover the label to see this machine's range. Some tips:

- Leave cores 0 and 1 to Windows and the Command Center.
- DCS's work is mostly one busy main thread plus a few helpers, so a few cores each is usually
  enough. Watch the frame rate on the card after changing it.
- Keep servers apart. The card warns when two servers share cores.
- **Above normal** priority helps a busy server; **High** can make Windows itself slow to respond.

It takes effect on the running server straight away, and on every start after. Leave the box empty to use
all cores.

### Reserved slots

Use this to keep slots for a squadron, for VIPs, or for qualified pilots. Each rule has:

- **Which slots**: text that the group name, unit name or aircraft type contains, not case-sensitive.
  For example, group name `[VIP]`, or type `AH-64D`. Names are the ones set in the mission editor, so a
  naming convention like `[VIP] Hornet 1` makes this easy.
- **Servers**: all of them, or the ones you tick.
- **Who may fly them**: Discord roles, pilots by UCID, or both. A role only counts for pilots who linked
  their DCS profile with `/linkme`, so tell your members to link. Add a pilot by UCID if they don't use
  Discord. A rule with neither closes the slots to everyone.
- **Message**: what a refused player reads in chat. When the rule uses roles, how to link Discord is
  added to it.

Rules reach running servers within seconds; turn a rule off to open its slots without deleting it.
Players already sitting in a slot aren't moved out when a rule is added. To pick roles from a list, the
Discord bot must be connected and `DISCORD_GUILD_ID` set (or the bot be in only one Discord server);
otherwise paste role ids.

Servers check slots once they run the hook from this version. The admin console shows when a server
needs a restart to load it.

### Bans

Bans apply to all servers. The web form defaults to 24 hours. Choose **Permanent** explicitly
for an indefinite ban. In Discord, supply either a positive `duration_hours` (at least 0.001)
or `permanent:true`. Omitting both or combining them cancels the command. UCIDs are case-insensitive.

Install the updated hook and restart each DCS server. Once it receives a temporary ban, the hook
can enforce its expiry even if the Command Center disconnects. Keep the host clocks synchronized.

### Chat filter

At the bottom of **Moderation & Watchlist**. List the words and phrases to keep out of in-game chat,
one per line; **Add common swear words** gives you a starting list to edit. Add anything else your
community wants kept out. The filter:

- matches whole words, so `heck` doesn't catch `checkered`. End a word with `*` to also catch longer
  forms: `noob*` catches `noobs`.
- catches common look-alikes: `h3ck`, `@` for `a`, `$` for `s`, and so on. Words are English letters
  and digits only.
- either stars out the words and lets the rest through, or hides the whole message.
- can send the player a private warning each time.
- can kick a player after so many filtered messages in an hour, and ban them for a number of hours
  after so many in a day. Both are off (0) to start.

The DCS hook records filter incidents and applies warnings and penalties. Censored public chat
reaches the log and Discord with matches starred out. Hidden messages stay off the bridge.
The same rules filter messages sent from Discord chat and `/say` before they reach DCS.
Discord users do not accrue DCS player strikes. Mentions and custom emoji become readable
text in game. Bridged game messages cannot ping Discord users or roles.

### Welcome messages and announcements

The **welcome message** goes privately, in chat, to each player when they have finished loading and
are picking a slot. Use it for the rules, SRS frequencies or your Discord link. Optionally, write a
different message for **first visits**: pilots the Command Center has never seen before get that one
instead, once. A player who rejoins within 30 minutes isn't welcomed again.

**Announcements** go to everyone on a server, every 10 minutes to 3 hours. Tick **Also on screen** to
show one on screen for 15 seconds as well as in chat. They're only sent while someone is playing on that
server, and the first one goes out one full interval after players arrive. **Send now** sends one
straight away, without saving.

In both you can write `{name}` (the player, welcome only), `{server}`, `{mission}`, `{players}` and
`{prefix}` (the in-game command prefix). Each line becomes its own chat line; up to six are sent. Both
can be limited to some servers.

The welcome needs each server's hook from this version, like reserved slots. Announcements work on any
version.

### Mission weather and time

The **Weather & Votes** tab shows each server's mission file, map, start time and clouds. Pick a weather
or a time of day, then:

- **Save to mission** changes the file; it shows up at the next mission restart.
- **Save and restart mission** changes it and restarts the mission now. Players go back to slot
  selection.
- **Restore original** puts back the mission as it was before the Command Center first changed it.

These change the `.miz` file itself. The original is kept in `data\mission-backups`. Foothold missions
pick up their saved campaign as usual after the restart.

### Next mission

Under **Missions & Backups → Mission playlist**, add the current file and up to 19 others.
Use **Move up** to set the order. Ordered rotation wraps around. Random gives each eligible
file the same chance. Weighted uses relative weights from 1 to 100. Refreshing preserves the
draw while the session and files stay the same. Weekdays and weekends use UTC. Min and max
include both endpoints and count connected pilots excluding the host.

Mark persistent campaigns **Protect** to exclude them as both source and destination.
The playlist also waits for known non-Foothold status and a live roster. Only enable voting
if pilots may see the eligible filenames. Use `-next` for the list and `-next 2` to vote for
entry 2, substituting the configured command prefix. Leave two seconds between commands.
A unique connected pilot can change their vote. Disconnecting removes the vote.

Use **Refresh votes** for the latest recommendation. A strict majority overrides the draw.
Elapsed simulation time can flag a mission ready for review, with zero disabling the timer.
**Veto** removes the suggestion for this round. **Review load** starts the standard confirmation.
There is no unattended mission change. Votes and vetoes are temporary and reset when the
mission, playlist or files change, when telemetry goes offline or when the service restarts.

### Weather and time votes

**Player votes**: tick **On**, choose whether players may vote on weather, time of day or both, and how a
vote passes. Players then type `-vote weather rain` or `-vote time night`, and the others answer `-yes`
or `-no`. A passed vote restarts the mission 30 seconds later. A vote in progress shows on the server's
card, with **Cancel** available through the countdown. Stopping the server or loading a mission
cancels the vote, even when DCS reloads the same file.

For **Real-world weather**, choose a nearby reporting airport such as `UGTB` for Tbilisi.
**Check** previews the observation time, conditions and raw METAR from the
[Aviation Weather Center](https://aviationweather.gov/data/api/). Check the target filename.
**Apply on next load** writes the file now without interrupting pilots. **Apply and restart**
asks for confirmation before writing and requesting a reload. Both use the entered airport once.

Use **Save real weather** to remember airports and the refresh checkbox. Automatic refresh runs
when Command Center starts the server, including scheduled process restarts. It skips failed
lookups and logs why. A valid report may be cached for ten minutes. Reports older than six hours
are rejected. Cloud presets and winds aloft are estimates. The simulator updates its map weather
after a simulated reload. Verify actual DCS conditions from the hook after the mission loads.

The server needs this version's hook for the Command Center to know exactly which mission file is
loaded. Until then it uses the mission list in `serverSettings.lua`.

### Mods

Put a mod's folder or `.zip` in the mods folder (shown at the top of the **Mods** tab; `data\mods` by
default), or have its GitHub repository handy. Then **Add mod**:

1. **From the mods folder** (pick it) or **From GitHub releases** (`owner/name`; optionally which release
   file, such as `*.zip`).
2. **Install into** each server's Saved Games folder (most mods: aircraft, liveries, scripts) or the DCS
   install (a few mods need this).
3. **Folder inside it**: where the mod's files go, for example `Mods/aircraft` for an aircraft whose zip
   holds an `A-4E-C` folder.

Adding a mod copies nothing. Tick the servers that should have it (or **DCS install**). Stopped servers get
it straight away; a running one shows "Installs when stopped or next started". Untick to remove it; the
files it replaced come back. **Update to …** appears when a GitHub mod has a newer release.

The mod manager won't write into `Missions\Saves`, `Config`, `Logs`, `MissionScripting.lua` or DCS's
`bin` folders; a mod that tries isn't installed, and the card says why.

## Squadrons and careers

Under **Admin → Squadrons & careers**, search by callsign or pilot ID. Compare two records,
filter standings by UTC year, server and tracked campaign, and review weapon totals and
longest recorded flight per aircraft. Charts scale to each pilot’s most flown aircraft.
The return percentage excludes unknown outcomes. Data comes from observed sorties.
Missing combat history is never reconstructed from lifetime totals.

Create a manual roster or provide a Discord role ID at creation. **Sync Discord roster**
replaces local membership with linked pilots holding that role. It reads Discord on demand
and never assigns roles there. A failed role lookup leaves the roster untouched.
The owner marks instructors, records endorsements on their behalf, revokes entries and
tracks attendance after an event starts. An instructor cannot endorse themselves.
The event picker uses the browser’s local time. Roster totals include each member’s
observed history across all servers.

## Carrier passes and personal credits

In **Admin → Sortie logbook**, open a closed sortie to record an approach. Enter the carrier
and the landing signal officer’s grade. Traps use the observed landing timestamp and can include
a wire. Enter other passes as seconds from takeoff. The Greenie Board lists the last 100 passes
per server. Each entry opens its sortie and offers a replay when a recent recording covers the
pass. Grades are manual and persist as entered. Review the confirmation before saving.

In **Admin → Squadrons & careers**, select a pilot and open **Personal credits**. Owner entries
require a reason. Earn adds to balance and progression, spend deducts without changing progress,
and adjust applies a signed correction to the balance. A reset zeros balance and progression
while preserving the ledger. There is no automatic reset or connection to Foothold funds.
Level starts at one and increases every 100 earned credits. The account shows the latest 50
entries. Linked pilots can use `/credits` privately in the configured Discord guild.

On a reserved slot rule, a positive credit threshold grants an additional way to qualify across
the selected servers. Existing UCID and role grants still work. No credits are spent by
taking a slot. Zero disables the credit grant. The hook must receive the updated rules for
balance changes to affect access.

## Discord

Use `/fly` for a private comparison of online servers, connected pilots, campaign progress
and scheduled restarts. It includes map links and airfield reports where available for the
first five results. The status board keeps a place for configured servers awaiting telemetry.
Check **Admin → Discord** for process state, telemetry age, destination mappings and local
map address warnings. A mapping alone does not verify delivery.

**Admin → Discord** previews the public status card locally, even while the bot is offline.
Choose a server and press **Refresh preview**. Download the [matching avatar](../web/public/icons/discord-command.png)
for the bot profile if desired. The preview does not post to a channel or update Discord.

With Embed Links and Attach Files, the status board and `/status` include a flight panel.
It displays pilot count, temperature, wind and QNH from mission telemetry. The arrow points downwind and the number gives the bearing the wind comes from. Missing attachment permissions
leave the embed intact. Without Embed Links, status falls back to text. Use **Airfields**
for a private, paged list of current field reports or `/atis` for a detailed report.
An expired mission button asks you to open a new card.

When the bot is set up, it keeps a status message for each server in your status channel, posts alerts
in the alerts channel, and mirrors in-game chat both ways in the chat channel. The status messages are
edited in place and kept across restarts. Counts include connected spectators and exclude the DCS
host. The roster shows aircraft when identified and visible, or **In slot** when details are unavailable.
A clean shutdown updates cards to offline and removes force counts. A forced stop or power loss
can leave a green card behind. Check the last telemetry time before relying on it.

Only explicitly public game chat is mirrored. Team chat, in-game commands and messages without
an audience flag stay out of the chat log and bridge. Staff alerts use the separate alerts channel.

Give each server a chat channel of its own under **Discord chat** on
its card in Admin → Servers. A message typed there goes to that server only, and that server's in-game
chat is posted there. A server without one uses the shared chat channel from Setup, where messages go
to every such server that's up and game chat is tagged with the server's name.

Each server's mission log (kills, losses, takeoffs, landings, ejections, base captures, joins and leaves) can go
to a channel of its own: pick one under **Discord mission log** on the server's card in Admin →
Servers. It's posted every 10 seconds, with repeats folded into one line. Shots, hits and damage to buildings and other map objects are left out (the map's Mission Log still shows them).

Use a private staff channel for crashes, restarts, `-911` calls and watchlist alerts.
Set a separate campaign channel in Setup for zone captures and downed pilots. A blank campaign
channel sends those updates to staff. Keep public chat and mission logs separate from staff.
Restart the Command Center after changing Discord settings.

**Admin → Discord** lists destinations, current errors and the last successful delivery since startup.
**Send test** checks permissions and posts one visible message to that configured channel after
confirmation. It does not ping staff. Slash commands suggest servers, zones, online pilots and
mission files. Choose the server first for mission file suggestions.

For Foothold CSAR, the bot announces the pilot and beacon without coordinates. It uses public
map visibility. With fog of war enabled, only pilots with a known, visible coalition qualify.
Missions that omit coalition data may therefore show no rescue alerts. Each server gets one
announcement per active pilot and incident ID. Removal and return, a mission reload or a
Command Center restart can trigger another announcement.

### Assistance and delivery checks

Use `-911 <message>` or the configured prefix. Update the DCS hook and restart the instance so the hook
can hide these requests from other pilots. Reports are recorded in the admin moderation history.
When the caller has a verified in-game identity in a live mission, the private alert includes
a case code. A responder with the configured role uses `/respond` in that same channel to
`claim` the call, then `reply` privately in DCS, `release` the claim or `close` the case.
The `kick` and `spectate` actions require an explicit pilot, reason and a second confirmation.
Review the exact name, connection and server. The caller is never selected by default.
Cases expire after 15 minutes, a mission change or a relay restart. Activity records outcomes
without copying private reply text.

The caller gets a private reply after Discord accepts the post or if delivery cannot be confirmed
within 15 seconds. A successful post does not confirm that a person read it. The five-minute cooldown
per pilot and server also applies after a failed attempt.

Set `DISCORD_GUILD_ID`, `DISCORD_ADMIN_ROLE_ID` and `DISCORD_ALERTS_CHANNEL_ID`. Choose a private
text channel where `@everyone` cannot view messages. Keep it separate from status and every chat bridge.
Give responders access and allow the bot to mention their role in that channel. Only that role is pinged.

The bot needs View Channel and Send Messages. Alerts and rich cards require Embed Links. The automatic board falls back to plain text if
embeds are unavailable. Its test post checks rich-card permissions. Status
cards also require Read Message History. Admin shows the last failed delivery for each channel and
purpose until the next successful attempt. Check the Command Center log for matching warnings.

### Discord operations and web-only controls

**Admin → Discord** controls routine lifecycle, schedule, capture and rescue subscriptions for
the fleet. Identical operational notices are suppressed for one minute after delivery. A failed
delivery can be retried. Crashes, maintenance failures, health warnings and 911 paging remain
independent of the routine switches. **Servers → Settings → Discord status** overrides the
shared board destination for one server. The old card stops updating. Remove obsolete cards
from the previous channel. Status cards are public-view data even in private rooms.

The following table lists the slash commands and their web equivalents by task. Configuration,
scheduler editing, session revocation, health history, route inspection, archive download, mod
installation, file uploads and log tailing are web-only. Discord linking and case claims use
Discord identity. Status cards and `/atis` use the same public feed as the map. `/stats` links
to the matching web profile. A successful command acknowledgment means the hook accepted the
request. Check telemetry to verify the effect.

### Slash commands

With multiple servers, specify `server` for status, map, brief and ATIS. Specify `server_id` for server
controls, missions, loadmission and kick. An update always covers all managed servers. For kicks,
`42` means the callsign 42, `id:42` means connection number 42 and `ucid:` followed by a UCID selects
that identity. Use `name:` for a callsign beginning with a reserved prefix.

| Command | Who | What it does |
| :--- | :--- | :--- |
| `/atis <airfield> [server]` | Everyone | In-mission wind, temperature, elevation, QNH and QFE from the hook |
| `/case kind details` | Configured guild | Private report, support ticket, appeal or status by case number |
| `/respond` | Responders in the private alerts channel | Claim, reply, confirm moderation or close a 911 case |
| `/status [server]` | Everyone | Server and Foothold status, with a map link |
| `/map [zone] [server]` | Everyone | Link to the map, optionally zoomed to a zone |
| `/brief <zone> [server]` | Everyone | A Foothold zone's coordinates and defenders (hidden where fog of war hides them on the map) |
| `/pilots` | Everyone | Connected players, their visible aircraft or spectator status, rank and unbanked credits |
| `/leaderboard [metric]` | Everyone | Top 10 by kills, cockpit hours, air, SAM or ground kills, or landings |
| `/stats <pilot>` | Everyone | A pilot's career stats |
| `/linkme` | Everyone | A 10-minute code to link your Discord account to your DCS pilot |
| `/server <action> [server_id]` | Admin | Start, stop, restart, restart the mission, or update DCS |
| `/missions [server_id]` | Admin | List a server's missions |
| `/loadmission <file> [server_id]` | Admin | Load a mission |
| `/backup` | Admin | Make a backup now |
| `/kick <pilot> [server_id] [reason]` | Admin | Kick a player |
| `/ban <target> <reason> [duration_hours] [permanent]` | Admin | Ban on every server. Choose exactly one [duration option](#bans) |
| `/unban <ucid>` | Admin | Lift a ban |
| `/watch <add\|remove\|list>` | Admin | The watchlist: alerts when these players join |
| `/say <message> [server_id]` | Admin | Show a message in game, on screen and in chat. Without `server_id`: in a server's own chat channel, that server; elsewhere, every server that's up |

Admin commands require `DISCORD_GUILD_ID`. In that Discord server, members need the role set in
`DISCORD_ADMIN_ROLE_ID`, or Discord Administrator permission if no role is configured.

## In-game commands

Players type these in DCS chat. They start with `-`, or `!` when running alongside DCSServerBot (or
whatever `CHAT_COMMAND_PREFIX` says).

| Command | What it does |
| :--- | :--- |
| `-help` | Lists these commands, privately |
| `-911 <message>` | Pages the admins in Discord with your server, name and message |
| `-linkme <code>` | Links your DCS pilot to Discord, with the code from `/linkme`. Hidden from public chat. |
| `-forgive` | Forgives a teamkill against you, within 60 seconds. The other player gets their points back. |
| `-vote weather <choice>` | Starts a vote on the weather: `clear`, `few`, `scattered`, `broken`, `overcast`, `rain`, `storm` or `fog`. Only if votes are on. |
| `-vote time <choice>` | Starts a vote on the time of day: `dawn`, `morning`, `day`, `afternoon`, `dusk` or `night` |
| `-yes`, `-no` | Answers the vote that's running |

### Friendly fire

A teamkill adds points to the player responsible: 15 for killing another player, 5 for an AI unit. At
20 points they're moved to spectators; at 30 they're kicked (both settings). Points fade by 10 a day, so
one accident only brings a warning. Open **Moderation → Teamkill standings** to review the current fleet-wide balance after decay.
Select a reason and confirm to clear points for a specific profile. Changing scores invalidate
a pending confirmation. This records a reset in Activity and keeps the original incident.
