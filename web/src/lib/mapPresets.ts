import type { LayerFilters } from '../types';

export const DEFAULT_FILTERS: LayerFilters = {
  blue: true,
  red: true,
  neutral: true,
  plane: true,
  heli: true,
  ground: true,
  ship: true,
  weapons: true,
  labels: true,
  trails: true,
  samRings: true,
  airbases: true,
  bullseye: true,
  marks: true,
  zones: true,
  supplyLines: true,
  jtacCsar: true,
  grid: false,
  locks: true,
  drawings: true,
  triggerZones: false,
  wind: false,
  sensors: false,
};

export const presets: Record<string, Partial<LayerFilters>> = {
  Pilot: { ground: false, supplyLines: false, trails: false },
  GCI: { ground: false, ship: false, drawings: false, supplyLines: false, sensors: true },
  Commander: { grid: true, triggerZones: true, trails: false, weapons: false },
  Spectator: {},
  Cinematic: { labels: false, trails: false, samRings: false, bullseye: false, zones: false,
    supplyLines: false, jtacCsar: false, locks: false, marks: false, drawings: false, airbases: false },
};

export function savedLayers(raw: string | null, grid: boolean): LayerFilters {
  const defaults = { ...DEFAULT_FILTERS, grid };
  try {
    const parsed = JSON.parse(raw ?? '{}');
    for (const k of Object.keys(defaults) as (keyof LayerFilters)[]) {
      if (typeof parsed?.[k] === 'boolean') defaults[k] = parsed[k];
    }
  } catch { /* Invalid preferences fall back to defaults. */ }
  return defaults;
}
