# Contributing

Bug reports, fixes and ideas are welcome. For anything bigger than a small fix, open an issue first so
we can agree on the approach.

## Running it locally

You need Node.js 24 or later. Any OS works for development.

```bash
git clone https://github.com/elibolton/dcs-command-center.git
cd dcs-command-center
npm install
npm run dev
```

This starts the Command Center with three simulated DCS servers on port 8080, and the web app with live
reload at http://localhost:5173. Admin sign-in is open in this mode.

`npm run dev:live` does the same without the simulator, for testing against a real DCS server's hook.

## Tests

```bash
npm test          # server and web tests
npm run build     # type-checks and builds both
lua5.1 dcs-hook/test/hook_test.lua dcs-hook/dcs-moving-map-hook.lua   # the hook, if you have Lua 5.1
```

CI runs all three on every push and pull request, on Linux and Windows.

## Layout

| Folder | What's in it |
| :--- | :--- |
| `dcs-hook/` | The Lua hook and its config, and its tests. The collector is inside the hook, as `MISSION_COLLECTOR_LUA`. |
| `server/` | The Command Center: TypeScript on Node 24. UDP in and out, live state, replay, SQLite, process management, scheduler, backups, updates, Discord bot, Setup. |
| `web/` | React, MapLibre GL and Tailwind: the map, stats, admin console and Setup. |
| `deploy/` | Windows install and update scripts, the Caddy config and example settings files. |
| `docs/` | These docs. |

## Rules for the hook

The hook runs inside DCS servers people play on, so it has stricter rules than the rest:

- Everything it does in a frame stays inside `pcall`. Nothing may block.
- The collector (the code that runs in the mission) is plain Lua 5.1, with no `io`, `os`, `lfs` or
  `require`, and it only reads mission state.
- Never call `net.dostring_in("server", ...)`. It crashes DCS 2.9.
- If you change the packet format, raise `PROTOCOL_VERSION` and keep the Command Center accepting the
  older version. Servers run the old hook until their next restart.

And for the Command Center as a whole: it must never write to campaign saves, `.miz` files,
`serverSettings.lua` or other tools' hooks. [docs/safety.md](docs/safety.md) is a promise to server
owners; changes that break it won't be merged.

## Pull requests

- Keep each one to a single change, with tests where it makes sense.
- `npm test` and `npm run build` must pass.
- If it changes what users see or do, update the docs in the same pull request.
