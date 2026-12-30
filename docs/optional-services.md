# Optional services and launch presets

Environment changes require a relay restart. Leave the variables unset for a conventional single-host installation. Use the private service environment and exclude secrets from source control, screenshots, chat and public backups.

## Mission launch presets

In Admin → Missions & Backups choose a stopped, locally managed instance with a dedicated startup .miz in its managed mission folder. Review the displayed server ID before opening Startup mission preset. Choose weather, time, an empty-server restart interval and optionally a reserved group and Discord role. The owner API at /api/admin/v1/mission-preset?serverId=… also accepts up to ten standard slot rules in the rules array. They use the regular reservation matcher. Overlapping ordinary reservations allow a pilot who meets any matching rule. Coalition restrictions still apply.

To set a password, define a private service variable named DCS_PRESET_PASSWORD_ followed by an uppercase suffix, for example DCS_PRESET_PASSWORD_VIP. Enter only its variable name in the form. Omit it to keep the current password. The server settings file must have a single double-quoted password field on its own line. Use 1–64 printable ASCII characters. The receipt references the variable. The password itself stays out of the browser, history and database.

Preview does not edit either file. Confirm the server ID within a minute to queue once. Start through Command Center. A change to the mission, password or settings since preview blocks the launch. Cancel and re-preview. A queued preset takes precedence over real weather on that startup. The normal real weather option resumes at the following start.

Each confirmed preset is saved against the server and full startup mission path. Preview the saved preset for that mission and confirm it again to reuse it. Slot rules follow the confirmed file. A successful startup changes the .miz, **server password and restart schedule** until changed again. A later hot mission swap does not change the server password. Set a new preset for a different startup mission, or restore the prior server configuration before changing audiences. Zero hours disables scheduled restarts and an interval replaces any existing daily schedule.

Before launch the relay saves the original .miz as file 0 and, if changed, the original settings as file 1 under private-preset-backups in the data directory. Restrict access because file 1 can contain passwords. A matching mission heartbeat confirms the launch and installs the interval. A crash or stop before confirmation restores both files if unchanged, as does recovery before a subsequent managed launch. An unresponsive server is never force-stopped by this feature. If DCS rewrote either file, review the backup with DCS stopped. Preserve independent changes before restoring. Backups require manual retention management.

## Radio

Enable [SRS server client export](https://github.com/ciribob/DCS-SimpleRadioStandalone/wiki/SRS-Server-%28WIP%29) and point the service to the local clients-list.json. An example environment value follows.

```dotenv
SRS_INSTANCES_JSON='[{"server":"pg","file":"C:\\SRS\\clients-list.json","publicMHz":[251,305],"service":"SRS-pg","reminder":true,"shareRoster":false}]'
```

Admin → Mods shows the latest client names and allowed clear frequencies from the export. Only configure service for a separately installed Windows service with a name beginning SRS. Grant the relay account access only to that service. Start and stop use Windows Service Control. An accepted command does not prove service readiness. Check the next export. Files older than 90 seconds, malformed data and missing files suppress the roster and connection reminder. No DCS process depends on SRS availability.

The private /radio command returns a count and the configured public channel list. Setting shareRoster to true exposes exact, unambiguous matches to current DCS callsigns on the public pilot profile and unit inspector only when fog is off. Names provide an advisory match. Never use them as identity proof. The optional rule sends one private reminder per seated pilot after graceSeconds (90 by default, range 30–900). Set requiredMHz to a listed public channel to prompt connected pilots missing that channel. Spectators, ambiguous names and missing mission sessions are skipped. It does not kick them.

For optional voice announcements, set audio to the absolute path of the installed DCS-SR-ExternalAudio.exe and announceMHz to a frequency already in publicMHz. This mode targets **blue AM** using the helper's default local connection. Test on a private channel before operational use. See the [MOOSE external audio example](https://flightcontrol-master.github.io/MOOSE/advanced/text-to-speech.html). The owner must confirm the server. Service and audio actions share a 30-second cooldown.

## Catalogue and recording archive

Admin → Mods → Integration catalogue lists package receipts and update status from the existing mod manager. Matches are based on the managed package name. The checklist covers Tacview, LotAtC, Olympus, DCS-gRPC, DSMC, Liberation, Retribution, DCS Web Editor and SRS. For external installations, use operator-maintained records. Example settings follow.

```dotenv
INTEGRATIONS_JSON='[{"name":"Tacview","server":"pg","version":"local","recordings":"D:\\Debrief\\PG","destination":"\\\\archive\\private\\PG"},{"name":"LotAtC","server":"pg","version":"local","heartbeat":"D:\\Monitors\\lotatc.pg"}]'
```

Optional testedBuild and latest values record the DCS build you validated and the latest known package version. An external monitor can touch the configured heartbeat file every minute after a successful health check. A recent timestamp measures the monitor only. These records do not certify compatibility. Use the catalogue's rehearsal steps before updating or enabling any tool.

Configure [Tacview's own export module](https://www.tacview.net/support/) to record to a dedicated directory. Command Center handles completed files. It does not generate ACMI from partial replay data. Use a restricted destination that supports hard links and permits the relay account to publish files. With DCS stopped, refresh and confirm an individual recording at least two minutes old. The relay verifies a staged copy by SHA-256 before publishing without overwriting a matching name. Original recordings stay in place. A recording may expose both sides, so no public posting or automatic uploads are enabled.

## Multiple Windows hosts

Each remote machine runs its normal Command Center installation as an outbound agent. No extra Windows service or remote shell is needed. Use a publicly trusted HTTPS coordinator origin, keep clocks synchronized and restrict the coordinator's HTTP listener to the trusted proxy. Use one independent random credential per host, 32–128 URL-safe characters. Do not reuse a bot, ingest or owner credential. Replace TOKEN in the examples with the same private host credential at both ends.

```dotenv
# Coordinator only
REMOTE_HOSTS_JSON='[{"host":"west","token":"TOKEN","servers":["pg"],"maintenance":false}]'
# West machine only
REMOTE_COORDINATOR_ORIGIN=https://control.example.org
REMOTE_AGENT_JSON='{"host":"west","token":"TOKEN","servers":["pg"],"maintenance":false}'
```

The owner sees reports and state transitions under Admin → Activity. Reports contain instance ID, process state, session, pilot count and maintenance flags. No raw DCS logs or pilot identifiers travel over the link. The local relay keeps operating during disconnects. Reports expire after 30 seconds and the agent polls every eight seconds.

For maintenance set maintenance to true on both ends. Select one empty server per host. The coordinator checks all selections before queuing. Hosts recheck the local session, pending work and pilot count before requesting a restart from their own scheduler. The batch can partially succeed. A request expires in 30 seconds, is delivered once and is never automatically retried. Accepted indicates scheduler handoff. Check later status transitions before declaring success. Unknown outcomes require inspection on that host. Remove a host from the coordinator list and restart the coordinator to revoke access.
