# Running it day to day

Commands on this page run in PowerShell as Administrator, in the Command Center's folder
(`C:\dcs-command-center` in these examples).

## Configuration errors

A missing `servers.json` is normal on first install. An existing file with invalid JSON, an invalid
top-level structure, or missing or duplicate server IDs stops startup. Correct the reported file or
restore a known good backup before restarting. Setup also refuses to replace a broken fleet file.
UTF-8 files with a byte-order mark are accepted.

## Starting, stopping, restarting

The Command Center runs as the scheduled task `DCSCommandCenter`. In PowerShell, in
`C:\dcs-command-center`:

```powershell
.\deploy\restart-command-center.ps1             # restart it
.\deploy\restart-command-center.ps1 -StopOnly   # stop it
.\deploy\restart-command-center.ps1 -Start      # start it
```

Use `-Start` even if Task Scheduler says **Running**. DCS children can keep that status
after Node exits. The script skips an already running Command Center. If only DCS remains, it
temporarily permits a parallel start, restores the previous task setting and checks for Node.

DCS servers keep running while it's stopped. When it starts again, it finds them and picks up where
it left off. Don't stop it with `Stop-ScheduledTask` while a mission is running: that can also end
the DCS servers the Command Center started. **Update now** uses the safe restart.

Check `http://127.0.0.1:8080/api/health` using the `PORT` from `.env`. The updater reads quoted and
unquoted values. The default is 8080. A Git production build reports its full commit in `revision`.
Development and ZIP builds can report `null`.

The map header shows the age of the latest DCS update. **Stale** means the server is offline or
the last sample is at least ten seconds old. **Reconnecting** refers to the relay connection.
Returning to the page requests a fresh snapshot. A silent socket is replaced after ten seconds.
**Paused** requires recent data and **Replay** identifies historical map playback.

## Updating

**With automatic updates on** ([install step 4](install.md#4-turn-on-automatic-updates-optional)),
there's nothing to do. The admin console shows the installed version, when it last checked, and the
result. **Update now** runs the same update straight away.

**By hand**, run the same script the scheduled task uses:

```powershell
.\deploy\self-update.ps1
```

The updater checks both the completed build and the running process against the target commit.
It saves the last verified commit in `data\last-healthy.txt`. If a reboot interrupts a build or an
older process answers, the next update run rebuilds and restarts even when Git is current.
A failed build or startup triggers a rollback when an earlier revision is available. The updater
checks the restored revision too. If recovery fails, inspect `data\logs\self-update.log`.
An update check can restart a stopped Command Center. Suspend automatic updates during maintenance.

It stops without changing anything if files in the folder were edited by hand (`git status` shows
them). Your `.env`, `servers.json` and `data\` aren't part of the code, so they don't count, and updates
never change them.

**The map hook** updates by itself: within 10 minutes of a Command Center update, every server gets the
new `dcs-moving-map-hook.lua`. DCS loads it at the server's next restart. Until then, the server's card
in the console says a restart is waiting. Protocol 3 still accepts commands. The [protocol 4 hook](how-it-works.md#upgrading-to-hook-protocol-4) adds event identity and timing. With `HOOK_AUTO_UPDATE=false`, copy it yourself with `.\deploy\update-hooks.ps1`.

## Backups

Automatic every 6 hours, and on demand from **Missions & Backups → Backup Now**, Discord `/backup`, or
Setup's first step. The newest 14 are kept in `data\backups` (settings: `BACKUP_INTERVAL_HOURS`,
`BACKUP_KEEP`, `BACKUPS_DIR`). A partial run cannot displace the last verified copy.
Expand **omissions** to review skipped files. Older archives without coverage metadata show
**Coverage unknown**. Each archive can be downloaded from the console.

A backup, `dcs-backup-<time>.tar.gz`, contains:

- `dcs-command.db`: stats, bans, watchlist, Discord links, chat and combat log,
- `saves\<serverId>\`: each server's `Missions\Saves` files (Foothold campaign and ranks),
- `manifest.json` with included items, hashes, skipped files and partial status.

Review skipped items before relying on a copy. Separately protect `.env`, `servers.json`, the DCS
profiles and settings, mission archives and installed mods. Keep database backups private because
they contain identities, moderation history and administrative records.

Backups on the same disk won't survive that disk failing. Copy them somewhere else now and then, or set
`BACKUPS_DIR` to another drive.

## Optional configuration recovery

On the Windows host, generate a key with `node deploy/recovery-config.mjs keygen X:\private\recovery.key`. Limit access to the service account and recovery operators and escrow a separate copy offsite. Keep the key outside the install, profiles and backups. Set `RECOVERY_KEY_FILE` to its absolute path in the root `.env` and restart Command Center. Set `BACKUPS_DIR` to a private mounted volume accessible to the scheduled task for off-host storage.

Only `configuration/settings.enc` uses AES-256-GCM. It includes .env, servers.json, serverSettings.lua rotations and available hook settings and mod installation records. The database and campaign saves still require protected storage. Preserve missions, mod files and originals, hook sources, replay archives and other credentials separately. Treat a partial backup as incomplete.

On a trusted recovery machine, extract a verified backup to a private directory. Run the following in PowerShell.

```powershell
$env:RECOVERY_KEY_FILE='X:\private\recovery.key'
node .\deploy\preview-restore.mjs C:\restore --stage C:\recovered
```

Use an absent destination. Review the staged database in `data`, per-server saves under `saves` and decrypted settings under `review`. Check paths and ownership, rotate credentials and verify each mod version and original before adopting its journal. Stop the affected services before applying any files. Staging starts no services.

## Restoring a backup

Restoring is manual. Check `manifest.json` for omissions before replacing any files. For campaign
saves, preserve the directory structure under each server ID.

1. Stop the Command Center: `.\deploy\restart-command-center.ps1 -StopOnly`.
2. Unpack the backup into an empty folder:

   ```powershell
   mkdir C:\restore
   tar -xzf data\backups\dcs-backup-<time>.tar.gz -C C:\restore
   ```

3. **Verify the extracted folder** before changing any live files. Use only an archive you trust.
   Manifest hashes detect damage, but anyone who can replace an archive can replace its manifest too.

   `node .\deploy\preview-restore.mjs C:\restore`

   This checks file coverage, checksums, SQLite integrity and the number of saved logins. Exit code
   2 means partial coverage. Keep the old files if anything required is missing. New snapshots remove
   browser sessions. For older archives containing sessions, keep the original and clear
   `admin_sessions` in a verified private working copy before use.

4. **Database**. With the service stopped, move the database and any matching SQLite sidecars
   together into a new private folder before copying the recovered database in.

   ```powershell
   $previous = New-Item -ItemType Directory -Path ("data\before-restore-" + [guid]::NewGuid()) -ErrorAction Stop
   Get-ChildItem data\dcs-command.db* | Where-Object { $_.Name -in 'dcs-command.db','dcs-command.db-wal','dcs-command.db-shm' } |
     Move-Item -Destination $previous.FullName -ErrorAction Stop
   Copy-Item C:\restore\dcs-command.db data\ -ErrorAction Stop
   ```

5. **Foothold campaign** (only if you mean to roll it back): stop that DCS server, then copy
   `C:\restore\saves\<serverId>\*` into its `Saved Games\<server>\Missions\Saves\`. Start it again.
6. Start the Command Center: `.\deploy\restart-command-center.ps1 -Start`.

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
