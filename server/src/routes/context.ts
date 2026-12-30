import type http from 'node:http';
import type { BackupManager } from '../backupManager.js';
import type { DcsCommandBridge } from '../commandBridge.js';
import type { CommandDatabase } from '../database.js';
import type { DcsDiscordBot } from '../discordBot.js';
import type { FootholdStatsReader } from '../footholdStats.js';
import type { HookUpdater } from '../hookUpdater.js';
import type { AppUpdater } from '../appUpdate.js';
import type { DcsLogTailer } from '../logTailer.js';
import type { MissionManager } from '../missionManager.js';
import type { ModerationEngine } from '../moderationEngine.js';
import type { ReplayRecorder } from '../replay.js';
import type { ServerScheduler } from '../scheduler.js';
import type { SlotAccessManager } from '../slotAccess.js';
import type { ServerMessenger } from '../serverMessages.js';
import type { MissionEditor } from '../missionEdit.js';
import type { MissionTools } from '../missionTools.js';
import type { MissionVoteManager } from '../missionVotes.js';
import type { RealWeatherService } from '../realWeather.js';
import type { ModManager } from '../modManager.js';
import type { DcsServerManager } from '../serverManager.js';
import type { UdpIngestServer } from '../udpIngest.js';
import type { WorldStateManager } from '../worldState.js';
import type { WsBroadcastHub } from '../wsHub.js';

/** The services route modules work with. Built once in index.ts; members are read per request. */
export interface RouteContext {
  state: WorldStateManager;
  recorder: ReplayRecorder;
  db: CommandDatabase;
  commandBridge: DcsCommandBridge;
  serverManager: DcsServerManager;
  footholdStats: FootholdStatsReader;
  scheduler: ServerScheduler;
  missionManager: MissionManager;
  backupManager: BackupManager;
  logTailer: DcsLogTailer;
  moderation: ModerationEngine;
  udpIngest: UdpIngestServer;
  hookUpdater: HookUpdater;
  appUpdater: AppUpdater;
  slotAccess: SlotAccessManager;
  serverMessenger: ServerMessenger;
  missionEditor: MissionEditor;
  missionTools: MissionTools;
  playlist?: import('../playlist.js').Playlist;
  missionVotes: MissionVoteManager;
  realWeather: RealWeatherService;
  modManager: ModManager;
  /** Pushes the saved chat filter to every server's hook */
  syncChatFilter(): void;
  readonly discordBot: DcsDiscordBot;
  readonly wsHub: WsBroadcastHub;
  enableMock: boolean;
  udpPort: number;
  isAdminAuthorized(req: http.IncomingMessage): boolean;
  hashToken(token: string): string;
}

/** A route module returns this when the request isn't one of its routes. */
export const NOT_HANDLED = Symbol('not handled');
export type RouteResult = Promise<void | typeof NOT_HANDLED>;
