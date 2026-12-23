import {
  MessageSquare,
  Send,
} from 'lucide-react';
import type { ChatMessage } from '../types';

interface ChatBridgePanelProps {
  chat: ChatMessage[];
  chatPrefix: string;
  input: string;
  onInputChange: (v: string) => void;
  /** Also show the message as an on-screen banner */
  broadcast: boolean;
  onBroadcastChange: (v: boolean) => void;
  onSend: () => void;
}

/** Recent chat from DCS, Discord and this console, and a box to answer in game. */
export function ChatBridgePanel(props: ChatBridgePanelProps) {
  const { chat, chatPrefix, input, onInputChange, broadcast, onBroadcastChange, onSend } = props;
  return (
    <div className="flex h-[280px] flex-col rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 border-b border-slate-800 bg-slate-950/60 px-3 py-2 text-xs font-bold uppercase tracking-wider text-slate-200">
        <span className="flex items-center gap-1.5">
          <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
          Live DCS ↔ Discord Chat Bridge
        </span>
        <span className="font-mono text-[11px] text-slate-500">
          In-game cmds: {chatPrefix}911 · {chatPrefix}linkme · {chatPrefix}forgive · {chatPrefix}help
        </span>
      </div>
      <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
        {chat.map((c) => (
          <div key={c.id} className="text-xs leading-relaxed">
            <span className="mr-1.5 font-mono text-[11px] text-slate-500">
              {new Date(c.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
            <span
              className={`mr-1.5 rounded px-1 py-0.5 font-mono text-[11px] font-bold uppercase ${
                c.source === 'discord'
                  ? 'bg-indigo-500/20 text-indigo-300'
                  : c.source === 'web'
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-sky-500/20 text-sky-300'
              }`}
            >
              {c.source}
            </span>
            <strong className="text-slate-100">{c.author}:</strong>{' '}
            <span className="text-slate-300">{c.message}</span>
          </div>
        ))}
      </div>
      <div className="border-t border-slate-800 bg-slate-950/70 p-2.5 flex items-center gap-2">
        <label className="flex shrink-0 items-center gap-1 text-[11px] text-slate-400 cursor-pointer">
          <input
            type="checkbox"
            checked={broadcast}
            onChange={(e) => onBroadcastChange(e.target.checked)}
            className="accent-amber-400"
          />
          Banner
        </label>
        <input
          type="text"
          value={input}
          onChange={(e) => onInputChange(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onSend()}
          placeholder="Send message into DCS in-game chat..."
          className="min-w-0 flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
        />
        <button
          onClick={() => onSend()}
          className="flex items-center gap-1 rounded bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
        >
          <Send className="h-3.5 w-3.5" /> Send
        </button>
      </div>
    </div>
  );
}
