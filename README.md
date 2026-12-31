# DCS Command Center

A live map, stats site, admin console and Discord bot for DCS World dedicated servers, in one program
you run on the same Windows machine as DCS.

- **Live map** in any browser, phone or iPad: aircraft, ground units, ships, missiles and bombs in flight,
  SAM rings, airbases, bullseye, F10 marks, the mission's drawings, wind and weather, and a one-hour replay.
- **Leka's Foothold support**: zones, front lines, credits, JTAC laser codes, CSAR, side missions and
  CTLD crates, detected automatically. Missions without Foothold work as a plain map.
- **Pilot stats** that last across sessions and servers: flight time, kills by type, deaths, landings.
- **Admin console**: start, stop and restart servers, load missions, schedule restarts, run the DCS
  updater, pin servers to CPU cores, back up Foothold saves, kick and ban, reserve slots for Discord
  roles or named pilots, welcome players and post announcements, filter chat, read `dcs.log` live.
- **Missions and mods**: change a mission's weather or time of day, let players vote on it, load
  real-world weather from an airport, and install mods from a folder or GitHub on chosen servers.
- **Discord bot** (optional): server status, alerts, a two-way chat bridge and slash commands.

Each server uses a Lua hook and its own configuration file. Map collection leaves missions and
campaign saves alone. Admin edits, enabled votes and automated weather can rewrite `.miz` files.
Read [the safety guide](docs/safety.md) before enabling writes or [sharing control with DCSServerBot](docs/dcsserverbot.md).

## Documentation

| | |
| :--- | :--- |
| [Install](docs/install.md) | Setting it up on Windows, step by step |
| [How it works](docs/how-it-works.md) | What each part does and how data moves between DCS, the Command Center and your browser |
| [Why it's safe on live servers](docs/safety.md) | Exactly what it touches, what it never touches, and how it protects DCS and your data |
| [Running alongside DCSServerBot](docs/dcsserverbot.md) | Using both on the same servers, and moving over later if you want to |
| [Using it](docs/using.md) | The map, the admin console, Discord and in-game commands |
| [Configuration](docs/configuration.md) | Every setting in `.env` and `servers.json` |
| [Crew & flight planning](docs/crew.md) | Flight plans, assigned staff access and coalition slots |
| [Rules & extensions](docs/extensions.md) | Preview and manage versioned automation rules |
| [Optional services](docs/optional-services.md) | Startup presets, radio, recording archive and remote hosts |
| [Running it day to day](docs/operations.md) | Updates, backups and restores, logs, troubleshooting |
| [Contributing](CONTRIBUTING.md) | Building and testing it yourself |

## Quick start

You need a Windows machine that runs your DCS dedicated servers, [Node.js 24](https://nodejs.org/) and
[Git](https://git-scm.com/).

```powershell
git clone https://github.com/elibolton/dcs-command-center.git C:\dcs-command-center
cd C:\dcs-command-center
.\Start-Guided-Setup.bat
```

Guided Setup opens in your browser. It finds your servers, asks a few questions and installs the map hook.
It doesn't stop or restart anything: each server shows up on the map after its next normal restart.
[The install guide](docs/install.md) covers the rest, including running it as a service and
turning on automatic updates.

## Try it without DCS

On any computer with Node.js 24:

```bash
git clone https://github.com/elibolton/dcs-command-center.git
cd dcs-command-center
npm install
npm run dev
```

Open http://localhost:5173. Three simulated servers (two Foothold campaigns and a training range) fill
the map, stats and admin console with live data.

## Requirements

- Windows, on the machine that runs your DCS servers. Built and tested on Windows Server 2025.
- Node.js 24 or later (it uses Node's built-in SQLite, so there's no database to install).
- DCS World dedicated server. Tested with DCS 2.9.
- Any current browser to view it. Safari on iPad can install it as a Home Screen app.

## License

[MIT](LICENSE)
