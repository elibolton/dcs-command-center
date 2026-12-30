import { createContext } from 'react';
import { metersToFeet, msToKnots } from './geo';

export const displayDefaults = { metric: false, iconScale: 1, density: 0, groups: true, instruments: true };
export type Display = typeof displayDefaults;
export const DisplayContext = createContext(displayDefaults);

export function readDisplay(): Display {
  try {
    const saved = JSON.parse(localStorage.getItem('dcs_display') || '{}');
    return {
      metric: saved.metric === true, groups: saved.groups !== false, instruments: saved.instruments !== false,
      iconScale: [0.8,1,1.25,1.5].includes(saved.iconScale) ? saved.iconScale : 1,
      density: [-2,0,2].includes(saved.density) ? saved.density : 0,
    };
  } catch { return displayDefaults; }
}

const aircraft: Record<string, string> = {
  'FA-18C_hornet': 'F/A-18C Hornet', FA_18C_hornet: 'F/A-18C Hornet', 'F/A-18C': 'F/A-18C Hornet', 'F-16C_50': 'F-16C Viper',
  'F-14B': 'F-14B Tomcat', 'F-14A-135-GR': 'F-14A Tomcat', 'AH-64D_BLK_II': 'AH-64D Apache',
  'A-10C_2': 'A-10C II', 'F-15ESE': 'F-15E Strike Eagle', 'UH-1H': 'UH-1H Huey',
};
export const unitName = (id?: string) => !id ? "Unknown" : Object.hasOwn(aircraft, id) ? aircraft[id] : id.replaceAll('_', ' ');
export const altitude = (meters: number, metric: boolean) => metric ? Math.round(meters) + ' m' : metersToFeet(meters) + ' ft';
export const windSpeed = (kt:number, metric:boolean) => metric ? Math.round(kt * 1.852) + ' km/h' : Math.round(kt) + ' kt';
export const cloudHeight = (ft:number, metric:boolean) => metric ? Math.round(ft * 0.3048) + ' m' : Math.round(ft / 100) * 100 + ' ft';
export const speed = (mps: number, metric: boolean) => metric ? Math.round(mps * 3.6) + ' km/h' : msToKnots(mps) + ' kt';
