import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ManagedServerStatus, PlayerInfo, ServerLiveDetails } from '../types';
import { AdminLogin } from './AdminLogin';
import { ChatBridgePanel } from './ChatBridgePanel';
import { DiscordChannelPicker } from './DiscordChannelPicker';
import { ServerCard, type ServerCardProps } from './ServerCard';

const noop = () => undefined;
const player = (id: string, name: string) => ({ id, name, coalition: 'blue', slot: 'F-16C' }) as unknown as PlayerInfo;
const server = (over: Partial<ManagedServerStatus> = {}) =>
  ({ serverId: 's1', serverName: 'Foothold Syria', state: 'running', pid: 42, startedAt: Date.now(), restarts: 0, autoStart: false, autoRestart: true, commandPort: 41235, ...over }) as ManagedServerStatus;
const details = (over: Partial<ServerLiveDetails> = {}): ServerLiveDetails => ({
  serverId: 's1', online: true, hookProtocol: 4, theatre: 'Syria', missionName: 'Foothold', missionTime: 60, startTime: 28800, paused: false,
  playerCount: 0, unitCount: 3, airCount: 1, groundCount: 2, weaponCount: 0, lastSeen: 0, players: [], settings: null, ...over,
});
const card = (over: Partial<ServerCardProps> = {}) =>
  renderToStaticMarkup(
    <ServerCard
      server={server()}
      otherServers={[]}
      details={details()}
      external={false}
      activeDrawer={null}
      onToggleDrawer={noop}
      discordChannels={null}
      authHeaders={() => ({})}
      onCpuSaved={noop}
      onAction={noop}
      onSchedule={noop}
      onQueueRestart={noop}
      onModerate={noop}
      {...over}
    />
  );

describe('ServerCard', () => {
  it('offers the controls that fit the state', () => {
    expect(card()).toContain('Stop DCS_server.exe');
    const stopped = card({ server: server({ state: 'stopped' }) });
    expect(stopped).toContain('Start DCS_server.exe');
    expect(stopped).not.toContain('Stop DCS_server.exe');
    expect(card({ server: server({ state: 'updating' }) })).not.toMatch(/(Start|Stop) DCS_server.exe/);
  });

  it('leaves starting, stopping and schedules to DCSServerBot when that runs the servers', () => {
    const sched = { restartIntervalHours: 4, waitUntilEmpty: true } as ServerCardProps['sched'];
    expect(card({ sched })).toContain('Auto-Restart Every');
    const html = card({ sched, external: true });
    expect(html).toContain('in DCSServerBot');
    expect(html).not.toMatch(/(Start|Stop) DCS_server.exe|Auto-Restart Every|Auto-Start on Boot/);
  });

  it('calls a server DCS paused because nobody is on idle, not paused', () => {
    expect(card({ details: details({ paused: true }) })).toContain('Idle');
    expect(card({ details: details({ paused: true, playerCount: 1 }) })).toContain('Paused');
  });

  it('says when a restart is needed to load a newer hook', () => {
    expect(card()).not.toContain('new map hook');
    expect(card({ details: details({ hookProtocol: 3 }) })).toContain('Protocol 4 adds');
    expect(card({ details: details({ hookProtocol: 4 }) })).not.toContain('older map hook');
    expect(card({ details: details({ hookProtocol: 2 }) })).toContain('Commands require protocol 3');
    expect(card({ details: details({ hookProtocol: undefined }) })).toContain('Commands require protocol 3');
    expect(card({ server: server({ hookRestartNeeded: true, hookFile: { state: 'current' } }) })).toContain('Restart this server to load it');
  });

  it('lists players only in the open drawer, and renders before the first poll', () => {
    const withPlayer = details({ players: [player('2', 'Viper <1>')] });
    expect(card({ details: withPlayer })).not.toContain('Viper');
    expect(card({ details: withPlayer, activeDrawer: 'players' })).toContain('Viper &lt;1&gt;');
    expect(card({ details: undefined })).toContain('Waiting for telemetry');
  });
});

describe('AdminLogin', () => {
  const login = (setupCodeRequired: boolean, error = '') =>
    renderToStaticMarkup(<AdminLogin setupCodeRequired={setupCodeRequired} password="" onPasswordChange={noop} error={error} onSubmit={noop} />);
  it('asks for the setup code on a first run, the password after that, and shows errors', () => {
    expect(login(true)).toContain('setup-code.txt');
    expect(login(false)).toContain('ADMIN_PASSWORD');
    expect(login(false, 'Invalid admin password')).toContain('Invalid admin password');
  });
});

describe('ChatBridgePanel and DiscordChannelPicker', () => {
  it('shows chat as text, never as HTML, with the right command prefix', () => {
    const html = renderToStaticMarkup(
      <ChatBridgePanel
        chat={[{ id: 1, ts: 0, serverId: 's1', source: 'dcs', author: 'Viper', coalition: 'blue', message: '<img src=x>' }]}
        chatPrefix="!" input="" onInputChange={noop} broadcast={false} onBroadcastChange={noop} onSend={noop}
      />
    );
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).toContain('!911');
  });

  it("keeps showing a saved channel the bot can't list right now", () => {
    const html = renderToStaticMarkup(
      <DiscordChannelPicker label="Chat" title="" offLabel="Off" value="123" channels={{ ready: false, channels: [] }} onChange={noop} />
    );
    expect(html).toContain('Channel 123');
    expect(html).toContain('bot not connected');
  });
});

it('distinguishes a hidden garrison from a known empty one', async () => {
  const { ZoneStrikeBrief } = await import('./ZoneStrikeBrief');
  const render = (defenderVisibility?: 'hidden' | 'detected') => renderToStaticMarkup(
    <ZoneStrikeBrief zone={{ name: 'Test', lat: 42, lon: 42, side: 'red', altM: 10, defenderVisibility,
      defenders: { total: 0, sam: 0, infantry: 0, armor: 0, air: 0, unitIds: [] } } as never}
      units={new Map()} onSelectUnit={() => {}} onClose={() => {}} />
  );
  expect(render('hidden')).toContain('Hidden by fog of war');
  expect(render('hidden')).not.toContain('SAM');
  expect(render('detected')).toContain('Detected defenders (0)');
  expect(render()).toContain('Garrison defenders (0)');
});
