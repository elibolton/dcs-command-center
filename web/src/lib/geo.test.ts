import { describe, expect, it } from 'vitest';
import {
  extrapolatePosition,
  formatBearing,
  formatDdm,
  formatDms,
  formatMgrs,
  formatMissionClock,
  haversineDistanceNm,
  initialBearingDeg,
  metersToFeet,
  msToKnots,
} from './geo';
import { matchSamSpec } from './samRanges';

describe('Tactical geo & aviation helpers', () => {
  it('converts altitude and speed accurately', () => {
    expect(metersToFeet(3048)).toBe(10000);
    expect(msToKnots(257.22)).toBe(500);
  });

  it('computes bearing and nautical mile distance accurately', () => {
    // 1 degree of latitude is ~60 NM due North
    const dist = haversineDistanceNm(35, 36, 36, 36);
    expect(dist).toBeGreaterThan(59.5);
    expect(dist).toBeLessThan(60.5);
    expect(formatBearing(initialBearingDeg(35, 36, 36, 36))).toBe('360');
    expect(formatBearing(initialBearingDeg(35, 36, 35, 37))).toBe('090');
  });

  it('formats DDM, DMS, MGRS, and mission clock cleanly', () => {
    expect(formatDdm(32.605, true)).toBe(`N32°36.300'`);
    expect(formatDms(35.5, true)).toBe(`N35°30'00"`);
    expect(formatDms(-115.25, false)).toBe(`W115°15'00"`);
    expect(formatMgrs(35.5, 36.5)).toMatch(/^37S\s+[A-Z]{2}\s+\d{4}\s+\d{4}$/);
    expect(formatMissionClock(28800, 3665)).toBe('09:01:05 L');
  });

  it('dead-reckons moving aircraft northward and clamps stale dt', () => {
    const [lon1, lat1] = extrapolatePosition(35, 36, 0, 200, 1);
    expect(lat1).toBeGreaterThan(35.001);
    expect(lon1).toBeCloseTo(36, 5);

    const [, latClamped] = extrapolatePosition(35, 36, 0, 200, 60);
    const [, latMax] = extrapolatePosition(35, 36, 0, 200, 2.5);
    expect(latClamped).toBeCloseTo(latMax, 6);
  });

  it('matches known DCS SAM radar unit types', () => {
    expect(matchSamSpec('S-300PS 40B6M tr')?.rangeNm).toBe(40);
    expect(matchSamSpec('SA-11 Buk LN 9A310M1')?.rangeNm).toBe(19);
    expect(matchSamSpec('T-72B3')).toBeNull();
  });
});

it('limits threat ranges to appropriate platform categories', () => {
  expect(matchSamSpec('Tornado')).toBeNull();
  expect(matchSamSpec('Hawk', 'plane')).toBeNull();
  expect(matchSamSpec('Hawk', 'ground')).not.toBeNull();
  expect(matchSamSpec('Arleigh_Burke', 'ship')).not.toBeNull();
});
it('carries rounded minutes at latitude and longitude limits', () => {
  expect(formatDdm(89.999999, true)).toBe("N90°00.000'");
  expect(formatDdm(-179.999999, false)).toBe("W180°00.000'");
});