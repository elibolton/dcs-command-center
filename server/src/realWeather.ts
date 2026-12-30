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
  }).catch((err: unknown) => {
    throw new Error(err instanceof Error && err.name === 'TimeoutError' ? 'Weather request timed out. Try again.' :
      'Cannot reach aviationweather.gov. Check DNS and outbound HTTPS on the server.');
  });
  // 204: the station has no recent report
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`aviationweather.gov answered ${res.status}`);
  const body = (await res.json()) as unknown;
  if (!Array.isArray(body)) throw new Error('Invalid response from aviationweather.gov.');
  if (!body.length) return null;
  const latest: MetarReport = body.filter(r => r?.icaoId === icao && Number.isFinite(r.obsTime))
    .sort((a, b) => b.obsTime - a.obsTime)[0];
  if (!latest || typeof latest.rawOb !== 'string' || !latest.rawOb.trim() ||
      ![latest.wspd, latest.temp, latest.altim].some(Number.isFinite) ||
      (latest.clouds != null && (!Array.isArray(latest.clouds) ||
        latest.clouds.some(c => typeof c?.cover !== 'string' || (c.base != null && !Number.isFinite(c.base))))))
    throw new Error(`No usable report for ${icao} in the weather response.`);
  return latest;
};

export class RealWeatherService {
  private cache = new Map<string, { at: number; report: MetarReport | null }>();

  constructor(private readonly fetcher: MetarFetcher = fetchMetarFromAviationWeather) {}

  /** The station's current weather, or an error saying why there is none. Cached for 10 minutes. */
  public async current(icao: string): Promise<{ weather: WeatherSettings; raw: string; observedAt?: number }> {
    const key = icao.trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(key)) throw new Error('Invalid airport code.');
    const hit = this.cache.get(key);
    let report: MetarReport | null;
    if (hit && Date.now() - hit.at < 10 * 60_000) {
      report = hit.report;
    } else {
      report = await this.fetcher(key);
    }
    if (!report) throw new Error(`${key} has no recent weather report. Try a larger airport nearby.`);
    // A report over 6 hours old is more misleading than useful
    if (report.icaoId !== key || !report.obsTime || !Number.isFinite(report.obsTime) ||
        report.obsTime * 1000 > Date.now() + 15 * 60_000)
      throw new Error(`Invalid station or observation time for ${key}.`);
    if (Date.now() / 1000 - report.obsTime > 6 * 3600) {
      throw new Error(`${key}'s latest report is more than 6 hours old.`);
    }
    const weather = metarToWeather(report);
    if (!hit || Date.now() - hit.at >= 10 * 60_000) {
      if (this.cache.size >= 256) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(key, { at: Date.now(), report });
    }
    return {
      weather,
      raw: report.rawOb ?? '',
      observedAt: report.obsTime * 1000,
    };
  }
}
