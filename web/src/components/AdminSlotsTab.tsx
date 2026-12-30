import { adminMutation } from '../adminMutation';
import { useCallback, useEffect, useState } from 'react';
import { Lock, Pencil, Trash2 } from 'lucide-react';
import type { PlayerInfo } from '../types';

export interface SlotRule {
  id: number;
  name: string;
  field: 'group' | 'unit' | 'type';
  pattern: string;
  serverIds: string[];
  roleIds: string[];
  credits?: number;
  ucids: string[];
  message: string;
  enabled: boolean;
  createdAt: number;
}

interface DiscordRole {
  id: string;
  name: string;
  color: string;
}

interface SlotRulesResponse {
  sides?:{id:string;policy?:{red:string;blue:string;hours:number};supported:boolean}[];
  rules: SlotRule[];
  allowedCounts: Record<string, number>;
  roles: DiscordRole[] | null;
  discord: { configured: boolean; ready: boolean } | null;
  maxRules: number;
  linkedPilots: number;
  staleRoles?: number;
}

interface AdminSlotsTabProps {
  servers: Array<{ serverId: string; serverName: string }>;
  onlinePlayers: Array<PlayerInfo & { ucid?: string }>;
  authHeaders: () => Record<string, string>;
  onFlash: (message: string) => void;
}

const FIELD_LABELS: Record<SlotRule['field'], string> = {
  group: 'Group name contains',
  unit: 'Unit name contains',
  type: 'Aircraft type contains',
};

interface Draft {
  id: number | null;
  name: string;
  field: SlotRule['field'];
  pattern: string;
  serverIds: string[];
  roleIds: string[];
  credits?: number;
  ucidText: string;
  message: string;
  enabled: boolean;
}

const EMPTY_DRAFT: Draft = {
  id: null,
  name: '',
  field: 'group',
  pattern: '',
  serverIds: [],
  roleIds: [],
  ucidText: '',
  message: '',
  enabled: true,
};

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** Reserved slots: rules that keep aircraft slots for Discord roles or named pilots. */
export function AdminSlotsTab({ servers, onlinePlayers, authHeaders, onFlash }: AdminSlotsTabProps) {
  const [data, setData] = useState<SlotRulesResponse | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [roleIdText, setRoleIdText] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/slot-rules', { headers: authHeaders() }).catch(() => null);
    if (res?.ok) setData((await res.json()) as SlotRulesResponse);
  }, [authHeaders]);

  useEffect(() => {
    void load();
  }, [load]);

  const roles = data?.roles ?? null;
  const roleName = (id: string) => roles?.find((r) => r.id === id)?.name ?? id;
  const serverName = (id: string) => servers.find((s) => s.serverId === id)?.serverName ?? id;

  const save = async () => {
    setError('');
    setSaving(true);
    // Without a role list (bot off), role ids are typed by hand
    const roleIds = roles ? draft.roleIds : roleIdText.split(/[\s,]+/).filter(Boolean);
    const body = {
      name: draft.name,
      field: draft.field,
      pattern: draft.pattern,
      serverIds: draft.serverIds,
      roleIds,
      credits:draft.credits??0,
      ucids: draft.ucidText.split(/[\s,]+/).filter(Boolean),
      message: draft.message,
      enabled: draft.enabled,
    };
    const res = await fetch(draft.id === null ? '/api/admin/slot-rules' : `/api/admin/slot-rules/${draft.id}`, {
      method: draft.id === null ? 'POST' : 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(body),
    }).catch(() => null);
    setSaving(false);
    const result = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }) : {};
    if (!result.ok) {
      setError(result.error || 'Could not save the rule.');
      return;
    }
    onFlash(draft.id === null ? `Reserved slots: added "${draft.name}"` : `Reserved slots: saved "${draft.name}"`);
    setDraft(EMPTY_DRAFT);
    setRoleIdText('');
    void load();
  };

  const edit = (r: SlotRule) => {
    if ((draft !== EMPTY_DRAFT || roleIdText) && !window.confirm('Discard edits to the current rule?')) return;
    setError('');
    setDraft({
      id: r.id,
      name: r.name,
      field: r.field,
      pattern: r.pattern,
      serverIds: r.serverIds,
      roleIds: r.roleIds,
      credits:r.credits,
      ucidText: r.ucids.join('\n'),
      message: r.message,
      enabled: r.enabled,
    });
    setRoleIdText(r.roleIds.join(', '));
  };

  const setEnabled = async (r: SlotRule, enabled: boolean) => {
    if (!await adminMutation(`/api/admin/slot-rules/${r.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ ...r, enabled }),
    }, onFlash)) return;
    onFlash(`Reserved slots: "${r.name}" ${enabled ? 'on' : 'off'}`);
    void load();
  };

  const remove = async (r: SlotRule) => {
    if (!window.confirm(`Delete the reserved-slot rule "${r.name}"? Its slots open to everyone.`)) return;
    if (!await adminMutation(`/api/admin/slot-rules/${r.id}`, { method: 'DELETE', headers: authHeaders() }, onFlash)) return;
    if (draft.id === r.id) setDraft(EMPTY_DRAFT);
    onFlash(`Reserved slots: deleted "${r.name}"`);
    void load();
  };

  const addOnlinePilot = (ucid: string) => {
    const current = draft.ucidText.split(/[\s,]+/).filter(Boolean);
    if (!current.includes(ucid)) setDraft({ ...draft, ucidText: [...current, ucid].join('\n') });
  };

  const rules = data?.rules ?? [];
  const discordReady = Boolean(data?.discord?.ready);
  const usesRoles = (roles ? draft.roleIds.length : roleIdText.trim().length) > 0;
  const listsNobody = !draft.credits && !usesRoles && draft.ucidText.trim() === '';
  const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100';

  return (
    <div data-draft={draft !== EMPTY_DRAFT || Boolean(roleIdText)} inert={saving} aria-busy={saving} className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <details className="rounded-lg border border-slate-700 p-3 text-xs lg:col-span-2">
        <summary>Coalition membership</summary>
        <p className="my-3">Assign exactly one side role in Discord and link the pilot with /linkme. After sync, unlinked or conflicting accounts cannot take a side. The cooldown starts when a side is first granted. Role changes affect future slot requests. Require an empty server to enable. Map and replay visibility stays unchanged.</p>
        {data?.sides?.map(({id,policy,supported})=><form key={JSON.stringify([id,policy])}
          className="my-2 flex flex-wrap items-end gap-2" onSubmit={async e=>{
            e.preventDefault();
            const values=Object.fromEntries(new FormData(e.currentTarget));
            const disable=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value==='disable';
            if(prompt('Type '+id+' to '+(disable?'remove':'apply')+' coalition restrictions')!==id)return;
            setSaving(true);
            try{
              if(await adminMutation('/api/admin/coalitions',{method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},
                body:JSON.stringify({...values,serverId:id,confirm:id,hours:Number(values.hours),disable})},onFlash))await load();
            }finally{setSaving(false)}
          }}>
          <span>{serverName(id)} · {policy?'Configured':'Off'}{!supported?' · Hook support unconfirmed':''}</span>
          {(['red','blue'] as const).map(side=><label key={side} className="grid capitalize">{side}
            <select required className="ui-control" name={side} defaultValue={policy?.[side]??''}>
              <option value="">Select role</option>
              {roles?.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
            </select></label>)}
          <label className="grid">Cooldown (hours)<input className="ui-control w-24" name="hours" min={0} max={720} required type="number" defaultValue={policy?.hours??24}/></label>
          <button className="ui-control" disabled={!supported||!roles}>Apply</button>
          {policy&&<button className="ui-control" formNoValidate value="disable">Disable</button>}
        </form>)}
      </details>
      {/* Rules */}
      <div className="space-y-3">
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs leading-relaxed text-slate-300">
          <div className="mb-1 flex items-center gap-1.5 font-bold uppercase tracking-wider text-violet-300">
            <Lock className="h-3.5 w-3.5" /> Reserved slots
          </div>
          A rule keeps matching aircraft slots for the pilots it lists. Anyone else who picks one stays in the
          slot screen and gets your message in chat. Pilots are recognised by UCID, or by a Discord role once
          they have linked their DCS profile (<span className="font-mono">/linkme</span>). Nothing changes in
          the mission: the check happens when a player picks a slot.
          <div className="mt-1.5 text-[11px] text-slate-400">
            {data ? `${data.linkedPilots} pilot${data.linkedPilots === 1 ? '' : 's'} linked to Discord. ` : ''}
            {!!data?.staleRoles && discordReady && `Role checks pending for ${data.staleRoles} pilots. Cached access lasts up to 30 minutes. `}
            {data && !discordReady && 'Discord is disconnected. Verified roles expire 30 minutes after the last successful lookup. Listed UCIDs still work.'}
          </div>
        </div>

        <div className="space-y-1.5">
          {rules.map((r) => (
            <div
              key={r.id}
              className={`rounded-lg border px-3 py-2 text-xs ${
                r.enabled ? 'border-violet-500/30 bg-violet-950/20' : 'border-slate-800 bg-slate-900/50 opacity-70'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-slate-100">
                    {r.name}
                    {!r.enabled && <span className="ml-1.5 text-[11px] font-normal text-slate-400">(off)</span>}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {FIELD_LABELS[r.field]} <span className="font-mono text-slate-200">{r.pattern}</span>
                    {' · '}
                    {r.serverIds.length ? r.serverIds.map(serverName).join(', ') : 'all servers'}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {r.roleIds.length > 0 && <>Roles: {r.roleIds.map(roleName).join(', ')} · </>}
                    {r.ucids.length > 0 && <>{r.ucids.length} pilot{r.ucids.length === 1 ? '' : 's'} by UCID · </>}
                    <span className="text-violet-200">{data?.allowedCounts[r.id] ?? 0} allowed</span>
                    {!!r.credits && <span> · Also open at {r.credits} personal credits</span>}
                    {!r.credits && r.roleIds.length === 0 && r.ucids.length === 0 && (
                      <span className="text-amber-300"> · closed to everyone</span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    onClick={() => void setEnabled(r, !r.enabled)}
                    className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200"
                  >
                    {r.enabled ? 'Turn off' : 'Turn on'}
                  </button>
                  <button
                    onClick={() => edit(r)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-sky-300"
                    title="Edit" aria-label={`Edit ${r.name}`}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => void remove(r)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-300"
                    title="Delete" aria-label={`Delete ${r.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          ))}
          {data && rules.length === 0 && (
            <div className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-center text-xs text-slate-500">
              No reserved slots. Every slot is open to everyone.
            </div>
          )}
        </div>
      </div>

      {/* Add / edit */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
        <div className="mb-2 font-bold uppercase tracking-wider text-slate-200">
          {draft.id === null ? 'New rule' : `Edit "${rules.find((r) => r.id === draft.id)?.name ?? ''}"`}
        </div>
        <div className="space-y-2.5">
          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">Name</span>
            <input
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="e.g. Squadron Hornets"
              maxLength={60}
              className={`${input} w-full`}
            />
          </label>

          <div>
            <span className="mb-0.5 block text-[11px] text-slate-400">Which slots</span>
            <div className="flex flex-col gap-1.5 sm:flex-row">
              <select
                value={draft.field}
                onChange={(e) => setDraft({ ...draft, field: e.target.value as SlotRule['field'] })}
                className={input}
              >
                {(Object.keys(FIELD_LABELS) as SlotRule['field'][]).map((f) => (
                  <option key={f} value={f}>
                    {FIELD_LABELS[f]}
                  </option>
                ))}
              </select>
              <input
                value={draft.pattern}
                onChange={(e) => setDraft({ ...draft, pattern: e.target.value })}
                placeholder={draft.field === 'type' ? 'e.g. FA-18C' : 'e.g. [VIP]'}
                maxLength={60}
                className={`${input} min-w-0 flex-1 font-mono`}
              />
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Not case-sensitive. Group and unit names are the ones in the mission editor.
            </div>
          </div>

          {servers.length > 1 && (
            <div>
              <span className="mb-0.5 block text-[11px] text-slate-400">Servers (none ticked: all)</span>
              <div className="flex flex-wrap gap-1.5">
                {servers.map((s) => (
                  <label key={s.serverId} className="flex items-center gap-1 rounded bg-slate-950/60 px-2 py-1 text-slate-200">
                    <input
                      type="checkbox"
                      checked={draft.serverIds.includes(s.serverId)}
                      onChange={() => setDraft({ ...draft, serverIds: toggle(draft.serverIds, s.serverId) })}
                    />
                    {s.serverName}
                  </label>
                ))}
              </div>
            </div>
          )}

          <div>
            <span className="mb-0.5 block text-[11px] text-slate-400">Discord roles that may fly them</span>
            {roles ? (
              <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                {roles.map((r) => (
                  <label key={r.id} className="flex items-center gap-1 rounded bg-slate-950/60 px-2 py-1 text-slate-200">
                    <input
                      type="checkbox"
                      checked={draft.roleIds.includes(r.id)}
                      onChange={() => setDraft({ ...draft, roleIds: toggle(draft.roleIds, r.id) })}
                    />
                    <span style={{ color: r.color !== '#000000' ? r.color : undefined }}>{r.name}</span>
                  </label>
                ))}
                {roles.length === 0 && <span className="text-slate-500">This Discord server has no roles yet.</span>}
              </div>
            ) : (
              <>
                <input
                  value={roleIdText}
                  onChange={(e) => setRoleIdText(e.target.value)}
                  placeholder="Role ids, separated by commas"
                  className={`${input} w-full font-mono`}
                />
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {discordReady
                    ? 'Set DISCORD_GUILD_ID to pick roles from a list.'
                    : 'Connect the Discord bot to pick roles from a list.'}
                </div>
              </>
            )}
          </div>

          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">Pilots by UCID (one per line)</span>
            <textarea
              value={draft.ucidText}
              onChange={(e) => setDraft({ ...draft, ucidText: e.target.value })}
              rows={3}
              className={`${input} w-full font-mono`}
            />
          </label>
          {onlinePlayers.some((p) => p.ucid) && (
            <div className="flex flex-wrap gap-1">
              <span className="text-[11px] text-slate-500">Add online pilot:</span>
              {onlinePlayers
                .filter((p) => p.ucid)
                .map((p) => (
                  <button
                    key={p.ucid}
                    onClick={() => p.ucid && addOnlinePilot(p.ucid)}
                    className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-200 hover:bg-slate-700"
                  >
                    + {p.name}
                  </button>
                ))}
            </div>
          )}

          <label className="block">
            <span className="mb-0.5 block text-[11px] text-slate-400">Message to refused players (optional)</span>
            <input
              value={draft.message}
              onChange={(e) => setDraft({ ...draft, message: e.target.value })}
              placeholder={`This slot is reserved (${draft.name || 'rule name'}).`}
              maxLength={120}
              className={`${input} w-full`}
            />
            {usesRoles && (
              <div className="mt-0.5 text-[11px] text-slate-500">How to link Discord is added to the message.</div>
            )}
          </label>

          <label className="flex items-center gap-1.5 text-slate-200">
            <input
              type="checkbox"
              checked={draft.enabled}
              onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
            />
            Rule is on
          </label>

          <label className="block text-xs">Also allow pilots with this many personal credits (0 disables)
            <input className={input} type="number" min="0" max="1000000000" value={draft.credits??0}
              onChange={e=>setDraft({...draft,credits:Number(e.target.value)})}/>
          </label>
          {listsNobody && draft.pattern.trim() !== '' && (
            <div className="rounded border border-amber-500/30 bg-amber-950/30 px-2 py-1.5 text-[11px] text-amber-200">
              No roles or pilots chosen: these slots will be closed to everyone.
            </div>
          )}
          {error && (
            <div className="rounded border border-red-500/30 bg-red-950/30 px-2 py-1.5 text-[11px] text-red-200">{error}</div>
          )}

          <div className="flex gap-2">
            <button
              onClick={() => void save()}
              disabled={saving || (draft.id === null && rules.length >= (data?.maxRules ?? 25))}
              className="rounded bg-violet-500/80 px-3 py-1.5 font-bold text-white hover:bg-violet-500 disabled:opacity-40"
            >
              {saving ? 'Saving…' : draft.id === null ? 'Add rule' : 'Save rule'}
            </button>
            {draft.id !== null && (
              <button
                onClick={() => {
                  setDraft(EMPTY_DRAFT);
                  setRoleIdText('');
                  setError('');
                }}
                className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200"
              >
                Cancel
              </button>
            )}
          </div>
          <div className="text-[11px] text-slate-500">
            Rules reach running servers within seconds. Servers need their map hook restarted once after this
            update to start checking slots.
          </div>
        </div>
      </div>
    </div>
  );
}
