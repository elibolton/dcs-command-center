// Approximate max engagement radii (in NM) for well-known DCS SAM radar / TELAR units.
// Matched case-insensitively against DCS Unit:getTypeName().
export interface SamSpec {
  pattern: RegExp;
  label: string;
  rangeNm: number;
  /** Approximate max engagement altitude in km, for the 3D threat domes */
  ceilingKm: number;
}

const SAM_SPECS: SamSpec[] = [
  { pattern: /S-300PS|40B6M|5P85|SA-10/i, label: 'SA-10 Grumble', rangeNm: 40, ceilingKm: 27 },
  { pattern: /Patriot/i, label: 'MIM-104 Patriot', rangeNm: 40, ceilingKm: 24 },
  { pattern: /S-200|SA-5/i, label: 'SA-5 Gammon', rangeNm: 110, ceilingKm: 29 },
  { pattern: /SNR_75V|S_75|SA-2/i, label: 'SA-2 Guideline', rangeNm: 23, ceilingKm: 25 },
  { pattern: /SA-11|Buk|9A310/i, label: 'SA-11 Gadfly', rangeNm: 19, ceilingKm: 22 },
  { pattern: /\bHawk\b/i, label: 'MIM-23 Hawk', rangeNm: 18, ceilingKm: 18 },
  { pattern: /NASAMS/i, label: 'NASAMS', rangeNm: 15, ceilingKm: 15 },
  { pattern: /Kub|1S91|2P25|SA-6/i, label: 'SA-6 Gainful', rangeNm: 13, ceilingKm: 14 },
  { pattern: /snr s-125|5p73|SA-3/i, label: 'SA-3 Goa', rangeNm: 10, ceilingKm: 18 },
  { pattern: /\bTor\b|9A331|SA-15/i, label: 'SA-15 Gauntlet', rangeNm: 6.5, ceilingKm: 6 },
  { pattern: /Osa|9A33|SA-8/i, label: 'SA-8 Gecko', rangeNm: 5.5, ceilingKm: 5 },
  { pattern: /2S6|Tunguska|SA-19/i, label: 'SA-19 Grison', rangeNm: 4.5, ceilingKm: 3.5 },
  { pattern: /Roland/i, label: 'Roland ADS', rangeNm: 4.5, ceilingKm: 5.5 },
  { pattern: /Rapier/i, label: 'Rapier FSA', rangeNm: 3.8, ceilingKm: 3 },
  { pattern: /Strela|9A35|SA-13/i, label: 'SA-13 Gopher', rangeNm: 3.0, ceilingKm: 3.5 },
  { pattern: /Gepard|Shilka|ZSU-23/i, label: 'AAA', rangeNm: 2.2, ceilingKm: 2 },
  { pattern: /Ticonderoga|Arleigh_Burke/i, label: 'AEGIS SM-2', rangeNm: 45, ceilingKm: 20 },
  { pattern: /MOSCOW|PIOTR|Neustrashimy/i, label: 'Naval SAM', rangeNm: 35, ceilingKm: 20 },
];

export function matchSamSpec(unitType: string, category?: string): SamSpec | null {
  if (category && category !== 'ground' && category !== 'ship') return null;
  for (const spec of SAM_SPECS) {
    const naval = spec.label === 'Naval SAM' || spec.label === 'AEGIS SM-2';
    if (category && (category === 'ship') !== naval) continue;
    if (spec.pattern.test(unitType)) return spec;
  }
  return null;
}

export function isSupportAircraft(unitType: string): boolean {
  return /E-3|E-2|A-50|KC-135|KC130|IL-78|C-130|C-17|S-3B|KJ-2000/i.test(unitType);
}
