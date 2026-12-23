# Running it day to day

Commands on this page run in PowerShell as Administrator, in the Command Center's folder
(`C:\dcs-command-center` in these examples).

## Starting, stopping, restarting

The Command Center runs as the scheduled task `DCSCommandCenter`. In PowerShell, in
`C:\dcs-command-center`:

```powershell
.\deploy\restart-command-center.ps1             # restart it
.\deploy\restart-command-center.ps1 -StopOnly   # stop it
Start-ScheduledTask DCSCommandCenter             # start it
```

DCS servers keep running while it's stopped. When it starts again, it finds them and picks up where
it left off. Don't stop it with `Stop-ScheduledTask` while a mission is running: that can also end
the DCS servers the Command Center started. **Update now** uses the safe restart.

To check it's up: `http://127.0.0.1:8080/api/health`.

## Updating

**With automatic updates on** ([install step 4](install.md#4-turn-on-automatic-updates-optional)),
there's nothing to do. The admin console shows the installed version, when it last checked, and the
result. **Update now** runs the same update straight away.

**By hand**, run the same script the scheduled task uses:

```powershell
.\deploy\self-update.ps1
```

It fetches the latest version, builds it, restarts the Command Center and checks it answers within two
minutes. If any step fails, it puts the previous version back and restarts that. It writes a log to
`data\logs\self-update.log`.

It stops without changing anything if files in the folder were edited by hand (`git status` shows
them). Your `.env`, `servers.json` and `data\` aren't part of the code, so they don't count, and updates
never change them.

**The map hook** updates by itself: within 10 minutes of a Command Center update, every server gets the
new `dcs-moving-map-hook.lua`. DCS loads it at the server's next restart. Until then, the server's card
in the console says a restart is waiting. Older hooks keep working with a newer Command Center in the
meantime. With `HOOK_AUTO_UPDATE=false`, copy it yourself with `.\deploy\update-hooks.ps1`.

## Backups

Automatic every 6 hours, and on demand from **Missions & Backups → Backup Now**, Discord `/backup`, or
Setup's first step. The newest 14 are kept in `data\backups` (settings: `BACKUP_INTERVAL_HOURS`,
`BACKUP_KEEP`, `BACKUPS_DIR`). Each can be downloaded from the console.

A backup, `dcs-backup-<time>.tar.gz`, contains:

- `dcs-command.db`: stats, bans, watchlist, Discord links, chat and combat log,
- `saves\<serverId>\`: each server's `Missions\Saves` files (Foothold campaign and ranks),
- `manifest.json`: what's in it.

Backups on the same disk won't survive that disk failing. Copy them somewhere else now and then, or set
`BACKUPS_DIR` to another drive.

## Restoring a backup

Restoring is always manual, so nothing can roll a campaign back by accident.

1. Stop the Command Center: `.\deploy\restart-command-center.ps1 -StopOnly`.
2. Unpack the backup into an empty folder:

   ```powershell
   mkdir C:\restore
   tar -xzf data\backups\dcs-backup-<time>.tar.gz -C C:\restore
   ```

3. **Database:** move the current one aside, then copy the backup's in:

   ```powershell
   Move-Item data\dcs-command.db data\dcs-command.db.before-restore
   Copy-Item C:\restore\dcs-command.db data\
   ```

   Delete `data\dcs-command.db-wal` and `data\dcs-command.db-shm` if they exist.
4. **Foothold campaign** (only if you mean to roll it back): stop that DCS server, then copy
   `C:\restore\saves\<serverId>\*` into its `Saved Games\<server>\Missions\Saves\`. Start it again.
5. Start the Command Center: `Start-ScheduledTask DCSCommandCenter`.

## Foothold saving

If `dcs.log` shows `[Persistence] Campaign write failed`, Foothold can't save, and the campaign resets
at every restart. [Why it's safe](safety.md#missionscriptinglua-and-foothold-saving) explains why, and
the risk of fixing it. To fix it:

```powershell
.\deploy\enable-foothold-persistence.ps1 -Status   # what it would change
.\deploy\enable-foothold-persistence.ps1           # change it
```

Then add `FOOTHOLD_PERSISTENCE=true` to `.env` and restart the Command Center, so it puts the change
back after DCS updates. Restart each DCS server. Within a few minutes of play, `Missions\Saves` should
have fresh files.

To undo: `.\deploy\enable-foothold-persistence.ps1 -Revert`, and set `FOOTHOLD_PERSISTENCE=false`.

A campaign that already reset can't be recovered, unless an earlier backup has it.

## Logs

| What | Where |
| :--- | :--- |
| A DCS server, including the hook | `Saved Games\<server>\Logs\dcs.log`, or **Live dcs.log** in the console. The hook's lines start with `[DCSMovingMap]`. |
| Updates | `data\logs\self-update.log` |
| The Command Center | Its console output. Running as a task, it isn't shown anywhere: to see it, stop the task and run `node server\dist\index.js` in a PowerShell window, then press Ctrl+C and start the task again. |

## Troubleshooting

**A server doesn't appear on the map.**
1. Has it restarted since the hook was installed? DCS only loads hooks at startup.
2. In its `dcs.log`, look for `[DCSMovingMap]`:
   - No lines at all: the hook isn't in `Scripts\Hooks` of the Saved Games folder that server uses.
     Check the server's `-w` folder name.
   - `UDP telemetry ready` but still nothing on the map: the `port` or `token` in the hook config
     doesn't match `UDP_PORT` or `INGEST_TOKEN`. `http://127.0.0.1:8080/api/health` shows
     `droppedAuth`, the number of packets dropped for a wrong token.
   - `ERROR: Could not load LuaSocket`: DCS's LuaSocket is missing. Repair the DCS install.
3. Is the Command Center running? Check `http://127.0.0.1:8080/api/health`.

**The map shows the server but no units.**
Look for `Mission collector inject failed` in `dcs.log`, with the reason after it. The map still shows
the mission name, clock and players. This is rare; please open an issue with the log lines.

**Admin commands (kick, chat, load mission) do nothing.**
`commandPort` in `servers.json` and in that server's hook config must match, and each server needs its
own. A `Could not bind command port` line in `dcs.log` means another program, or another server, has
the port.

**It doesn't start when Windows starts.** The Command Center starts when you log on, so Windows needs to log
you on automatically (see [install step 3](install.md#3-run-it-as-a-service)). Check the task: in Task
Scheduler, `DCSCommandCenter` should have the trigger "At log on" and say "Run only when user is logged on".
If it says "At startup", run `.\deploy\restart-command-center.ps1 -StopOnly`, then `.\deploy\install-windows.ps1 -SkipHooks`.

**A DCS server the Command Center started hangs while loading.** If `dcs.log` stops at
`Immediate load done`, DCS was started without a desktop, which happens with a Command Center task set to
run "whether user is logged on or not". Update the task as above, stop the stuck server, and restart
Windows.

**Port 8080 is already in use.**
Set `PORT` in `.env` (for example `PORT=8484`), or start Setup with `.\Start-Guided-Setup.bat -Port 8484`.
Run `.\deploy\install-windows.ps1 -SkipHooks -WebPort 8484` to update the firewall rule.

**Forgot the admin password.**
Remove `ADMIN_PASSWORD` from `.env` and restart the Command Center. It writes a new one-time code to
`data\setup-code.txt`; use it to sign in and set a new password in Setup.

**Signed in, but "Too many failed attempts".**
Ten wrong passwords from one address lock it out for 15 minutes.

**The map is slow on the server machine.**
Virtual machines without a graphics card draw the map in software. The 3D view is the slowest part, and
the map warns about it. Use another device to view it.

**Self-update says the new version didn't pass its tests, or GitHub couldn't be asked.** Your current
version keeps running. Try again later, or, to install it anyway, run:

```powershell
.\deploy\self-update.ps1 -SkipTestCheck
```

**Self-update says the folder has local changes.**
Someone edited files in the folder. `git status` lists them. Undo them with `git checkout -- <file>`,
or move the changes out, then update again.
