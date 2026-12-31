import type { FootholdZoneDefenders, UnitState } from './types.js';

/**
 * Unit type families, matched against DCS type names (and group/unit names where noted by callers).
 * One place, so the stats, the Foothold watchdog and the fog of war agree on what is what.
 */

/** Surface-to-air missiles, AAA and MANPADS */
export const SAM_PATTERN =
  /S-300|40B6|5P85|Patriot|S-200|SNR_75|S_75|SA-11|Buk|9A310|\bHawk\b|NASAMS|Kub|1S91|2P25|S-125|5p73|\bTor\b|9A331|Osa|9A33|2S6|Tunguska|Roland|Rapier|Strela|Gepard|Shilka|ZSU-23|Igla|Stinger/i;
export const TANKER_PATTERN = /KC-135|KC130|IL-78|S-3B Tanker|Tanker/i;
export const AWACS_PATTERN = /E-3A|E-2C|E-2D|A-50|KJ-2000|AWACS/i;
export const CARRIER_PATTERN = /CVN_|Stennis|LHA_Tarawa|KUZNECOW|Forrestal/i;
/** Aircraft types (stats: air-to-air kills) */
export const AIR_PATTERN = /F-16|F-15|F-14|F\/?A-18|F-117|A-10|AV8|JF-17|M-2000|MiG-|Su-|Tu-|B-52|E-3|E-2|KC-|C-130|AH-64|UH-|CH-47|Mi-8|Mi-24|Ka-50|SA342|F-4|F-5|Mirage|Tornado|Typhoon|AJS37/i;
/** Warships (stats) */
export const SHIP_PATTERN = /CVN|Arleigh|Ticonderoga|Krivak|Neustrashimy|MOSCOW|PIOTR|Stennis|Tarawa|Frigate|Cruiser|Destroyer/i;
/** Infantry and MANPADS teams (Foothold zone defenders) */
export const INFANTRY_PATTERN = /Soldier|Infantry|Paratrooper|MANPADS|Insurgent|RPG/i;
/** Supply convoys, matched on unit, group and type names (Foothold stalled-convoy alerts) */
export const CONVOY_NAME_PATTERN = /convoy|supply|logi|truck|ural|kamaz|m-818/i;

/** Use the same breakdown for a full garrison and a filtered set of contacts. */
export function addDefender(
  counts: FootholdZoneDefenders,
  unit: UnitState
): void {
  counts.total++;
  counts.unitIds.push(unit.id);
  if (unit.cat === 'heli' || unit.cat === 'plane') counts.air++;
  else if (SAM_PATTERN.test(unit.type)) counts.sam++;
  else if (INFANTRY_PATTERN.test(unit.type)) counts.infantry++;
  else counts.armor++;
}
