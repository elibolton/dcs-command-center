# Install

This takes about ten minutes, and you don't have to stop any DCS server to do it. Each server joins the
map the next time it restarts on its own.

If DCSServerBot already runs your servers, read [Running alongside DCSServerBot](dcsserverbot.md) first.
Setup asks about it, and the answer matters.

## What you need

- The Windows machine your DCS dedicated servers run on, and an account that can run PowerShell as
  Administrator.
- [Node.js 24](https://nodejs.org/) (the LTS installer, default options).
- [Git](https://git-scm.com/download/win), so updates can be fetched. A ZIP download works too, but
  can't update itself.

## 1. Get the code

In PowerShell:

```powershell
git clone https://github.com/elibolton/dcs-command-center.git C:\dcs-command-center
cd C:\dcs-command-center
```

Any folder works. These docs use `C:\dcs-command-center`.

## Choosing an installation method

Use Guided Setup below for browser discovery, server selection and the initial configuration.
For a fleet you configure by hand, review `servers.json` and `.env` and run
`.\deploy\install-windows.ps1` from an elevated PowerShell in the repository root. This builds
the app, reads fleet configuration and installs hooks and a startup task by default. Check the
selected profiles before running it. `-SkipService` skips task setup. With `-SkipHooks` you
must keep each hook's UDP port and token synchronized yourself. Neither method loads changed
hook code into an already running DCS process.

## 2. Run Guided Setup

Double-click `Start-Guided-Setup.bat` in that folder, or run it from PowerShell:

```powershell
.\Start-Guided-Setup.bat
```

The first run installs packages and builds the app, which takes a couple of minutes. Then Setup opens in
your browser at `http://127.0.0.1:8080/?view=setup`.

It asks for a **one-time setup code**. The code is printed in the PowerShell window (look for
"setup code"), and saved in `data\setup-code.txt`. It's there so nobody else on your network can run
Setup before you do. It stops working once you set an admin password.

Setup has five steps:

1. **Find servers.** Lists every `Saved Games\DCS*` folder, and what's in it (campaign saves, other hooks,
   DCSServerBot). There's a button to back up every campaign save before you go
   on. It's optional, but a good idea.
2. **Your servers.** First: who starts, stops, restarts and updates DCS? Choose DCSServerBot (or another
   tool) if one already does, or the Command Center. Then, for each server: whether to connect it, its
   name on the map and a short ID. If the Command Center runs DCS, you can also turn on crash recovery and
   scheduled restarts here. Both are off by default.
3. **Access & network.** The admin password, and the address players use to open the map (used in
   Discord links). Ports and the telemetry token are under "advanced". The defaults are fine for most
   setups.
4. **Discord (optional).** A bot token and IDs, with instructions for creating the bot. You can skip it
   and add it later by running Setup again.
5. **Review & apply.** Shows every file it will write. Apply writes `.env` and `servers.json` in the
   Command Center's folder, and adds the two hook files to each connected server's `Scripts\Hooks`. It
   doesn't touch anything else, and doesn't restart anything.

After applying, the page lists each server as "Waiting for its next restart" and changes it to live
when that server's hook first reports in.

## 3. Run it as a service

Back in the PowerShell window, press **Ctrl+C** to stop the copy Setup was running. Then open
**PowerShell as Administrator** in the same folder:

```powershell
.\deploy\install-windows.ps1 -SkipHooks
.\deploy\restart-command-center.ps1 -Start
```

This registers a scheduled task, `DCSCommandCenter`, that starts the Command Center when you log on to
Windows, on your desktop, and restarts it if it stops. It also opens the configured TCP port (default 8080) in Windows Firewall so other
devices on your network can open the map.

It starts at logon, not at boot, because DCS needs a desktop: a DCS server started by a background task
hangs while loading. So that everything comes back by itself after a reboot, let Windows log you on
automatically:

1. Download [Autologon](https://learn.microsoft.com/sysinternals/downloads/autologon) from Microsoft
   Sysinternals and run `Autologon64.exe`.
2. Enter your Windows user name and password, and click **Enable**. The password is stored encrypted, not
   as plain text.

When you're done working over Remote Desktop, close the window (disconnect) instead of signing out.
Signing out closes your desktop, and the Command Center and DCS with it.

`-SkipHooks` matters. Without it, the script also copies the hook into every `Saved Games\DCS*` folder,
including ones you chose not to connect in Setup.

Reruns keep `PORT`, `UDP_PORT` and a valid `INGEST_TOKEN` from `.env`. To change the ports, pass
`-WebPort 8090 -UdpPort 41300`. This also updates the firewall rules. Without `-SkipHooks`, the
installer fills empty or example hook tokens and updates the telemetry port. A conflicting real
token stops installation. With `-SkipHooks`, synchronize any changes in each config yourself.
Restart the Command Center after changes and let each DCS instance reload its hook on restart.

## 4. Turn on automatic updates (optional)

```powershell
.\deploy\install-auto-update.ps1
```

This adds a second task, `DCSCommandCenterUpdate`, that checks for a new version every day at 05:00
(machine time; `-At 04:30` to change it). Each run builds the new version, restarts the Command Center,
and goes back to the previous version if anything fails. DCS servers keep running. `-ManualOnly`
keeps only the **Update now** button in the admin console; `-Remove` turns updates off.

## 5. Check it's working

1. Open `http://<this machine's address>:8080` from another device on your network, and sign in to
   **Admin** with your password.
2. When a DCS server restarts, it appears in the server list at the top of the map.
3. If it doesn't, open that server's `Saved Games\<server>\Logs\dcs.log` and search for
   `[DCSMovingMap]`. A working start looks like this:

   ```
   [DCSMovingMap] Loaded config from ...\Scripts\Hooks\dcs-moving-map-config.lua
   [DCSMovingMap] UDP telemetry ready -> 127.0.0.1:41234
   [DCSMovingMap] UDP command receiver listening on 127.0.0.1:41235
   [DCSMovingMap] Mission collector injected into the scripting engine (via a_do_script).
   ```

   See [troubleshooting](operations.md#troubleshooting) if something else is there.

## Reaching it from outside your network

For players and admins outside your network, put the Command Center behind HTTPS. Don't forward port
8080 directly: without HTTPS, the admin password crosses the internet unencrypted.

Two simple options:

- **[Caddy](https://caddyserver.com/)** gets a free certificate for your domain automatically. Edit
  [`deploy/Caddyfile`](../deploy/Caddyfile), replace `map.yourdomain.com` with your domain (pointed at
  your public IP), and run Caddy with it. Forward ports 80 and 443 to this machine. The file adds
  security headers, and has a commented-out block that limits the admin console to IP addresses you
  list.
- **Cloudflare Tunnel** (`cloudflared`) pointed at `http://127.0.0.1:8080`. No port forwarding needed.

Either way, set the public address in Setup (step 3), so Discord links point to it.

Never forward the UDP ports (41234 and up). Telemetry stays on the machine.

## Installing the hook by hand

Save the config as UTF-8 without a BOM. The hook stops and logs an error in `dcs.log` if the
file is missing, fails to load or lacks a valid `serverId` or `commandPort`. Each instance needs
its own ID and command port. Check `udpStats.droppedAuth` in `/api/health` for mismatched tokens.

Setup installs the hook for you. To do it yourself, for example on a server you added later without
running Setup:

1. Copy `dcs-hook\dcs-moving-map-hook.lua` and `dcs-hook\dcs-moving-map-config.lua` into
   `Saved Games\<server>\Scripts\Hooks\` (create the folder if needed).
2. Edit `dcs-moving-map-config.lua`:

   ```lua
   serverId    = "syria",          -- short and unique, no spaces
   serverName  = "Syria Foothold", -- shown on the map
   port        = 41234,            -- the Command Center's UDP_PORT
   commandPort = 41236,            -- a different one for each server: 41235, 41236, ...
   token       = "...",            -- the same value as INGEST_TOKEN in .env
   ```

3. Add the server to `servers.json` (see [Configuration](configuration.md#serversjson)) if the Command
   Center should manage it or send it commands.
4. Restart that DCS server when convenient.

## DCS on a different machine

The usual setup runs everything on one machine. If DCS runs on another machine on your network:

- set a real `INGEST_TOKEN` (without one, the Command Center only listens on `127.0.0.1`),
- in each hook config, set `host` to the Command Center machine's address and `token` to the same value,
- the installer's UDP rule already allows the local subnet.

Managing processes, reading logs and backing up saves need the same machine, so those features won't
work for remote servers. Admin commands (kick, chat, missions) won't reach them either, since the hook
only listens on `127.0.0.1` by default.

## Uninstalling

1. In PowerShell as Administrator:

   ```powershell
   Unregister-ScheduledTask DCSCommandCenter -Confirm:$false
   Unregister-ScheduledTask DCSCommandCenterUpdate -Confirm:$false
   Remove-NetFirewallRule -DisplayName "DCS Command Center Web UI", "DCS Command Center UDP Ingest"
   ```

2. Delete `dcs-moving-map-hook.lua` and `dcs-moving-map-config.lua` from each server's `Scripts\Hooks`.
   DCS stops loading the hook at its next restart.
3. If you turned on Foothold saving, run `.\deploy\enable-foothold-persistence.ps1 -Revert`.
4. Delete the Command Center's folder. Keep `data\backups` if you want the backups.
