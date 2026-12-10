# Installing the DCS Moving Map Hook on Windows Server 2025

This hook runs **100% server-side** using DCS's built-in Server Hook API and LuaSocket:
- No edits to `MissionScripting.lua` (DCS updates will not break it)
- No edits to `.miz` mission files
- Works with `allow_object_export = false`
- Supports multiple DCS Dedicated Server instances on the same Windows Server 2025 host

---

## Step 1: Copy Hook Files into Each DCS Server Profile

For each DCS Dedicated Server instance you run (e.g., `DCS.server1`, `DCS.server2`), locate its Saved Games Hooks folder:

```powershell
C:\Users\<YourServerUser>\Saved Games\<DCS_Server_Profile>\Scripts\Hooks\
```

*(Create the `Scripts\Hooks\` folder if it does not already exist.)*

Copy **both** files into that folder:
1. `dcs-moving-map-hook.lua`
2. `dcs-moving-map-config.lua`

---

## Step 2: Edit `dcs-moving-map-config.lua`

Open `dcs-moving-map-config.lua` in Notepad and set:

```lua
return {
    enabled    = true,
    serverId   = "syria-pve",          -- Unique ID per server instance
    serverName = "Syria PvE Ops",      -- Shown in the web map dropdown
    host       = "127.0.0.1",          -- Relay backend IP (or LAN / Tailscale IP)
    port       = 41234,                -- Must match UDP_PORT on the relay backend
    commandHost = "127.0.0.1",         -- Where this hook listens for admin commands
    commandPort = 41235,               -- Unique per server: 41235, 41236, ...
    token      = "your-secret-token",  -- Must match INGEST_TOKEN on the relay backend
    airInterval      = 1.0,
    weaponInterval   = 0.5,
    groundInterval   = 5.0,
    metaInterval     = 2.0,
    staticInterval   = 10.0,
    footholdInterval = 4.0,
    eventInterval    = 0.5,
    detectInterval   = 5.0,            -- What each side's sensors detect (optional; default 5)
    drawingInterval  = 60.0,           -- Mission drawings and wind grid (optional; default 60)
    batchSize        = 20,
    debug            = false,
}
```

If you run 2 or 3 DCS servers on the same Windows Server 2025 machine, point them all at the **same** `host` and `port` (`41234`), and simply give each one a unique `serverId` and `serverName`.

---

## Step 3: Start the Relay & Web Viewer

On the host running this Node.js app (either directly on Windows Server 2025 or on another machine/VPS):

```powershell
# Build once
npm install
npm run build

# Run in live production mode (serves both Web UI on :8080 and UDP ingest on :41234)
$env:PORT="8080"
$env:UDP_PORT="41234"
$env:INGEST_TOKEN="your-secret-token"
$env:MOCK_DCS="false"
npm start
```

---

## Step 4: Windows Server 2025 Firewall Rules

Open **PowerShell as Administrator** on Windows Server 2025:

1. **Allow viewers to reach the Web Map UI (TCP 8080)** *(or put behind Caddy/Nginx/Cloudflare Tunnel for HTTPS)*:
   ```powershell
   New-NetFirewallRule -DisplayName "DCS Moving Map Web UI" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
   ```
2. **Only if DCS runs on a different machine than the Node.js relay**, allow UDP 41234 from that machine only (replace the address), and set `INGEST_TOKEN`: without a token the relay only listens on 127.0.0.1:
   ```powershell
   New-NetFirewallRule -DisplayName "DCS Moving Map UDP Ingest" -Direction Inbound -Protocol UDP -LocalPort 41234 -RemoteAddress 192.168.1.50 -Action Allow
   ```

---

## Step 5: Restart DCS Dedicated Server & Verify

1. Restart your DCS Dedicated Server instance.
2. Open `Saved Games\<DCS_Server_Profile>\Logs\dcs.log` and confirm you see:
   ```text
   [DCSMovingMap] Loaded config from ...
   [DCSMovingMap] UDP telemetry ready -> 127.0.0.1:41234
   [DCSMovingMap] Hook registered for serverId=...
   ```
3. Open `http://<your-server-ip>:8080` in your browser — your server will appear live in the top server switcher as soon as a mission is running!
