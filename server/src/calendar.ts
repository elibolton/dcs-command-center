export interface DailyRestart {
  time: string;
  timeZone: string;
  windowMinutes: number;
  warningMinutes: number[];
}

export function parseDailyRestart(value:unknown): DailyRestart | null {
  if (!value || typeof value !== 'object') return null;
  const {time,timeZone,windowMinutes,warningMinutes} = value as DailyRestart;
  if (typeof time!=='string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    typeof timeZone!=='string' || !timeZone || timeZone.length>80 ||
    !Number.isInteger(windowMinutes) || windowMinutes<1 || windowMinutes>720 ||
    !Array.isArray(warningMinutes) || warningMinutes.length>6 ||
    warningMinutes.some(m=>!Number.isInteger(m) || m<1 || m>120)) return null;
  try { new Intl.DateTimeFormat('en',{timeZone}); } catch { return null; }
  return {time,timeZone,windowMinutes,warningMinutes:[...new Set(warningMinutes)].sort((a,b)=>b-a)};
}

/** Skip missing local times in spring. Only the first occurrence counts in autumn,
 * including when the process restarts between the two occurrences. */
export function nextDaily(daily:DailyRestart, now:number): number {
  const fmt = new Intl.DateTimeFormat('en-US',{timeZone:daily.timeZone,year:'numeric',month:'numeric',
    day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const wall = (t:number) => {
    const p = Object.fromEntries(fmt.formatToParts(t).map(x=>[x.type,Number(x.value)]));
    return Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);
  };
  const day = 86400000;
  const start = Math.floor(wall(now)/day)*day;
  const [h,m] = daily.time.split(':').map(Number);
  for (let i=0;i<4;i++) {
    const local = start+i*day+(h*60+m)*60000;
    const offsets = new Set([local-day,local,local+day].map(t=>wall(t)-t));
    const candidates = [...offsets].map(offset=>local-offset).filter(t=>wall(t)===local);
    if (candidates.length && Math.min(...candidates)>now) return Math.min(...candidates);
  }
  throw new Error('Cannot calculate the next local maintenance time');
}
