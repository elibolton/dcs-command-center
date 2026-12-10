/** Input-device facts for adapting the UI to touch screens (iPad) versus mouse and keyboard. */

const query = (q: string) => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(q).matches;

/** A finger is the main pointer (iPad, phone): bigger targets, tap tolerance, no hover. */
export const isCoarsePointer = (): boolean => query('(pointer: coarse)');

/** Running as an installed home-screen app rather than in a browser tab. */
export const isStandaloneApp = (): boolean =>
  query('(display-mode: standalone)') || (typeof navigator !== 'undefined' && (navigator as { standalone?: boolean }).standalone === true);

/** How far (px) from a tap a map symbol still counts as tapped. */
export const tapRadiusPx = (): number => (isCoarsePointer() ? 22 : 4);

/**
 * Of point features found around a tap, the one drawn closest to it. `project` maps lon/lat to
 * screen pixels. Features without point geometry sort last.
 */
export function nearestToPoint<T extends { geometry: { type: string; coordinates?: unknown } }>(
  features: T[],
  at: { x: number; y: number },
  project: (lngLat: [number, number]) => { x: number; y: number }
): T | undefined {
  let best: T | undefined;
  let bestD = Infinity;
  for (const f of features) {
    let d = Infinity;
    if (f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates)) {
      const p = project(f.geometry.coordinates as [number, number]);
      d = (p.x - at.x) ** 2 + (p.y - at.y) ** 2;
    }
    if (best === undefined || d < bestD) {
      best = f;
      bestD = d;
    }
  }
  return best;
}
