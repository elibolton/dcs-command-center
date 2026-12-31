import { cloudHeight } from '../lib/display';
import { useState, useRef, useLayoutEffect, type ReactNode } from 'react';
import type { Display } from '../lib/display';
import { presets, savedLayers, DEFAULT_FILTERS } from '../lib/mapPresets';
import { isCoarsePointer } from '../lib/device';
import { BatteryLow, Box, ChevronLeft, ChevronRight, Layers, List, Ruler } from 'lucide-react';
import { BasemapMode, LayerFilters, WeatherGrid } from '../types';

export const WIND_LEVELS = ['SFC', '10k', '20k', '30k'];

/** One line: clouds, fog, visibility. */
function weatherSummary(w: WeatherGrid, metric:boolean): string {
  const parts: string[] = [];
  if (w.cloudDensity > 0 || w.cloudPreset) {
    parts.push(`Clouds ${cloudHeight(w.cloudBaseFt,metric)}–${cloudHeight(w.cloudTopFt,metric)}`);
  } else {
    parts.push('No cloud');
  }
  if (w.precip > 0) parts.push(w.precip >= 2 ? 'storms' : 'rain');
  if (w.fog) parts.push(`fog to ${cloudHeight(w.fogTopFt,metric)}, ${(w.fogVisM / 1000).toFixed(1)} km vis`);
  if (w.dust) parts.push('dust');
  if (w.visibilityM > 0 && !w.fog) parts.push(`vis ${Math.round(w.visibilityM / 1000)} km`);
  return parts.join(' · ');
}

interface LayerPanelProps {
  display: Display;
  onDisplay: (display: Display) => void;
  mobile?: boolean;
  onDismiss?: () => void;
  onPreset: (filters: LayerFilters) => void;
  onFocus: () => void;
  basemap: BasemapMode;
  filters: LayerFilters;
  isFoothold: boolean;
  rulerActive: boolean;
  view3d: boolean;
  /** WebGL is software-rendered (no GPU): 3D will be slow */
  softwareGl: boolean;
  onToggle3d: () => void;
  /** Map redraws twice a second instead of up to 30: aircraft hop, the battery lasts */
  batterySaver: boolean;
  onToggleBatterySaver: () => void;
  onChangeBasemap: (mode: BasemapMode) => void;
  onToggleFilter: (key: keyof LayerFilters) => void;
  onToggleRuler: () => void;
  /** Opens the map's contents as a list (text alternative to the map) */
  onOpenList?: () => void;
  /** Wind arrows: which altitude (index into WIND_LEVELS) */
  windLevel: number;
  onWindLevel: (level: number) => void;
  weatherGrid?: WeatherGrid;
}

export function LayerPanel({
  display, onDisplay, onPreset, onFocus, mobile, onDismiss,
  basemap,
  filters,
  isFoothold,
  rulerActive,
  view3d,
  batterySaver,
  onToggleBatterySaver,
  softwareGl,
  onToggle3d,
  onChangeBasemap,
  onToggleFilter,
  onToggleRuler,
  onOpenList,
  windLevel,
  onWindLevel,
  weatherGrid,
}: LayerPanelProps) {
  // On an iPad in portrait the panel would cover a third of the map: start it folded there
  const [custom,setCustom] = useState(() => {
    try { return localStorage.getItem('dcs_custom_layers'); } catch { return null; }
  });
  const [notice,setNotice] = useState('');
  const [collapsed, setCollapsedState] = useState(() => {
    let saved = null;
    try { saved = localStorage.getItem('dcs_layers_collapsed'); } catch { /* private browsing */ }
    if (saved !== null) return saved === '1';
    return true;
  });
  const setCollapsed = (v: boolean) => {
    try { localStorage.setItem('dcs_layers_collapsed', v ? '1' : '0'); } catch { /* session only */ }
    moveFocus.current = true;
    setCollapsedState(v);
  };

  const moveFocus = useRef(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    if (moveFocus.current) toggle.current?.focus({preventScroll:true});
    moveFocus.current=false;
  },[collapsed]);
  if (collapsed && !mobile) {
    return (
      <div className="pointer-events-auto flex shrink-0 flex-col gap-1.5">
        <button
          ref={toggle} aria-expanded={false} onClick={() => setCollapsed(false)}
          className="flex items-center gap-1.5 rounded-xl bg-slate-950/90 px-2.5 py-2 text-xs font-semibold text-slate-200 shadow-lg ring-1 ring-slate-800 backdrop-blur-md hover:ring-sky-500/60"
          title="Expand Layer Controls" aria-label="Expand Layer Controls"
        >
          <Layers className="h-4 w-4 text-sky-400" />
          <span aria-hidden="true">{Object.values(filters).filter(Boolean).length}</span>
          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
        </button>
        <button
          onClick={onToggleRuler}
          className={`flex items-center justify-center rounded-xl border p-2 shadow-lg backdrop-blur-md ${
            rulerActive
              ? 'border-amber-400 bg-amber-500/20 text-amber-300'
              : 'border-transparent bg-slate-950/90 text-slate-300 ring-1 ring-slate-800 hover:ring-slate-600'
          }`}
          aria-pressed={rulerActive} title="BRAA Ruler Tool (R)" aria-label="BRAA Ruler Tool (R)"
        >
          <Ruler className="h-4 w-4" />
        </button>
        {onOpenList && <button aria-label="List view" title="List view" data-list-opener onClick={onOpenList} className="flex min-h-10 items-center justify-center rounded-xl bg-slate-950/90 text-slate-200"><List className="h-4 w-4" /></button>}
      </div>
    );
  }

  /** One consistent on/off style everywhere; the dot carries the category colour. */
  const toggleBtn = (key: keyof LayerFilters, label: string, dot = 'bg-sky-400') => {
    const on = filters[key];
    return (
      <button
        key={key}
        onClick={() => onToggleFilter(key)}
        aria-pressed={on}
        className={`flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-xs transition-colors ${
          on ? 'bg-slate-800/80 text-slate-100' : 'text-slate-500 hover:bg-slate-900 hover:text-slate-300'
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${on ? dot : 'bg-transparent ring-1 ring-inset ring-slate-600'}`}
        />
        <span className="truncate">{label}</span>
      </button>
    );
  };

  const section = (title: string, children: ReactNode, cols = 'grid-cols-2') => (
    <details open={title === 'Units'} className="mb-2 border-b border-slate-800 pb-2">
      <summary className="cursor-pointer py-1 text-xs font-semibold text-slate-300">{title}</summary>
      <div className={`grid ${cols} gap-0.5`}>{children}</div>
    </details>
  );

  return (
    <aside aria-label="Map layers" onKeyDown={e=>{
      if (e.key==='Escape' && !(e.target instanceof HTMLSelectElement)) {
        e.stopPropagation();
        if (mobile) onDismiss?.(); else setCollapsed(true);
      }
    }} className="pointer-events-auto min-h-16 w-60 max-w-full shrink overflow-y-auto overscroll-contain rounded-xl bg-slate-950/90 p-2.5 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          Layers · {Object.values(filters).filter(Boolean).length} active
        </div>
        <button
          ref={toggle} aria-expanded={true} onClick={() => mobile ? onDismiss?.() : setCollapsed(true)}
          className="rounded-md p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          title="Collapse panel" aria-label="Collapse panel"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* Basemap: segmented control */}
      <div className="mb-3 grid grid-cols-4 rounded-lg bg-slate-900 p-0.5">
        {(
          [
            ['dark', 'Dark', 'Dark tactical map'],
            ['f10', 'F10', 'Light map in the style of the DCS F10 map, with MGRS grid'],
            ['topo', 'Topo', 'Topographic map'],
            ['satellite', 'Sat', 'Satellite imagery'],
            ['contrast', 'High contrast', 'High contrast tactical map'],
          ] as const
        ).map(([mode, label, title]) => (
          <button
            key={mode}
            title={title} aria-label={title} aria-pressed={basemap === mode}
            onClick={() => onChangeBasemap(mode)}
            className={`rounded-md py-1 text-xs font-medium transition-colors ${mode==='contrast'?'col-span-4':''} ${
              basemap === mode ? 'bg-slate-700 text-white shadow ring-1 ring-inset ring-sky-400' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <button
        onClick={onToggle3d}
        aria-pressed={view3d}
        title={
          softwareGl
            ? 'This computer has no graphics acceleration, so 3D will be slow here.'
            : 'Terrain in 3D, aircraft at their altitude, SAM threat domes. Right-drag (or two fingers) to tilt and rotate.'
        } aria-label={
          softwareGl
            ? 'This computer has no graphics acceleration, so 3D will be slow here.'
            : 'Terrain in 3D, aircraft at their altitude, SAM threat domes. Right-drag (or two fingers) to tilt and rotate.'
        }
        className={`mb-3 flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
          view3d
            ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/60'
            : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
        }`}
      >
        <Box className="h-3.5 w-3.5" />
        {view3d ? (isCoarsePointer() ? '3D on · two fingers to tilt' : '3D on · right-drag to tilt') : softwareGl ? '3D view (slow on this PC)' : '3D view'}
      </button>

      <button
        onClick={onToggleBatterySaver}
        aria-pressed={batterySaver}
        title="Redraw moving aircraft twice a second, as new positions arrive, instead of gliding them smoothly. Uses far less battery and CPU."
        className={`mb-3 -mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
          batterySaver
            ? 'bg-emerald-500/15 text-emerald-100 ring-1 ring-emerald-400/50'
            : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
        }`}
      >
        <BatteryLow className="h-3.5 w-3.5" />
        {batterySaver ? 'Battery saver on · 2 updates/s' : 'Battery saver'}
      </button>

      <div className="mb-3 grid grid-cols-2 gap-1 text-xs text-sky-200">
        <select aria-label="Map preset" className="col-span-2 rounded bg-slate-800 p-2" value="" onChange={e => {
          const key = e.target.value;
          setNotice(key+' applied');
          if (key === 'Custom' && custom) onPreset(savedLayers(custom, false));
          else if (presets[key]) onPreset({ ...DEFAULT_FILTERS, ...presets[key] });
        }}>
          <option value="" disabled>Apply preset</option>
          {[...Object.keys(presets), 'Custom'].map(k => <option key={k} disabled={k === 'Custom' && !custom}>{k}</option>)}
        </select>
        <button className="py-2" onClick={() => {
          try {
            const value = JSON.stringify(filters);
            localStorage.setItem('dcs_custom_layers', value);
            setCustom(value);
            setNotice('Custom layers saved');
          } catch { setNotice('Could not save in this browser'); }
        }}>Save custom</button>
        {notice && <p className="col-span-2 row-start-3" role="status">{notice}</p>}
        <button className="py-2" onClick={onFocus}>Focus · F</button>
      </div>
      <details className="mb-3 space-y-2 text-xs text-slate-200">
        <summary className="cursor-pointer font-semibold">Display and instruments</summary>
        <label className="flex items-center justify-between">Flight units
          <select className="rounded bg-slate-800 p-1" value={Number(display.metric)} onChange={e => onDisplay({...display, metric: e.target.value === '1'})}>
            <option value={0}>ft · kt</option><option value={1}>m · km/h</option>
          </select>
        </label>
        <label className="flex items-center justify-between">Labels
          <select className="rounded bg-slate-800 p-1" value={display.density} onChange={e => onDisplay({...display, density: Number(e.target.value)})}>
            <option value={-2}>Sparse</option><option value={0}>Balanced</option><option value={2}>Detailed</option>
          </select>
        </label>
        <label className="flex items-center justify-between">Symbol size
          <select className="rounded bg-slate-800 p-1" value={display.iconScale} onChange={e => onDisplay({...display, iconScale: Number(e.target.value)})}>
            {[0.8, 1, 1.25, 1.5].map(scale => <option key={scale} value={scale}>{scale*100}%</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={display.groups} onChange={() => onDisplay({...display, groups: !display.groups})}/>Group ground symbols and labels</label>
        <label className="flex items-center gap-2"><input type="checkbox" checked={display.instruments} onChange={() => onDisplay({...display, instruments: !display.instruments})}/>My flight instruments</label>
      </details>
      {section(
        'Coalitions',
        <>
          {toggleBtn('blue', 'Blue', 'bg-sky-400')}
          {toggleBtn('red', 'Red', 'bg-red-400')}
          {toggleBtn('neutral', 'Neutral', 'bg-slate-300')}
        </>,
        'grid-cols-3'
      )}

      {section(
        'Units',
        <>
          {toggleBtn('plane', 'Aircraft')}
          {toggleBtn('heli', 'Helicopters')}
          {toggleBtn('ground', 'Ground')}
          {toggleBtn('ship', 'Naval')}
          {toggleBtn('weapons', 'Missiles', 'bg-amber-400')}
        </>
      )}

      {section(
        'Overlays',
        <>
          {toggleBtn('labels', 'Labels', 'bg-slate-300')}
          {toggleBtn('trails', 'Trails', 'bg-slate-300')}
          {toggleBtn('samRings', 'SAM rings', 'bg-red-400')}
          {toggleBtn('airbases', 'Airbases', 'bg-slate-300')}
          {toggleBtn('bullseye', 'Bullseye', 'bg-slate-300')}
          {toggleBtn('marks', 'F10 marks', 'bg-amber-300')}
          {toggleBtn('grid', 'MGRS grid', 'bg-slate-300')}
          {toggleBtn('locks', 'Targets', 'bg-yellow-300')}
        </>
      )}

      {section(
        'Mission',
        <>
          {toggleBtn('drawings', 'Drawings', 'bg-sky-300')}
          {toggleBtn('triggerZones', 'Trigger zones', 'bg-orange-300')}
          {toggleBtn('wind', 'Wind & weather', 'bg-cyan-300')}
          {toggleBtn('sensors', 'Sensors', 'bg-fuchsia-300')}
        </>
      )}
      {filters.wind && (
        <div className="-mt-1.5 mb-3 space-y-1.5">
          <div className="flex rounded-md bg-slate-900 p-0.5 ring-1 ring-slate-800">
            {WIND_LEVELS.map((lv, i) => (
              <button
                key={lv}
                onClick={() => onWindLevel(i)}
                className={`flex-1 rounded px-1 py-0.5 text-[11px] ${
                  windLevel === i ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {i && display.metric ? (3.048*i).toFixed(1)+' km' : lv}
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-400">Wind · {display.metric ? "km/h" : "kt"}</p>
          {weatherGrid && <p className="px-0.5 text-[11px] leading-snug text-slate-400">{weatherSummary(weatherGrid,display.metric)}</p>}
          {!weatherGrid && <p className="px-0.5 text-[11px] text-slate-500">No wind data from this server yet.</p>}
        </div>
      )}
      {filters.sensors && (
        <p className="-mt-1.5 mb-3 px-0.5 text-[11px] leading-snug text-slate-400">
          Rings mark units the other side has detected: <span className="text-sky-300">blue</span> = seen by blue,{' '}
          <span className="text-red-300">red</span> = seen by red.
        </p>
      )}

      {isFoothold &&
        section(
          'Foothold',
          <>
            {toggleBtn('zones', 'Zones', 'bg-emerald-400')}
            {toggleBtn('supplyLines', 'Supply lines', 'bg-emerald-400')}
            {toggleBtn('jtacCsar', 'JTAC / CSAR', 'bg-orange-400')}
          </>
        )}

      <button
        onClick={onToggleRuler}
        aria-pressed={rulerActive}
        className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
          rulerActive
            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/60'
            : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
        }`}
      >
        <Ruler className="h-3.5 w-3.5" />
        {rulerActive ? (
          <>
            <span className="hover-only">Ruler on · Esc to exit</span>
            <span className="touch-only">Ruler on · tap two points</span>
          </>
        ) : (
          'BRAA ruler'
        )}
        {!rulerActive && <kbd className="hover-only ml-1 rounded bg-slate-800 px-1 font-mono text-[11px] text-slate-400">R</kbd>}
      </button>
      {onOpenList && (
        <button
          data-list-opener onClick={onOpenList}
          className="mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-slate-900 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white"
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
          List view
        </button>
      )}
    </aside>
  );
}
