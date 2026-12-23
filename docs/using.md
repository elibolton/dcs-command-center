# Using it

## The map

Open the Command Center's address in any browser. The server list at the top switches between your DCS
servers; the search box finds a pilot, unit or Foothold zone.

- **Tap or click a unit** for its details: type, pilot, altitude, speed, heading, fuel, and what it's
  firing at. **Follow** keeps the map centred on it.
- **Tap a missile or bomb** to see its launcher and target.
- **Tap anywhere else on the map** for that point's coordinates (lat/long, MGRS, and bearing and range
  from bullseye).
- **Layers** (the stack button on the right) turn things on and off: aircraft, helicopters, ground,
  naval, missiles, airbases, bullseye, SAM rings, trails, labels, F10 marks, the mission's drawings and
  trigger zones, an MGRS grid, wind and weather, and the Foothold layers. You can also switch between
  the dark map, satellite imagery and topographic maps.
- **3D view** shows terrain, a tilted camera, aircraft at their real altitude and SAM coverage as domes.
  Two-finger drag tilts it on a touch screen. It's slow on computers without a graphics card, and the
  map says so.
- **Battery saver** (on by default) moves units twice a second, as new positions arrive, so aircraft
  hop rather than glide. It keeps iPads and laptops cool and their batteries lasting. Turn it off in
  Layers for smooth motion; each device remembers its choice.
- **BRAA ruler** (press **R**, or the ruler button): measures bearing, range and altitude between two
  points or units.
- **Replay** (the clock button): scrub through the last hour on this server. Live updates continue in
  the background; **Back to the live map** returns.
- **Esc** closes panels and the ruler.

On Foothold servers, the public map uses fog of war: red units only appear once blue detects them.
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

## Stats

The **Stats** page has a leaderboard (kills, flight hours, air, SAM and ground kills, landings), a
profile for each pilot, and the recent combat log. Stats count across every server, from the first day
the Command Center sees each pilot. The public pages don't show UCIDs or Discord IDs.

## The admin console

Sign in under **Admin** with the admin password. Sessions last 7 days on that browser.

The top of the console shows the machine's CPU and memory, the Discord bot's state, the daily DCS
update hour and the Command Center's version, with **Update now**.

| Tab | What's there |
| :--- | :--- |
| **Servers & Scheduler** | One card per server: state, players, simulation frame rate, units, memory. Start, stop, restart, restart mission, pause. Per-server settings: Auto-Start on Boot, crash and freeze recovery, scheduled restarts (and whether to wait until empty), fog of war, CPU cores and priority. A note when the server needs a restart to load a newer hook. The live chat bridge. |
| **Missions & Backups** | `.miz` files in each server's `Missions` folder: load one, or upload a new one. **Backup Now**, and the list of backups. |
| **Moderation & Watchlist** | Players online (kick, move to spectators, ban), the ban list, the watchlist, friendly-fire points and the chat filter. |
| **Reserved Slots** | Rules that keep some aircraft slots for Discord roles or named pilots. See below. |
| **Messages** | A welcome message for joining players, and announcements repeated on a timer. See below. |
| **Weather & Votes** | Each server's mission: change its weather or time of day, restore the original, player votes and real-world weather. See below. |
| **Mods** | Mods from the mods folder or GitHub, and which servers have them. See below. |
| **Live dcs.log** | Each server's `dcs.log`, live, with search and filters. |

With `ALONGSIDE_DCSSERVERBOT=true`, the start, stop, restart, update and recovery controls are hidden.
See [Running alongside DCSServerBot](dcsserverbot.md).

To change settings that Setup covers (password, Discord, servers), open **SETUP** at the top of the
page, or run `Start-Guided-Setup.bat`.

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

Every filtered message is listed under the incidents, and reaches Discord and the chat log starred
out. A hidden message isn't sent to Discord at all. The filter applies to all servers and needs each
server's hook from this version.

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

**Player votes**: tick **On**, choose whether players may vote on weather, time of day or both, and how a
vote passes. Players then type `-vote weather rain` or `-vote time night`, and the others answer `-yes`
or `-no`. A passed vote restarts the mission 30 seconds later. A vote in progress shows on the server's
card, with **Cancel**.

**Real-world weather**: type an airport's ICAO code for a server (like `UGTB` for Tbilisi) and press
**Check** to see its current weather. **Apply and restart** loads it now. Tick **Refresh each time the
Command Center starts this server** to load the latest report before every start, including scheduled
restarts. Pick an airport on or near your map. Not every airport publishes reports; **Check** tells you.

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

## Discord

When the bot is set up, it keeps a status message for each server in your status channel, posts alerts
in the alerts channel, and mirrors in-game chat both ways in the chat channel. The status messages are
edited in place, and kept across restarts.

Chat works like DCSServerBot's: give each server a chat channel of its own under **Discord chat** on
its card in Admin → Servers. A message typed there goes to that server only, and that server's in-game
chat is posted there. A server without one uses the shared chat channel from Setup, where messages go
to every such server that's up and game chat is tagged with the server's name.

Each server's mission log (kills, losses, takeoffs, landings, ejections, base captures, joins and leaves) can go
to a channel of its own: pick one under **Discord mission log** on the server's card in Admin →
Servers. It's posted every 10 seconds, with repeats folded into one line. Shots, hits and damage to buildings and other map objects are left out (the map's Mission Log still shows them).

Alerts include: server crashes and restarts, Foothold zone captures, downed pilots, players calling
`-911`, and watchlisted players joining.

### Slash commands

| Command | Who | What it does |
| :--- | :--- | :--- |
| `/status [server]` | Everyone | Server and Foothold status, with a map link |
| `/map [zone]` | Everyone | Link to the map, optionally zoomed to a zone |
| `/brief <zone>` | Everyone | A Foothold zone's coordinates and defenders (hidden where fog of war hides them on the map) |
| `/pilots` | Everyone | Who's flying, in what, their rank and unbanked credits |
| `/leaderboard [metric]` | Everyone | Top 10 by kills, flight hours, air, SAM or ground kills, or landings |
| `/stats <pilot>` | Everyone | A pilot's career stats |
| `/linkme` | Everyone | A 10-minute code to link your Discord account to your DCS pilot |
| `/server <action> [server_id]` | Admin | Start, stop, restart, restart the mission, or update DCS |
| `/missions [server_id]` | Admin | List a server's missions |
| `/loadmission <file> [server_id]` | Admin | Load a mission |
| `/backup` | Admin | Make a backup now |
| `/kick <pilot> [reason]` | Admin | Kick a player |
| `/ban <target> <reason> [duration_hours]` | Admin | Ban on every server, permanently or for a time |
| `/unban <ucid>` | Admin | Lift a ban |
| `/watch <add\|remove\|list>` | Admin | The watchlist: alerts when these players join |
| `/say <message> [server_id]` | Admin | Show a message in game, on screen and in chat. Without `server_id`: in a server's own chat channel, that server; elsewhere, every server that's up |

"Admin" means members with the Discord role set as `DISCORD_ADMIN_ROLE_ID`.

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
one accident only brings a warning. Admins see everyone's points in the
Moderation tab.
