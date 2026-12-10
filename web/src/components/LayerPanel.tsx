import { useState, type ReactNode } from 'react';
import { Box, ChevronLeft, ChevronRight, Layers, Ruler } from 'lucide-react';
import { BasemapMode, LayerFilters } from '../types';

interface LayerPanelProps {
  basemap: BasemapMode;
  filters: LayerFilters;
  isFoothold: boolean;
  rulerActive: boolean;
  view3d: boolean;
  /** WebGL is software-rendered (no GPU): 3D will be slow */
  softwareGl: boolean;
  onToggle3d: () => void;
  onChangeBasemap: (mode: BasemapMode) => void;
  onToggleFilter: (key: keyof LayerFilters) => void;
  onToggleRuler: () => void;
}

export function LayerPanel({
  basemap,
  filters,
  isFoothold,
  rulerActive,
  view3d,
  softwareGl,
  onToggle3d,
  onChangeBasemap,
  onToggleFilter,
  onToggleRuler,
}: LayerPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  if (collapsed) {
    return (
      <div className="pointer-events-auto absolute top-16 left-3 z-20 flex flex-col gap-1.5">
        <button
          onClick={() => setCollapsed(false)}
          className="flex items-center gap-1.5 rounded-xl bg-slate-950/90 px-2.5 py-2 text-xs font-semibold text-slate-200 shadow-lg ring-1 ring-slate-800 backdrop-blur-md hover:ring-sky-500/60"
          title="Expand Layer Controls"
        >
          <Layers className="h-4 w-4 text-sky-400" />
          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
        </button>
        <button
          onClick={onToggleRuler}
          className={`flex items-center justify-center rounded-xl border p-2 shadow-lg backdrop-blur-md ${
            rulerActive
              ? 'border-amber-400 bg-amber-500/20 text-amber-300'
              : 'border-transparent bg-slate-950/90 text-slate-300 ring-1 ring-slate-800 hover:ring-slate-600'
          }`}
          title="BRAA Ruler Tool (R)"
        >
          <Ruler className="h-4 w-4" />
        </button>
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
    <div className="mb-3">
      <div className="mb-1 px-1 text-[11px] font-medium text-slate-500">{title}</div>
      <div className={`grid ${cols} gap-0.5`}>{children}</div>
    </div>
  );

  return (
    <aside className="pointer-events-auto absolute top-16 left-3 z-20 max-h-[calc(100vh-11rem)] w-60 overflow-y-auto rounded-xl bg-slate-950/90 p-2.5 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      <div className="mb-2 flex items-center justify-between px-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          Layers
        </div>
        <button
          onClick={() => setCollapsed(true)}
          className="rounded-md p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
          title="Collapse panel"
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
          ] as const
        ).map(([mode, label, title]) => (
          <button
            key={mode}
            title={title}
            onClick={() => onChangeBasemap(mode)}
            className={`rounded-md py-1 text-[11px] font-medium transition-colors ${
              basemap === mode ? 'bg-slate-700 text-white shadow' : 'text-slate-400 hover:text-slate-200'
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
        }
        className={`mb-3 flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
          view3d
            ? 'bg-sky-500/20 text-sky-100 ring-1 ring-sky-400/60'
            : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
        }`}
      >
        <Box className="h-3.5 w-3.5" />
        {view3d ? '3D on · right-drag to tilt' : softwareGl ? '3D view (slow on this PC)' : '3D view'}
      </button>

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
        className={`flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition-colors ${
          rulerActive
            ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-400/60'
            : 'bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white'
        }`}
      >
        <Ruler className="h-3.5 w-3.5" />
        {rulerActive ? 'Ruler on · Esc to exit' : 'BRAA ruler'}
        {!rulerActive && <kbd className="ml-1 rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-400">R</kbd>}
      </button>
    </aside>
  );
}
