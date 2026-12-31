# Configuration

Guided Setup writes both files below, and covers what most people need to change. This page is the full
list, for editing by hand. Restart the Command Center after editing either file.

## `.env`

In the Command Center's folder. [`deploy/.env.example`](../deploy/.env.example) has every setting with
a comment.

Values with `#`, spaces or quotes need quoting: `ADMIN_PASSWORD='my#pass'`.

### Basics

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `ADMIN_PASSWORD` | none | Password for the admin console and Setup. Without one, they're locked behind a one-time code (`data\setup-code.txt`). The `change-me…` example is refused. |
| `PUBLIC_MAP_URL` | `http://localhost:8080` | The address players use, for Discord links |
| `PORT` | `8080` | Web port (map, API, WebSocket) |
| `ADMIN_SESSION_HOURS` | `168` | How long an admin sign-in lasts |

### DCS servers

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `SERVERS_CONFIG` | `./servers.json` | Where your server list is |
| `ALONGSIDE_DCSSERVERBOT` | `false` | DCSServerBot runs the DCS processes: the Command Center never starts, stops, restarts or updates them. See [Running alongside DCSServerBot](dcsserverbot.md). |
| `CHAT_COMMAND_PREFIX` | `-` (`!` alongside DCSServerBot) | What starts an in-game command, 1–3 symbols |
| `HOOK_AUTO_UPDATE` | `true` | Keep each server's `dcs-moving-map-hook.lua` the same as this version's. Only servers already set up; a restart loads it. |
| `FOOTHOLD_PERSISTENCE` | `false` | Keep the `io`/`lfs` change in `MissionScripting.lua` applied, so Foothold can save. Read [the safety notes](safety.md#missionscriptinglua-and-foothold-saving) first. |

### Telemetry

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `UDP_PORT` | `41234` | Port the hooks send telemetry to. Must match `port` in each hook config. |
| `INGEST_TOKEN` | none | Shared secret with the hooks (`token` in each hook config). Both installers generate one when missing or set to an example. |
| `UDP_BIND` | `127.0.0.1`, or `0.0.0.0` with a token | Address the telemetry port listens on. Ignored without a real token. |

### Storage and backups

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `DB_PATH` | `./data/dcs-command.db` | The database |
| `BACKUPS_DIR` | `./data/backups` | Where backups go. Pointing this at another disk is a good idea. |
| `BACKUP_INTERVAL_HOURS` | `6` | How often to back up |
| `BACKUP_KEEP` | `14` | How many backups to keep |
| `CHAT_RETENTION_DAYS` | `90` | Chat history kept (`0` = forever) |
| `REPLAY_ARCHIVE_MB` | off | Optional full tactical [archive](using.md#replay-archive), 16–16384 MiB for all servers. Set aside extra journal space. Lowering the limit may require moving the old database while stopped. |
| `ACTION_RETENTION_DAYS` | `90` | Administrative history retention. Set to `0` to keep history indefinitely. |
| `COMBAT_RETENTION_DAYS` | `90` | Combat log kept (`0` = forever). Career stats are always kept. |
| `MODS_DIR` | `./data/mods` | The mods folder: put mod folders and `.zip` files here |

### Friendly fire

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `TK_SPECTATE_THRESHOLD` | `20` | Points that move a player to spectators |
| `TK_KICK_THRESHOLD` | `30` | Points that kick a player |
| `TK_DECAY_PER_DAY` | `10` | Points forgiven each day (`0` = never) |

### Discord

All optional. Without `DISCORD_TOKEN`, there's no bot.

| Setting | What it is |
| :--- | :--- |
| `DISCORD_TOKEN` | The bot's token (Discord developer portal → your app → Bot → Reset Token) |
| `DISCORD_CLIENT_ID` | The app's Application ID |
| `STAFF_ORIGIN` | Optional HTTPS origin such as `https://map.example.org` with no trailing slash or path. Leave unset to disable the staff portal. |
| `DISCORD_CLIENT_SECRET` | OAuth client secret for the staff portal. Keep it on the host, separate from the bot token. See [staff access](using.md#staff-access). |
| `DISCORD_GUILD_ID` | Required for administrative commands. Without this ID only public commands are registered. |
| `DISCORD_ADMIN_ROLE_ID` | The admin role receives 911 pages. If omitted, Discord administrators can still use admin commands in the configured server, but 911 paging is unavailable. |
| `DISCORD_STATUS_CHANNEL_ID` | Channel for the live status messages |
| `DISCORD_CAMPAIGN_CHANNEL_ID` | Optional campaign and CSAR announcements. Leave empty to use the alerts channel. When set, use a separate channel from private 911 reports. |
| `DISCORD_ALERTS_CHANNEL_ID` | Use a private text channel separate from chat and status for 911. Give the admin role access and let the bot mention that role. |
| `DISCORD_CHAT_CHANNEL_ID` | Channel mirrored with public game chat. Team messages, commands and messages with unknown scope stay out of the bridge. |

To copy an ID, turn on Developer Mode in Discord (Settings → Advanced), then right-click the server,
role or channel.

### Development

| Setting | Default | What it does |
| :--- | :--- | :--- |
| `MOCK_DCS` | `false` | Run three simulated servers instead of real ones |

## `servers.json`

A list of your DCS servers, in the Command Center's folder. Example:
[`deploy/servers.example.json`](../deploy/servers.example.json).

```json
[
  {
    "serverId": "syria",
    "serverName": "Syria Foothold",
    "commandHost": "127.0.0.1",
    "commandPort": 41236,
    "savedGamesName": "DCS.server_syria",
    "dcsExePath": "C:\\Program Files\\Eagle Dynamics\\DCS World Server\\bin\\DCS_server.exe",
    "updaterExePath": "C:\\Program Files\\Eagle Dynamics\\DCS World Server\\bin\\DCS_updater.exe",
    "autoStart": false,
    "autoRestart": false,
    "restartIntervalHours": 8,
    "waitUntilEmpty": true,
    "autoUpdateHourUtc": 9
  }
]
```

| Field | What it does |
| :--- | :--- |
| `serverId` | Must match `serverId` in that server's hook config |
| `serverName` | Name shown in the console |
| `commandHost`, `commandPort` | Where that server's hook listens for commands. Must match the hook config. One port per server. |
| `savedGamesName` | The Saved Games folder name, for example `DCS.server_syria`. Passed to DCS as `-w`, and used to find logs, missions and saves. |
| `savedGamesPath` | Full path to the Saved Games folder, if it's not under your user's `Saved Games` |
| `missionsDir` | Missions folder, if not `<Saved Games folder>\Missions` |
| `dcsExePath` | `DCS_server.exe`, for starting the server |
| `updaterExePath` | `DCS_updater.exe`, for DCS updates |
| `autoStart` | Start this server when the Command Center starts, if it isn't running |
| `autoRestart` | Crash and freeze recovery |
| `restartIntervalHours` | Scheduled restart every this many hours (`0` = off) |
| `waitUntilEmpty` | Hold a scheduled restart until no one is flying |
| `autoUpdateHourUtc` | `-1` checks for new stable releases while empty. Hours 0–23 run the updater daily in UTC. `null` disables automatic DCS updates. One update covers all servers. |
| `fogOfWar` | `auto` (hide red on Foothold and unclassified missions), `off`, `hide_red` or `hide_blue` |
| `cpuCores` | Logical CPUs the server may use, for example `[2, 3, 4, 5]`. Unset: all of them |
| `cpuPriority` | `normal` (when unset), `above_normal` or `high` |

With `ALONGSIDE_DCSSERVERBOT=true`, `autoStart`, `autoRestart`, `restartIntervalHours` and
`autoUpdateHourUtc` are ignored.

## The hook config: `dcs-moving-map-config.lua`

One per DCS server, in its `Scripts\Hooks` folder, next to the hook. Setup writes it.

| Field | Default | What it does |
| :--- | :--- | :--- |
| `enabled` | `true` | Turn the hook off without removing it |
| `serverId` | | Must match `servers.json` |
| `serverName` | | Name shown on the map |
| `host`, `port` | `127.0.0.1`, `41234` | Where the Command Center listens for telemetry |
| `commandHost`, `commandPort` | `127.0.0.1`, `41235` | Where this hook listens for commands. One port per server. |
| `token` | | Same as `INGEST_TOKEN` |
| `airInterval` | `1.0` | Seconds between aircraft updates |
| `weaponInterval` | `0.5` | Missiles and bombs |
| `groundInterval` | `5.0` | Ground units and ships |
| `metaInterval` | `2.0` | Mission clock, players, bullseye, weather |
| `staticInterval` | `10.0` | Airbases and F10 marks |
| `footholdInterval` | `4.0` | Foothold |
| `eventInterval` | `0.5` | Combat and flight events |
| `detectInterval` | `5.0` | Detections, for fog of war |
| `drawingInterval` | `60.0` | Mission drawings, trigger zones, wind |
| `batchSize` | `20` | Units per packet |
| `debug` | `false` | More detail in `dcs.log` |

Longer intervals mean less work for DCS and a less lively map. The defaults are a good balance for
busy Foothold servers.

The hook updater never changes this file. Changes take effect at the server's next restart.
