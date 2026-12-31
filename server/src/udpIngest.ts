import { ingestToken, ingestHost } from './ingestToken.js';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { UdpBasePacket } from './types.js';
import { WorldStateManager } from './worldState.js';

export interface UdpIngestOptions {
  port: number;
  host?: string;
  token?: string;
}

function tokenMatches(received: unknown, expected: string): boolean {
  if (typeof received !== 'string') return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class UdpIngestServer {
  private socket: dgram.Socket;
  private packetCount = 0;
  private droppedAuth = 0;
  private droppedMalformed = 0;
  private droppedErrors = 0;
  private lastErrorLogAt = 0;

  constructor(
    private readonly state: WorldStateManager,
    private readonly options: UdpIngestOptions
  ) {
    options.token = ingestToken(options.token);
    options.host = ingestHost(options.token, options.host);
    // A ground-unit snapshot on a big Foothold map is ~100 datagrams in one burst; the OS default
    // receive buffer (small on Windows) drops some, and one lost part discards the whole batch.
    this.socket = dgram.createSocket({ type: 'udp4', recvBufferSize: 4 * 1024 * 1024 });
  }

  public setToken(token?: string): void {
    const next = ingestToken(token);
    if (!next && this.options.host !== '127.0.0.1') throw new Error('Restart on loopback before disabling INGEST_TOKEN.');
    this.options.token = next;
  }

  public start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.socket.on('error', (err) => {
        console.error('[UDP Ingest] Socket error:', err);
        reject(err);
      });

      this.socket.on('message', (msg) => {
        this.handleRawMessage(msg);
      });

      this.socket.bind(this.options.port, this.options.host ?? '0.0.0.0', () => {
        const addr = this.socket.address();
        console.log(`[UDP Ingest] Listening on ${addr.address}:${addr.port}`);
        resolve();
      });
    });
  }

  public handleRawMessage(buf: Buffer): boolean {
    let parsed: UdpBasePacket;
    try {
      const raw: unknown = JSON.parse(buf.toString('utf8'));
      // `null`, numbers, strings and arrays are valid JSON but not packets (a bare `null` used to crash the process)
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        this.droppedMalformed++;
        return false;
      }
      parsed = raw as UdpBasePacket;
    } catch {
      this.droppedMalformed++;
      return false;
    }

    if (this.options.token && !tokenMatches(parsed.token, this.options.token)) {
      if (++this.droppedAuth === 1) {
        console.warn('[UDP] Token mismatch. Match the hook token to INGEST_TOKEN and restart DCS.');
      }
      return false;
    }

    this.packetCount++;
    try {
      this.state.ingestPacket(parsed, false);
    } catch (err) {
      // A bad packet or a failing hook (SQLite, Discord) must never take down the Command Center
      this.droppedErrors++;
      const now = Date.now();
      if (now - this.lastErrorLogAt > 10_000) {
        this.lastErrorLogAt = now;
        console.error('[UDP Ingest] Error processing packet:', err);
      }
      return false;
    }
    return true;
  }

  public getStats() {
    return {
      packetCount: this.packetCount,
      droppedAuth: this.droppedAuth,
      droppedMalformed: this.droppedMalformed,
      droppedErrors: this.droppedErrors,
    };
  }

  public close(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.close(() => resolve());
    });
  }
}
