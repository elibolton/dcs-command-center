import { useState } from 'react';
import { ChevronLeft, ChevronRight, Layers, Ruler } from 'lucide-react';
import { BasemapMode, LayerFilters } from '../types';

interface LayerPanelProps {
  basemap: BasemapMode;
  filters: LayerFilters;
  isFoothold: boolean;
  rulerActive: boolean;
  onChangeBasemap: (mode: BasemapMode) => void;
  onToggleFilter: (key: keyof LayerFilters) => void;
  onToggleRuler: () => void;
}

export function LayerPanel({
  basemap,
  filters,
  isFoothold,
  rulerActive,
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
          className="flex items-center gap-1.5 rounded-lg border border-slate-700/70 bg-slate-950/88 px-2.5 py-2 text-xs font-semibold text-slate-200 shadow-lg backdrop-blur-md hover:border-sky-500/60"
          title="Expand Layer Controls"
        >
          <Layers className="h-4 w-4 text-sky-400" />
          <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
        </button>
        <button
          onClick={onToggleRuler}
          className={`flex items-center justify-center rounded-lg border p-2 shadow-lg backdrop-blur-md ${
            rulerActive
              ? 'border-amber-400 bg-amber-500/20 text-amber-300'
              : 'border-slate-700/70 bg-slate-950/88 text-slate-300 hover:border-slate-500'
          }`}
          title="BRAA Ruler Tool (R)"
        >
          <Ruler className="h-4 w-4" />
        </button>
      </div>
    );
  }

  const toggleBtn = (
    key: keyof LayerFilters,
    label: string,
    activeClass = 'bg-sky-500/20 border-sky-400/60 text-sky-200'
  ) => (
    <button
      key={key}
      onClick={() => onToggleFilter(key)}
      className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors ${
        filters[key]
          ? activeClass
          : 'border-slate-800 bg-slate-900/60 text-slate-500 hover:text-slate-300'
      }`}
    >
      {label}
    </button>
  );

  return (
    <aside className="pointer-events-auto absolute top-16 left-3 z-20 w-56 rounded-lg border border-slate-700/70 bg-slate-950/88 p-3 shadow-2xl backdrop-blur-md">
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-300">
          <Layers className="h-3.5 w-3.5 text-sky-400" />
          Map & Layers
        </div>
        <button
          onClick={() => setCollapsed(true)}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          title="Collapse Panel"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
      </div>

      {/* F10 Basemap Switcher */}
      <div className="mb-3">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Basemap
        </div>
        <div className="grid grid-cols-3 gap-1">
          {(
            [
              ['dark', 'MAP'],
              ['topo', 'ALT'],
              ['satellite', 'SAT'],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              onClick={() => onChangeBasemap(mode)}
              className={`rounded border py-1 text-[11px] font-bold tracking-wider transition-colors ${
                basemap === mode
                  ? 'border-sky-400 bg-sky-500/25 text-sky-200'
                  : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Coalitions */}
      <div className="mb-3">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Coalitions
        </div>
        <div className="grid grid-cols-3 gap-1">
          {toggleBtn('blue', 'BLUE', 'bg-sky-500/20 border-sky-400/70 text-sky-200')}
          {toggleBtn('red', 'RED', 'bg-red-500/20 border-red-400/70 text-red-200')}
          {toggleBtn('neutral', 'NEUT', 'bg-slate-600/30 border-slate-400/60 text-slate-200')}
        </div>
      </div>

      {/* Categories */}
      <div className="mb-3">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Units
        </div>
        <div className="grid grid-cols-2 gap-1">
          {toggleBtn('plane', 'Aircraft')}
          {toggleBtn('heli', 'Helicopters')}
          {toggleBtn('ground', 'Ground')}
          {toggleBtn('ship', 'Naval')}
          {toggleBtn('weapons', 'Missiles', 'bg-amber-500/20 border-amber-400/70 text-amber-200')}
        </div>
      </div>

      {/* Tactical Overlays */}
      <div className="mb-3">
        <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          F10 Overlays
        </div>
        <div className="grid grid-cols-2 gap-1">
          {toggleBtn('labels', 'Labels')}
          {toggleBtn('trails', 'Trails')}
          {toggleBtn('samRings', 'SAM Rings', 'bg-red-500/20 border-red-400/60 text-red-200')}
          {toggleBtn('airbases', 'Airbases')}
          {toggleBtn('bullseye', 'Bullseye')}
          {toggleBtn('marks', 'F10 Marks', 'bg-amber-500/20 border-amber-400/60 text-amber-200')}
        </div>
      </div>

      {/* Foothold Campaign Overlays */}
      {isFoothold && (
        <div className="mb-3">
          <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-400">
            Foothold Campaign
          </div>
          <div className="grid grid-cols-2 gap-1">
            {toggleBtn('zones', 'Zones', 'bg-emerald-500/20 border-emerald-400/60 text-emerald-200')}
            {toggleBtn('supplyLines', 'Supply Lines', 'bg-sky-500/20 border-sky-400/60 text-sky-200')}
            {toggleBtn('jtacCsar', 'JTAC / CSAR', 'bg-amber-500/20 border-amber-400/60 text-amber-200')}
          </div>
        </div>
      )}

      {/* BRAA Ruler Tool */}
      <button
        onClick={onToggleRuler}
        className={`flex w-full items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-bold tracking-wide transition-colors ${
          rulerActive
            ? 'border-amber-400 bg-amber-500/25 text-amber-200'
            : 'border-slate-700 bg-slate-900/80 text-slate-200 hover:border-amber-500/60 hover:text-amber-200'
        }`}
      >
        <Ruler className="h-3.5 w-3.5" />
        {rulerActive ? 'BRAA Ruler Active (Esc)' : 'BRAA / Ruler Tool (R)'}
      </button>
    </aside>
  );
}
