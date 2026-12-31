import { existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { ServerSnapshot } from './types.js';

// Deliberately exclude names, tracks, identifiers and free-form mission data from the artwork.
export function panelData({ summary, weather, players }: ServerSnapshot) {
  const online = summary.online;
  const status = !online ? 'OFFLINE' : summary.paused ? 'PAUSED' : 'LIVE';
  const pilots = online ? String(players.length).padStart(2, '0') : '—';
  const wind = online && weather && Number.isFinite(weather.windDir) && Number.isFinite(weather.windKts)
    ? String((Math.round(weather.windDir) % 360 + 360) % 360).padStart(3, '0') + '° / ' + Math.round(weather.windKts) : '—';
  const qnh = online && weather && Number.isFinite(weather.qnhHpa) ? Math.round(weather.qnhHpa) : '—';
  const direction = wind === '—' ? null : Number(wind.slice(0,3));
  const temp = online && weather && Number.isFinite(weather.tempC) ? Number(weather.tempC.toFixed(1)) : null;
  const pressure = online && weather && Number.isFinite(weather.qnhInHg) ? weather.qnhInHg.toFixed(2) : null;
  return {status, pilots, wind, qnh, direction, temp, pressure};
}

export function panelSvg(data: ReturnType<typeof panelData>) {
  const {status,wind,direction,temp,qnh,pressure} = data;
  const ink='#eef1f4', muted='#aab1bb';
  const text = (x:number,y:number,size:number,value:string,color=ink) =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}">${value}</text>`;
  const offline=status==='OFFLINE';
  const marks = Array.from({length: 12}, (_,i) =>
    `<path transform="rotate(${i*30})" d="M0 -59v${i%3===0?12:5}"/>`).join('');
  // The arrow points downwind. Its tail lies on the reported meteorological bearing.
  const compass = `<g transform="translate(91 96)">
    <circle r="60" stroke="#616975" stroke-width="2" fill="none"/>
    <g stroke="#939da9" stroke-width="3">${marks}</g>
    <path d="M-6 -64H6L0 -74Z" fill="${ink}"/>
    ${direction===null ? '' : `<path transform="rotate(${direction})" fill="#a3c9d9" d="M-4 -43H4V14H17L0 43 -17 14H-4Z"/>`}
  </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="${offline?104:192}" font-family="Arial, DejaVu Sans, sans-serif">
    <rect width="1080" height="192" fill="#191c20"/>
    ${offline?`<circle cx="49" cy="52" r="10" fill="#d48d81"/>${text(80,66,39,'Offline')}`:`
    ${compass}
    <path stroke="#393e45" stroke-width="2" d="M435 36V156M660 36V156M907 36V156"/>
    ${text(183,61,30,'Wind',muted)}
    ${text(182,126,40,wind==='—'?'—':wind.replace(' / ','  ')+' kt')}
    ${text(469,61,30,'Temp',muted)}
    ${text(469,126,39,temp===null?'—':temp+'°C')}
    ${text(696,61,30,'QNH',muted)}
    ${text(696,108,36,qnh==='—'?'—':qnh+' hPa')}
    ${text(697,148,28,pressure?pressure+' inHg':'',muted)}
    ${text(946,61,30,'Pilots',muted)}
    ${text(945,126,41,String(Number(data.pilots)))}
    `}
  </svg>`;
}

// Share concurrent renders and avoid scanning system fonts on every 30-second update.
const fontFile = [
  path.join(process.env.SystemRoot || 'C:\\Windows','Fonts','arial.ttf'),
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
].find(existsSync);
const rendered = new Map<string,Promise<Buffer>>();

export function panelAsset(snap:ServerSnapshot) {
  const data = panelData(snap);
  const name = 'flight-' + createHash('sha256').update(JSON.stringify(['wind-strip-v2',data])).digest('hex').slice(0,16) + '.png';
  return {name, description:data.status === 'OFFLINE' ? 'Server offline' :
      `${data.status} · Pilots ${data.pilots} · Wind ${data.wind} kt · ${data.temp ?? '—'}°C · QNH ${data.qnh} hPa / ${data.pressure ?? '—'} inHg`,
    async render() {
      const hit = rendered.get(name);
      if (hit) return hit;
      const task = import('@resvg/resvg-js').then(async ({renderAsync}) => {
        const font = fontFile ? {loadSystemFonts:false,fontFiles:[fontFile]} : undefined;
        return (await renderAsync(panelSvg(data),{font})).asPng();
      });
      if (rendered.size >= 32) rendered.delete(rendered.keys().next().value!);
      rendered.set(name,task);
      try { return await task; }
      catch (err) {
        rendered.delete(name);
        throw err;
      }
    }};
}
