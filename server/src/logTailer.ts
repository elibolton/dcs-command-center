import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LogLineEntry, ManagedServerConfig } from './types.js';

function classifyLine(line: string): LogLineEntry['level'] {
  if (/\bERROR\b|\bCRASH\b|stack traceback/i.test(line)) return 'ERROR';
  if (/\bWARNING\b|\bWARN\b/i.test(line)) return 'WARN';
  if (/SCRIPTING|ZoneCommander|DCSMovingMap|Foothold/i.test(line)) return 'SCRIPTING';
  return 'INFO';
}

export class DcsLogTailer {
  constructor(private readonly getConfigs: () => ManagedServerConfig[]) {}

  private resolveLogPath(cfg: ManagedServerConfig): string | null {
    if (cfg.savedGamesPath) {
      const p = path.join(cfg.savedGamesPath, 'Logs', 'dcs.log');
      if (fs.existsSync(p)) return p;
    }
    if (cfg.savedGamesName) {
      const p = path.join(os.homedir(), 'Saved Games', cfg.savedGamesName, 'Logs', 'dcs.log');
      if (fs.existsSync(p)) return p;
    }
    return null;
  }

  public getTail(serverId: string, maxLines = 150): { source: string; lines: LogLineEntry[] } {
    const cfg = this.getConfigs().find((c) => c.serverId === serverId);
    if (cfg && !cfg.simulated) {
      const logPath = this.resolveLogPath(cfg);
      if (logPath) {
        const stat = fs.statSync(logPath);
        const readBytes = Math.min(stat.size, 96 * 1024); // read last 96 KB efficiently
        const fd = fs.openSync(logPath, 'r');
        const buf = Buffer.alloc(readBytes);
        try {
          fs.readSync(fd, buf, 0, readBytes, stat.size - readBytes);
        } finally {
          fs.closeSync(fd);
        }
        const rawLines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
        const sliced = rawLines.slice(-maxLines);
        return {
          source: logPath,
          lines: sliced.map((text, idx) => ({
            lineNo: idx + 1,
            level: classifyLine(text),
            text,
          })),
        };
      }
    }

    // Simulated realistic DCS + Leka's Foothold log output in mock mode
    const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
    const mockLines = [
      `${ts} INFO    APP (Main): DCS Dedicated Server running (${serverId})`,
      `${ts} INFO    NET (Main): [DCSMovingMap] UDP telemetry ready -> 127.0.0.1:41234`,
      `${ts} INFO    NET (Main): [DCSMovingMap] UDP command receiver listening on 127.0.0.1:${cfg?.commandPort ?? 41235}`,
      `${ts} INFO    SCRIPTING (Main): [ZoneCommander] Loaded Foothold persistence state (11 zones, 15 connections)`,
      `${ts} INFO    SCRIPTING (Main): [Foothold] Blue Bank: 6420 cr | Red Bank: 2950 cr | Active JTAC: jtacDrone1 (1688)`,
      `${ts} WARNING SCRIPTING (Main): [ZoneCommander] Tarinkot garrison down to 1 active defender (ZSU-23-4 Shilka)`,
      `${ts} WARNING AI (Main): Ground group "Kandahar Supply Convoy" stalled at bridge waypoint (0.0 kt)`,
      `${ts} INFO    SCRIPTING (Main): [CSAR] Downed pilot "Hawg 3-2" beacon active on 251.5 MHz / ADF 385 kHz`,
      `${ts} INFO    NET (Main): Player "Ghost" connected (ucid=ucid-ghost-001, slot=F-16C_50)`,
      `${ts} ERROR   SCRIPTING (Main): [Example] Sample error line for log filter verification (simulated)`,
    ];

    return {
      source: cfg?.simulated ? `Simulated dcs.log (${serverId})` : 'dcs.log not found yet',
      lines: mockLines.map((text, idx) => ({
        lineNo: idx + 1,
        level: classifyLine(text),
        text,
      })),
    };
  }
}
