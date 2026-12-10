import { describe, expect, it } from 'vitest';
import { angleDiff, extrapolateArc, MotionSmoother } from './motion';

const M = 111_320;

describe('extrapolateArc', () => {
  it('goes straight when not turning', () => {
    const [lon, lat, hdg] = extrapolateArc(0, 0, 90, 100, 0, 2);
    expect((lon - 0) * M).toBeCloseTo(200, 0);
    expect(lat).toBeCloseTo(0, 9);
    expect(hdg).toBe(90);
  });

  it('follows a turn: 180 degrees at 18 deg/s ends one turn-diameter across', () => {
    // 10 s at 18 deg/s would be a half circle, but the dead reckoning caps at 2.5 s: 45 degrees round
    const [lon, lat, hdg] = extrapolateArc(0, 0, 0, 200, 18, 2.5);
    const radius = 200 / (18 * (Math.PI / 180));
    expect(hdg).toBeCloseTo(45, 6);
    expect(lat * M).toBeCloseTo(radius * Math.sin(Math.PI / 4), 0);
    expect(lon * M).toBeCloseTo(radius * (1 - Math.cos(Math.PI / 4)), 0);
  });

  it('measures headings across north', () => {
    expect(angleDiff(350, 10)).toBe(20);
    expect(angleDiff(10, 350)).toBe(-20);
  });
});

describe('MotionSmoother', () => {
  it('blends a correction away instead of jumping', () => {
    const sm = new MotionSmoother();
    const a = { lat: 0, lon: 0, alt: 1000, hdg: 90, spd: 0, updatedAt: 0 };
    sm.pose('u', a, 0);
    // The next report is 100 m further east than where it was drawn
    const b = { ...a, lon: 100 / M, updatedAt: 1000 };
    const p1 = sm.pose('u', b, 1000);
    expect(p1.lon * M).toBeCloseTo(0, 3); // still drawn where it was
    const p2 = sm.pose('u', b, 1450);
    expect(p2.lon * M).toBeGreaterThan(55);
    expect(p2.lon * M).toBeLessThan(70);
    const p3 = sm.pose('u', b, 4000);
    expect(p3.lon * M).toBeCloseTo(100, 0);
  });

  it('does not blend a teleport', () => {
    const sm = new MotionSmoother();
    sm.pose('u', { lat: 0, lon: 0, alt: 0, hdg: 0, spd: 0, updatedAt: 0 }, 0);
    const p = sm.pose('u', { lat: 1, lon: 0, alt: 0, hdg: 0, spd: 0, updatedAt: 1000 }, 1000);
    expect(p.lat).toBe(1);
  });

  it('picks up the turn rate from two reports and curves the dead reckoning', () => {
    const sm = new MotionSmoother();
    sm.pose('j', { lat: 0, lon: 0, alt: 5000, hdg: 0, spd: 200, updatedAt: 0 }, 0);
    // One second later it has turned 15 degrees right
    sm.pose('j', { lat: 0.0018, lon: 0, alt: 5000, hdg: 15, spd: 200, updatedAt: 1000 }, 1000);
    const later = sm.pose('j', { lat: 0.0018, lon: 0, alt: 5000, hdg: 15, spd: 200, updatedAt: 1000 }, 3000);
    expect(later.hdg).toBeCloseTo(45, 0); // kept turning for the 2 s since
  });

  it('climbs and dives with the reported vertical speed', () => {
    const sm = new MotionSmoother();
    const p = sm.pose('b', { lat: 0, lon: 0, alt: 3000, hdg: 0, spd: 200, vs: -100, updatedAt: 0 }, 1500);
    expect(p.alt).toBeCloseTo(2850, 6);
  });
});
