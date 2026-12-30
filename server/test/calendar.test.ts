import { expect, it } from 'vitest';
import { parseDailyRestart, nextDaily } from '../src/calendar.js';

const daily = {time:'02:30',timeZone:'America/New_York',windowMinutes:30,warningMinutes:[1,5,5]};
it('skips nonexistent local time and never repeats the autumn hour',()=>{
  expect(nextDaily(daily, Date.parse('2026-03-08T06:00Z'))).toBe(Date.parse('2026-03-09T06:30Z'));
  const fall = {...daily,time:'01:30'};
  expect(nextDaily(fall,Date.parse('2026-11-01T04:00Z'))).toBe(Date.parse('2026-11-01T05:30Z'));
  expect(nextDaily(fall,Date.parse('2026-11-01T05:31Z'))).toBe(Date.parse('2026-11-02T06:30Z'));
});
it('supports quarter-hour offsets, midnight and bounded warnings',()=>{
  expect(nextDaily({...daily,timeZone:'Asia/Kathmandu',time:'00:00'}, Date.parse('2026-05-01T18:00Z'))).toBe(Date.parse('2026-05-01T18:15Z'));
  expect(parseDailyRestart(daily)?.warningMinutes).toEqual([5,1]);
  for(const patch of [{time:'24:00'},{timeZone:'invalid'},{windowMinutes:0},{warningMinutes:[1.1]}])
    expect(parseDailyRestart({...daily,...patch})).toBeNull();
});
