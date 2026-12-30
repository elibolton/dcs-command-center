import { DisplayContext, altitude, speed } from '../lib/display';
import { useContext, useMemo, useState } from 'react';
import { List, X } from 'lucide-react';
import { useDialogFocus } from '../hooks/useDialogFocus';
import { listAirbases, listUnits, listZones, MapListRow } from '../lib/mapList';
import type { AirbaseState, FootholdZone, LatLon, LayerFilters, UnitState, WeaponState } from '../types';

type ListTab = 'weapons' | 'units' | 'zones' | 'airbases';
const MAX_ROWS = 150;

const DOT: Record<string, string> = { blue: 'bg-sky-400', red: 'bg-red-400', neutral: 'bg-slate-300' };

interface MapListPanelProps {
  open: boolean;
  units: Map<string, UnitState>;
  /** Changes whenever units change (the map is updated in place) */
  revision: number;
  zones: FootholdZone[];
  weapons: WeaponState[];
  onSelectWeapon: (w: WeaponState) => void;
  airbases: AirbaseState[];
  filters: LayerFilters;
  bullseye?: LatLon | null;
  onSelectUnit: (unit: UnitState) => void;
  onSelectZone: (zone: FootholdZone) => void;
  onFlyTo: (lat: number, lon: number) => void;
  onClose: () => void;
}

/**
 * The map as a list: every unit, Foothold zone and airbase the map shows, as buttons that select it
 * and move the map there. A text alternative to the map for keyboard and screen-reader users.
 */
export function MapListPanel(props: MapListPanelProps) {
  const { open, units, revision, zones, airbases, filters, bullseye, onSelectUnit, onSelectZone, onFlyTo, onClose } = props;
  const { metric } = useContext(DisplayContext);
  const { weapons } = props;
  const panelRef = useDialogFocus<HTMLElement>(onClose, open);
  const [tab, setTab] = useState<ListTab>('units');
  const [query, setQuery] = useState('');

  const rows = useMemo((): MapListRow[] => {
    if (tab === 'weapons') return !filters.weapons ? [] : weapons
      .filter(w=>filters[w.coalition] && [w.type,w.launcher].some(s=>s?.toLowerCase().includes(query.trim().toLowerCase())))
      .map(w=>({id:w.id, label:w.type, lat:w.lat,lon:w.lon,coalition:w.coalition,
        detail:[w.launcher,altitude(w.alt,metric),speed(w.spd,metric)].filter(Boolean).join(' · ')}));
    if (tab === 'zones') return listZones(zones, query);
    if (tab === 'airbases') return filters.airbases ? listAirbases(airbases, query, bullseye) : [];
    return listUnits(units.values(), filters, query, bullseye, metric);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- units is mutated in place; revision tracks it
  }, [tab, query, units, revision, zones, airbases, filters, bullseye, weapons, metric]);

  if (!open) return null;

  const choose = (row: MapListRow) => {
    if (tab === 'units') {
      const u = units.get(row.id);
      if (u) onSelectUnit(u);
    } else if (tab === 'weapons') {
      const w = weapons.find(w=>w.id===row.id);
      if (w) props.onSelectWeapon(w);
    } else if (tab === 'zones') {
      const z = zones.find((zone) => `zone:${zone.name}` === row.id);
      if (z) onSelectZone(z);
    } else {
      onFlyTo(row.lat, row.lon);
    }
  };

  const tabs: Array<[ListTab, string]> = [
    ['units', 'Units'], ['weapons','Weapons'],
    ...(zones.length ? ([['zones', 'Zones']] as Array<[ListTab, string]>) : []),
    ['airbases', 'Airbases'],
  ];

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-label="Map contents as a list"
      className="pointer-events-auto flex min-h-24 w-80 max-w-full shrink flex-col overflow-hidden rounded-xl bg-slate-950/95 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md"
    >
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-100">
          <List className="h-4 w-4 text-sky-400" aria-hidden="true" /> Map as a list
        </h2>
        <button onClick={onClose} aria-label="Close the list" className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="space-y-2 border-b border-slate-800 px-3 py-2">
        <div className="grid grid-cols-2 gap-1" role="group" aria-label="What to list">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              aria-pressed={tab === id}
              onClick={() => { setQuery(``); setTab(id); }}
              className={`flex-1 rounded px-2 py-1 text-xs font-medium ${
                tab === id ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/60' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by name, type or pilot..."
          aria-label="Filter the list"
          className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 placeholder:text-slate-500"
        />
        <p className="text-[11px] text-slate-400" role="status" aria-live="polite">
          {rows.length === 0 ? 'Nothing to list.' : `${rows.length} ${rows.length === 1 ? 'item' : 'items'}`}
          {rows.length > MAX_ROWS ? `, showing the first ${MAX_ROWS}: filter to narrow it down` : ''}
        </p>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {rows.slice(0, MAX_ROWS).map((row) => (
          <li key={row.id}>
            <button
              onClick={() => choose(row)}
              className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-slate-800/80"
            >
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[row.coalition] ?? DOT.neutral}`} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-slate-100">{row.label}</span>
                <span className="block text-[11px] text-slate-400">
                  {(tab === 'units' || tab === 'weapons') && <span>{row.coalition} · </span>}
                  {row.detail}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
