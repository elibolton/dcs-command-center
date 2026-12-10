# Contributing to DCS Command Center

Contributions, bug reports, and mission-framework adapters are welcome!

## Local Development

Requirements: **Node.js 24+** (uses built-in `node:sqlite`, no PostgreSQL or native C++ build tools required).

```bash
git clone https://github.com/elibolton/dcs-command-center.git
cd dcs-command-center
npm install
npm run dev
```

This launches:
- **Relay Backend + 3-Server Mock DCS Simulator** on `http://127.0.0.1:8080` (UDP ingest on `:41234`)
- **Vite Frontend Dev Server** on `http://localhost:5173`

## Running Tests & Builds

```bash
npm test
npm run build
```

## Project Structure

- `dcs-hook/` — Pure Lua server-side hook (`dcs-moving-map-hook.lua` + config) dropped into DCS `Saved Games\<Server>\Scripts\Hooks\`
- `server/` — Node 24 + TypeScript backend (UDP ingest/commands, `node:sqlite` DB, Windows process manager, scheduler, backups, mission browser, log tailer, `discord.js` bot, setup wizard API)
- `web/` — React + TypeScript + MapLibre GL JS + Tailwind CSS frontend (`MAP`, `STATS`, `ADMIN`, `SETUP`)
- `deploy/` — Windows Server 2025 PowerShell setup & service scripts, Caddyfile, and configuration examples
