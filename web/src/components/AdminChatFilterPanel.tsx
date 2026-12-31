import { useCallback, useEffect, useState } from 'react';
import { MessageSquareOff } from 'lucide-react';

interface ChatFilterConfig {
  enabled: boolean;
  mode: 'censor' | 'block';
  words: string[];
  warn: string;
  kickAfter: number;
  banAfter: number;
  banHours: number;
}

interface AdminChatFilterPanelProps {
  authHeaders: () => Record<string, string>;
  onFlash: (message: string) => void;
}

/** A starting point admins can edit; add anything else your community wants kept out. */
const COMMON_WORDS = ['fuck*', 'motherfuck*', 'shit', 'shitty', 'bullshit', 'cunt*', 'bitch*', 'asshole*', 'dickhead*', 'wanker*', 'twat*'];

/** Chat filter settings: words, censor or hide, the warning, and kick/ban limits. */
export function AdminChatFilterPanel({ authHeaders, onFlash }: AdminChatFilterPanelProps) {
  const [cfg, setCfg] = useState<ChatFilterConfig | null>(null);
  const [wordsText, setWordsText] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const apply = (c: ChatFilterConfig) => {
    setCfg(c);
    setWordsText(c.words.join('\n'));
    setSaved(JSON.stringify({ ...c, wordsText: c.words.join('\n') }));
  };

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/chat-filter', { headers: authHeaders() }).catch(() => null);
    if (res?.ok) apply(((await res.json()) as { config: ChatFilterConfig }).config);
  }, [authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!cfg) return null;
  const dirty = JSON.stringify({ ...cfg, wordsText }) !== saved;
  const set = (patch: Partial<ChatFilterConfig>) => setCfg({ ...cfg, ...patch });
  const wordCount = wordsText.split(/[\n,]+/).filter((w) => w.trim()).length;

  const save = async () => {
    setError('');
    setSaving(true);
    const res = await fetch('/api/admin/chat-filter', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ ...cfg, words: wordsText }),
    }).catch(() => null);
    setSaving(false);
    const data = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; config?: ChatFilterConfig }) : {};
    if (!data.ok || !data.config) {
      setError(data.error || 'Could not save.');
      return;
    }
    apply(data.config);
    onFlash(`Chat filter ${data.config.enabled ? 'saved' : 'off'}`);
  };

  const addCommon = () => {
    const current = wordsText.split(/[\n,]+/).map((w) => w.trim().toLowerCase()).filter(Boolean);
    setWordsText(Array.from(new Set([...current, ...COMMON_WORDS])).join('\n'));
  };

  const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100';
  const num = (value: number, onChange: (n: number) => void, max: number) => (
    <input
      type="number"
      min={0}
      max={max}
      value={value}
      onChange={(e) => onChange(Math.max(0, Math.min(max, Number(e.target.value) || 0)))}
      className={`${input} w-16`}
    />
  );

  return (
    <div data-draft={dirty} inert={saving} aria-busy={saving} className="mt-4 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
      <div className="mb-1 flex items-center justify-between">
        <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-violet-300">
          <MessageSquareOff className="h-3.5 w-3.5" /> Chat filter
        </span>
        <label className="flex items-center gap-1.5 text-slate-200">
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          On
        </label>
      </div>
      <div className="mb-3 text-[11px] leading-relaxed text-slate-400">
        Checked in DCS as each message is sent, on every server, before anyone sees it. Whole words only, so
        "heck" doesn't catch "checkered"; common look-alikes like h3ck or @ for a are caught. Filtered messages
        reach Discord and the chat log starred out, and appear in the incidents list here.
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-0.5 flex items-center justify-between">
            <span className="text-[11px] text-slate-400">Words and phrases, one per line ({wordCount})</span>
            <button onClick={addCommon} className="text-[11px] text-violet-300 hover:underline">
              Add common swear words
            </button>
          </div>
          <textarea
            value={wordsText}
            onChange={(e) => setWordsText(e.target.value)}
            rows={8}
            placeholder={'noob*\nsome phrase'}
            className={`${input} w-full font-mono`}
          />
          <div className="mt-0.5 text-[11px] text-slate-500">
            End a word with * to also catch longer forms (noob* catches noobs). English letters and digits only.
          </div>
        </div>

        <div className="space-y-2.5">
          <div>
            <span className="mb-0.5 block text-[11px] text-slate-400">What happens to the message</span>
            <div className="flex flex-col gap-1 text-slate-200">
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={cfg.mode === 'censor'} onChange={() => set({ mode: 'censor' })} />
                Star out the words, send the rest
              </label>
              <label className="flex items-center gap-1.5">
                <input type="radio" checked={cfg.mode === 'block'} onChange={() => set({ mode: 'block' })} />
                Hide the whole message
              </label>
            </div>
          </div>
          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">Private warning to the player (empty: none)</span>
            <input value={cfg.warn} onChange={(e) => set({ warn: e.target.value })} maxLength={150} className={`${input} w-full`} />
          </label>
          <div className="space-y-1.5 text-slate-200">
            <div className="flex flex-wrap items-center gap-1.5">
              Kick after {num(cfg.kickAfter, (n) => set({ kickAfter: n }), 50)} filtered messages in an hour
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              Ban for {num(cfg.banHours, (n) => set({ banHours: Math.max(1, n) }), 720)} hours after{' '}
              {num(cfg.banAfter, (n) => set({ banAfter: n }), 100)} in a day
            </div>
            <div className="text-[11px] text-slate-500">0 means never. Bans made here show in the ban list above.</div>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          onClick={() => void save()}
          disabled={!dirty || saving}
          className="rounded bg-violet-500/80 px-3 py-1.5 font-bold text-white hover:bg-violet-500 disabled:opacity-40"
        >
          {saving ? 'Saving…' : dirty ? 'Save chat filter' : 'Saved'}
        </button>
        {error && <span className="text-red-300">{error}</span>}
        <span className="text-[11px] text-slate-500">
          Needs each server's map hook from this version (the console shows when a restart is due).
        </span>
      </div>
    </div>
  );
}
