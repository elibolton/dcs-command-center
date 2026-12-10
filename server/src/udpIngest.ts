import dgram from 'node:dgram';
import { UdpBasePacket } from './types.js';
import { WorldStateManager } from './worldState.js';

export interface UdpIngestOptions {
  port: number;
  host?: string;
  token?: string;
}

export class UdpIngestServer {
  private socket: dgram.Socket;
  private packetCount = 0;
  private droppedAuth = 0;
  private droppedMalformed = 0;

  constructor(
    private readonly state: WorldStateManager,
    private readonly options: UdpIngestOptions
  ) {
    this.socket = dgram.createSocket('udp4');
  }

  public setToken(token?: string): void {
    this.options.token = token || undefined;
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
      parsed = JSON.parse(buf.toString('utf8')) as UdpBasePacket;
    } catch {
      this.droppedMalformed++;
      return false;
    }

    if (this.options.token && parsed.token !== this.options.token) {
      this.droppedAuth++;
      return false;
    }

    this.packetCount++;
    this.state.ingestPacket(parsed, false);
    return true;
  }

  public getStats() {
    return {
      packetCount: this.packetCount,
      droppedAuth: this.droppedAuth,
      droppedMalformed: this.droppedMalformed,
    };
  }

  public close(): Promise<void> {
    return new Promise((resolve) => {
      this.socket.close(() => resolve());
    });
  }
}
