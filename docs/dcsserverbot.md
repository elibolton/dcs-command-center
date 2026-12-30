# Running alongside DCSServerBot

You can run the DCS Command Center and [DCSServerBot](https://github.com/Special-K-s-Flightsim-Bots/DCSServerBot)
on the same DCS servers at the same time. DCSServerBot keeps running your servers the way it does today.
The Command Center adds its map, stats, replay and Discord features on top, and stays out of the way.

## The one setting

Put this in the Command Center's `.env`:

```ini
ALONGSIDE_DCSSERVERBOT=true
```

Guided Setup does this for you. When it finds DCSServerBot's hook in a server's `Scripts\Hooks` folder,
it asks "Who starts, stops, restarts and updates DCS?" and picks DCSServerBot.

## What changes with it on

**The Command Center never starts, stops, restarts or updates DCS.** Two tools both restarting the same
server would fight each other, so one has to own it. With this setting:

- auto-start, crash and freeze recovery, scheduled restarts and DCS updates are switched off, whatever
  `servers.json` says. Existing startup, recovery and schedule preferences stay saved. Queued work
  is cleared when process control moves to DCSServerBot;
- the admin console hides the start, stop, restart and update buttons;
- the Discord `/server` command (start, stop, restart, update) answers that DCSServerBot handles it;
- when DCSServerBot restarts a server, the Command Center shows it as stopped, then running again. It
  doesn't call that a crash or raise an alert.

**In-game commands start with `!` instead of `-`.** DCSServerBot uses `-` for its own commands
(`-help`, `-linkme`, …). If both used the same prefix, players would get two answers to `-help`, and two
different `-linkme` systems would compete. The Command Center's commands become `!help`, `!911`,
`!linkme` and `!forgive`. To use something else, set `CHAT_COMMAND_PREFIX` (one to three symbols).

The hook hides the Command Center's own `!linkme` messages from public chat, so codes aren't seen by
others. DCSServerBot's `-linkme` is left alone.

**Everything else works as usual:** the live map, fog of war, Foothold, stats, replay, bans and the
watchlist, the chat bridge, mission tools (load or restart a mission, pause, kick, broadcast), mission
weather and votes, and mods. These
act through the Command Center's own hook, and don't involve DCSServerBot's processes at all.

## Why they don't conflict

| | DCSServerBot | DCS Command Center |
| :--- | :--- | :--- |
| Hook in `Scripts\Hooks` | its own files | `dcs-moving-map-hook.lua`, `dcs-moving-map-config.lua` |
| Network | its own ports | TCP 8080 (web), UDP 41234 (telemetry), UDP 41235 and up (one command port per server, on `127.0.0.1`) |
| Database | PostgreSQL | its own SQLite file in `data\` |
| Discord | its own bot | needs its own bot token, or none |
| DCS processes | starts, stops, restarts, updates | watches only |
| In-game commands | `-` | `!` |

DCS loads every hook in `Scripts\Hooks` side by side, and each gets the same callbacks. The Command
Center's hook doesn't replace, block or change any of DCS's events, so DCSServerBot sees everything it saw
before. Hooks can say "no" or change things in three places: a player connecting, picking a slot, and
sending a chat message. The Command Center uses them only for its own ban list, for reserved-slot rules
you created, and for the chat filter if you turn it on. With none of those set up, it refuses and
changes nothing. When it lets something through, it says nothing, so DCSServerBot still gets to
decide.

Neither tool's installer or updater writes the other's files. The Command Center's Setup and hook
updater only write its own two hook files.

## Things to check

- **Discord**: create a separate bot for the Command Center in the Discord developer portal, or leave
  Discord blank. Two programs can't share one bot token.
- **Ports**: if something already uses TCP 8080 or UDP 41234, set `PORT` or `UDP_PORT` in `.env`. Each
  server's command port is in Setup's server list.
- **`MissionScripting.lua`**: if DCSServerBot (or you) already changed it so Foothold can save, leave the
  Command Center's `FOOTHOLD_PERSISTENCE` off. You don't need both. See
  [Why it's safe](safety.md#missionscriptinglua-and-foothold-saving).
- **Reserved slots**: if DCSServerBot's slot blocking is on too, a player needs to pass both to take a
  slot. Keep each slot's rules in one tool.
- **Welcome messages**: if DCSServerBot's message of the day is on too, players get both. Use one.
- **CPU cores**: if DCSServerBot sets `affinity` for a server, leave the Command Center's CPU cores for
  that server empty. Otherwise whichever tool sets it last wins.
- **Chat filter**: if DCSServerBot's profanity filter is on too, both apply. Keep the word list in one.
- **Mission weather**: DCSServerBot's MizEdit and RealWeather change missions too. Don't set up the same
  server's weather in both: whichever writes last wins.
- **Votes**: with DCSServerBot running, the Command Center's votes are `!vote`, `!yes` and `!no`, so they
  don't clash with DCSServerBot's own `-` commands. Mission restarts after a vote go through the hook, not
  DCSServerBot.
- **Mods**: DCSServerBot's mod manager and the Command Center's each keep their own records. Install any
  one mod with only one of them, or each will think the other's files are someone else's.
- **Bans**: the two ban lists are separate. A player banned in one isn't banned in the other. Pick one
  to ban with, or ban in both.
- **CPU**: each hook does its own reading of the mission. The Command Center spreads its work out (see
  [How it works](how-it-works.md#the-map-hook)), but on a heavily loaded server, watch the frame rate
  after adding it. The admin console shows each server's frame rate.

## Moving over from DCSServerBot later

If you decide to let the Command Center run your servers instead:

1. Review saved `autoStart`, `autoRestart` and schedule settings in `servers.json`. They become
   active again when the Command Center takes control. Stop DCSServerBot's service and turn off
   anything that starts it with Windows.
2. In `.env`, remove `ALONGSIDE_DCSSERVERBOT=true`. Remove `CHAT_COMMAND_PREFIX` too if you want
   commands back on `-`. Or run Guided Setup again and choose "The Command Center does it".
3. Restart the Command Center. In PowerShell as Administrator, in `C:\dcs-command-center`:
   `.\deploy\restart-command-center.ps1`.
4. In the admin console's **Servers** tab, turn on what you want for each server: Auto-Start on Boot,
   Crash / Freeze Auto-Recovery, Auto-Restart Every…, and the daily DCS update hour.
5. At each server's next restart, you can remove DCSServerBot's files from `Scripts\Hooks`. Its hook
   does nothing without the bot running, so there's no rush.

Before handing over, disable duplicate chat bridges, status destinations, welcome messages,
scheduled announcements and punishments. Enable one provider at a time and test one join,
one broadcast and one scheduled restart. When reversing the handover, stop the Command
Center, restore coexistence mode and check its disabled controls before restarting the old bot.

## Offline data migration

Use a maintenance window. Keep the production database and the old bot intact until you
have rehearsed the switch on a copy. These commands require Node 24, the repository's
development dependencies, PostgreSQL's `psql` client and a restricted folder outside the
web root. Protect the export and both databases as private. They include identifiers,
moderation records and assignments. Never put passwords on the command line.

1. Initialize the Command Center database once, stop both writers and prevent automatic
   restarts. Compare the installed schema against the reference [mission tables](https://github.com/Special-K-s-Flightsim-Bots/DCSServerBot/blob/8c441b957319da8d4179d561c10ecea8d0d04613/plugins/mission/db/tables.sql)
   and [user statistics](https://github.com/Special-K-s-Flightsim-Bots/DCSServerBot/blob/8c441b957319da8d4179d561c10ecea8d0d04613/plugins/userstats/db/tables.sql).
   Use a read-only source account and a new filename. Substitute the database name, user
   and paths. From the repository root in PowerShell, run

   ```powershell
   $env:PGCLIENTENCODING = 'UTF8'
   psql -X -qAt -v ON_ERROR_STOP=1 -U reader -d dcsserverbot -f deploy/export-dcsserverbot.sql -o C:\private\export.json
   if ($LASTEXITCODE -ne 0) { throw 'Export failed' }
   npm run migrate:dcsserverbot -- data/dcs-command.db C:\private\export.json
   ```

2. Check the preview. Rows are numbered from one within each section. Only manually linked
   IDs are carried over. Closed slot duration contributes to legacy flight seconds, not
   airborne or combat time. Aircraft and helicopter kills combine. No sorties or weapon
   histories are inferred. Open slots, VIP and mute flags are reported separately.
   Server-only bans, expired bans and ambiguous links are skipped. A duplicate UCID skips
   the affected rows in that table. Existing rows are never merged or added twice.
   Investigate differing records before proceeding. Unsupported settings and extra fields
   are reported. Exports above 100 MiB require a smaller scoped export.

3. Settings are optional. Translate the desired voting and chat policy into the export's
   `settings` object before preview. For example, `{"missionVotes":{"passPercent":70,"minYes":3},"chatFilter":{"words":["example"]}}`.
   Both policies are staged disabled. Never copy bot tokens, roles or arbitrary YAML.
   Rerun preview after any edit. Use its exact `review` digest and a new directory.

   ```powershell
   npm run migrate:dcsserverbot -- data/dcs-command.db C:\private\export.json C:\private\run1 REVIEW_DIGEST
   if ($LASTEXITCODE -ne 0) { throw 'Do not promote this candidate' }
   ```

4. Require `verified.json` and reconcile each table. Source equals inserted plus unchanged
   plus skipped. Candidate count equals before plus inserted. The tool verifies a second
   preview inserts nothing and checks SQLite integrity. It strips browser sessions from
   both `before.db` and `candidate.db`. A failed directory is never a usable result.
5. Rehearse with the candidate on an isolated host. Verify link ownership, ban expiration,
   sample totals, staff grants and disabled settings. For cutover with all writers stopped,
   copy the candidate under an unused filename **in the original database folder** and
   point `DB_PATH` at its absolute path. Keep the original and its sidecars together.
   To roll back, stop the service and point `DB_PATH` at a fresh copy of `before.db` in
   the same folder. Changes made after cutover require separate reconciliation.
   Do not detach or transplant live WAL files.
