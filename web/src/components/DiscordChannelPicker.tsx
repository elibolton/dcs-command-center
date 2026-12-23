export type DiscordChannelList = { ready: boolean; channels: Array<{ id: string; name: string; category?: string }> } | null;

/** Picks one of the Discord server's text channels for a per-server setting */
export function DiscordChannelPicker(props: {
  label: string;
  title: string;
  offLabel: string;
  value?: string;
  channels: DiscordChannelList;
  onChange: (channelId: string) => void;
}) {
  const { label, title, offLabel, value, channels, onChange } = props;
  return (
    <label className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-300" title={title}>
      <span>{label}</span>
      <select
        value={value ?? ''}
        disabled={!channels?.ready && !value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[60%] rounded-md bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 ring-1 ring-slate-700 disabled:opacity-50"
      >
        <option value="">{channels?.ready === false ? `${offLabel} (Discord bot not connected)` : offLabel}</option>
        {value && !channels?.channels.some((c) => c.id === value) && <option value={value}>Channel {value}</option>}
        {channels?.channels.map((c) => (
          <option key={c.id} value={c.id}>
            #{c.name}
            {c.category ? ` (${c.category})` : ''}
          </option>
        ))}
      </select>
    </label>
  );
}
