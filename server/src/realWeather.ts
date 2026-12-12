/**
 * Real-world weather: reads the current METAR for an airport from aviationweather.gov (free, no key)
 * and turns it into mission weather. Only the airport code is sent.
 */
import { MetarReport, metarToWeather, WeatherSettings } from './missionEdit.js';

export interface RealWeatherStation {
  serverId: string;
  /** ICAO airport code, e.g. UGTB */
  icao: string;
  /** Refresh the mission's weather each time the Command Center starts this server */
  onStart: boolean;
}

export interface RealWeatherConfig {
  stations: RealWeatherStation[];
}

export const DEFAULT_REAL_WEATHER: RealWeatherConfig = { stations: [] };

export function validateRealWeather(input: unknown): RealWeatherConfig {
  const v = (input ?? {}) as Record<string, unknown>;
  const list = Array.isArray(v.stations) ? v.stations : [];
  if (list.length > 50) throw new Error('Too many servers.');
  const seen = new Set<string>();
  const stations: RealWeatherStation[] = [];
  for (const raw of list) {
    const s = (raw ?? {}) as Record<string, unknown>;
    const serverId = String(s.serverId ?? '');
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(serverId)) throw new Error('Invalid server.');
    if (seen.has(serverId)) continue;
    const icao = String(s.icao ?? '').trim().toUpperCase();
    if (icao === '') continue;
    if (!/^[A-Z0-9]{4}$/.test(icao)) throw new Error(`${icao} isn't a 4-letter airport code (ICAO), like UGTB.`);
    seen.add(serverId);
    stations.push({ serverId, icao, onStart: s.onStart === true });
  }
  return { stations };
}

export type MetarFetcher = (icao: string) => Promise<MetarReport | null>;

/** Fetches the latest METAR from aviationweather.gov's data API */
export const fetchMetarFromAviationWeather: MetarFetcher = async (icao) => {
  if (!/^[A-Z0-9]{4}$/.test(icao)) throw new Error('Invalid airport code');
  const res = await fetch(`https://aviationweather.gov/api/data/metar?ids=${icao}&format=json`, {
    headers: { 'User-Agent': 'DCS-Command-Center' },
    signal: AbortSignal.timeout(10_000),
  });
  // 204: the station has no recent report
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`aviationweather.gov answered ${res.status}`);
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body) || body.length === 0) return null;
  return body[0] as MetarReport;
};

export class RealWeatherService {
  private cache = new Map<string, { at: number; report: MetarReport | null }>();

  constructor(private readonly fetcher: MetarFetcher = fetchMetarFromAviationWeather) {}

  /** The station's current weather, or an error saying why there is none. Cached for 10 minutes. */
  public async current(icao: string): Promise<{ weather: WeatherSettings; raw: string; observedAt?: number }> {
    const key = icao.toUpperCase();
    const hit = this.cache.get(key);
    let report: MetarReport | null;
    if (hit && Date.now() - hit.at < 10 * 60_000) {
      report = hit.report;
    } else {
      report = await this.fetcher(key);
      this.cache.set(key, { at: Date.now(), report });
    }
    if (!report) throw new Error(`${key} has no recent weather report. Try a larger airport nearby.`);
    // A report over 6 hours old is more misleading than useful
    if (report.obsTime && Date.now() / 1000 - report.obsTime > 6 * 3600) {
      throw new Error(`${key}'s latest report is more than 6 hours old.`);
    }
    return {
      weather: metarToWeather({ ...report, icaoId: report.icaoId || key }),
      raw: report.rawOb ?? '',
      observedAt: report.obsTime ? report.obsTime * 1000 : undefined,
    };
  }
}
