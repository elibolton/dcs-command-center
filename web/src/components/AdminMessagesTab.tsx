import { useCallback, useEffect, useState } from 'react';
import { Megaphone, Plus, Send, Trash2, UserPlus } from 'lucide-react';

interface WelcomeConfig {
  enabled: boolean;
  text: string;
  firstVisitText: string;
  serverIds: string[];
}

interface Announcement {
  id: string;
  text: string;
  everyMinutes: number;
  onScreen: boolean;
  serverIds: string[];
  enabled: boolean;
}

interface MessagesConfig {
  welcome: WelcomeConfig;
  announcements: Announcement[];
}

interface AdminMessagesTabProps {
  servers: Array<{ serverId: string; serverName: string }>;
  authHeaders: () => Record<string, string>;
  onFlash: (message: string) => void;
}

const INTERVALS = [10, 15, 20, 30, 45, 60, 90, 120, 180];

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Welcome message for joining players and repeating announcements. Saved together. */
export function AdminMessagesTab({ servers, authHeaders, onFlash }: AdminMessagesTabProps) {
  const [config, setConfig] = useState<MessagesConfig | null>(null);
  const [saved, setSaved] = useState('');
  const [maxAnnouncements, setMaxAnnouncements] = useState(10);
  const [prefix, setPrefix] = useState('-');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/server-messages', { headers: authHeaders() }).catch(() => null);
    if (!res?.ok) return;
    const data = (await res.json()) as { config: MessagesConfig; maxAnnouncements: number; chatPrefix: string };
    setConfig(data.config);
    setSaved(JSON.stringify(data.config));
    setMaxAnnouncements(data.maxAnnouncements);
    setPrefix(data.chatPrefix || '-');
  }, [authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!config) return <div className="py-6 text-center text-xs text-slate-500">Loading…</div>;

  const dirty = JSON.stringify(config) !== saved;
  const welcome = config.welcome;
  const setWelcome = (patch: Partial<WelcomeConfig>) => setConfig({ ...config, welcome: { ...welcome, ...patch } });
  const setAnnouncement = (i: number, patch: Partial<Announcement>) =>
    setConfig({
      ...config,
      announcements: config.announcements.map((a, j) => (j === i ? { ...a, ...patch } : a)),
    });

  const save = async () => {
    setError('');
    setSaving(true);
    const res = await fetch('/api/admin/server-messages', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(config),
    }).catch(() => null);
    setSaving(false);
    const data = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; config?: MessagesConfig }) : {};
    if (!data.ok || !data.config) {
      setError(data.error || 'Could not save.');
      return;
    }
    setConfig(data.config);
    setSaved(JSON.stringify(data.config));
    onFlash('Messages saved');
  };

  const sendNow = async (a: Announcement) => {
    const targets = a.serverIds.length ? a.serverIds : servers.map((s) => s.serverId);
    let sent = 0;
    for (const serverId of targets) {
      const res = await fetch('/api/admin/server-messages/announce', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ serverId, text: a.text, onScreen: a.onScreen }),
      }).catch(() => null);
      if (res?.ok) sent++;
    }
    onFlash(sent ? `Sent to ${sent} server${sent === 1 ? '' : 's'}` : 'Nothing sent');
  };

  const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100';
  const serverPicker = (selected: string[], onChange: (ids: string[]) => void) =>
    servers.length > 1 && (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-slate-400">Servers (none ticked: all)</span>
        {servers.map((s) => (
          <label key={s.serverId} className="flex items-center gap-1 rounded bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-200">
            <input type="checkbox" checked={selected.includes(s.serverId)} onChange={() => onChange(toggle(selected, s.serverId))} />
            {s.serverName}
          </label>
        ))}
      </div>
    );

  return (
    <div data-draft={dirty} inert={saving} aria-busy={saving} className="space-y-4">
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
        In any message you can use <span className="font-mono text-slate-200">{'{name}'}</span> (the player, welcome only),{' '}
        <span className="font-mono text-slate-200">{'{server}'}</span>, <span className="font-mono text-slate-200">{'{mission}'}</span>,{' '}
        <span className="font-mono text-slate-200">{'{players}'}</span> and <span className="font-mono text-slate-200">{'{prefix}'}</span> (the
        chat command prefix, now <span className="font-mono text-slate-200">{prefix}</span>). Each line is a separate chat line; up to 6 are sent.
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Welcome */}
        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-emerald-300">
              <UserPlus className="h-3.5 w-3.5" /> Welcome message
            </span>
            <label className="flex items-center gap-1.5 text-slate-200">
              <input type="checkbox" checked={welcome.enabled} onChange={(e) => setWelcome({ enabled: e.target.checked })} />
              On
            </label>
          </div>
          <div className="text-[11px] text-slate-400">
            Sent privately in chat when a player has finished loading and is picking a slot. Not repeated if they
            rejoin within 30 minutes.
          </div>
          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">Message</span>
            <textarea
              value={welcome.text}
              onChange={(e) => setWelcome({ text: e.target.value })}
              rows={4}
              placeholder={`Welcome to {server}, {name}!\nSRS: 251 AM blue, 124 AM red\nType ${prefix}help for commands`}
              className={`${input} w-full`}
            />
          </label>
          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">First visit (optional, sent instead to new pilots)</span>
            <textarea
              value={welcome.firstVisitText}
              onChange={(e) => setWelcome({ firstVisitText: e.target.value })}
              rows={3}
              placeholder={'First time here, {name}? Read the briefing in the mission info.'}
              className={`${input} w-full`}
            />
          </label>
          {serverPicker(welcome.serverIds, (ids) => setWelcome({ serverIds: ids }))}
          {!welcome.enabled && (welcome.text.trim() || welcome.firstVisitText.trim()) && (
            <div className="rounded border border-amber-500/30 bg-amber-950/30 px-2 py-1 text-[11px] text-amber-200">
              The welcome is off: tick On to send it.
            </div>
          )}
        </div>

        {/* Announcements */}
        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-sky-300">
              <Megaphone className="h-3.5 w-3.5" /> Announcements ({config.announcements.length})
            </span>
            <button
              onClick={() =>
                setConfig({
                  ...config,
                  announcements: [
                    ...config.announcements,
                    { id: '', text: '', everyMinutes: 30, onScreen: false, serverIds: [], enabled: true },
                  ],
                })
              }
              disabled={config.announcements.length >= maxAnnouncements}
              className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-200 disabled:opacity-40"
            >
              <Plus className="h-3 w-3" /> Add
            </button>
          </div>
          <div className="text-[11px] text-slate-400">
            Sent to everyone on a server, on a timer, only while someone is playing there.
          </div>
          {config.announcements.map((a, i) => (
            <div key={a.id || `new-${i}`} className={`space-y-1.5 rounded border p-2 ${a.enabled ? 'border-sky-500/25 bg-sky-950/20' : 'border-slate-800 opacity-70'}`}>
              <textarea
                value={a.text}
                onChange={(e) => setAnnouncement(i, { text: e.target.value })}
                rows={2}
                placeholder="e.g. Join our Discord: discord.gg/..."
                className={`${input} w-full`}
              />
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-[11px] text-slate-300">
                  Every
                  <select
                    value={a.everyMinutes}
                    onChange={(e) => setAnnouncement(i, { everyMinutes: Number(e.target.value) })}
                    className={input}
                  >
                    {Array.from(new Set([...INTERVALS, a.everyMinutes])).sort((x, y) => x - y).map((m) => (
                      <option key={m} value={m}>
                        {m < 60 ? `${m} min` : `${m / 60} h`}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1 text-[11px] text-slate-300">
                  <input type="checkbox" checked={a.onScreen} onChange={(e) => setAnnouncement(i, { onScreen: e.target.checked })} />
                  Also on screen
                </label>
                <label className="flex items-center gap-1 text-[11px] text-slate-300">
                  <input type="checkbox" checked={a.enabled} onChange={(e) => setAnnouncement(i, { enabled: e.target.checked })} />
                  On
                </label>
                <span className="flex-1" />
                <button
                  onClick={() => void sendNow(a)}
                  disabled={!a.text.trim()}
                  className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 disabled:opacity-40"
                  title="Send now (doesn't save)"
                >
                  <Send className="h-3 w-3" /> Send now
                </button>
                <button
                  onClick={() => setConfig({ ...config, announcements: config.announcements.filter((_, j) => j !== i) })}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-300"
                  title="Remove" aria-label="Remove announcement"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {serverPicker(a.serverIds, (ids) => setAnnouncement(i, { serverIds: ids }))}
            </div>
          ))}
          {config.announcements.length === 0 && (
            <div className="rounded border border-dashed border-slate-800 py-3 text-center text-[11px] text-slate-500">
              No announcements.
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="rounded bg-sky-500/80 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
        >
          {saving ? 'Saving…' : dirty ? 'Save messages' : 'Saved'}
        </button>
        {dirty && (
          <button onClick={() => setConfig(JSON.parse(saved) as MessagesConfig)} className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200">
            Undo changes
          </button>
        )}
        {error && <span className="text-xs text-red-300">{error}</span>}
        <span className="text-[11px] text-slate-500">
          The welcome needs each server's map hook from this version (the console shows when a restart is due).
        </span>
      </div>
    </div>
  );
}
