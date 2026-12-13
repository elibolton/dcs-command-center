/**
 * How often the live map redraws moving things. Every redraw hands the moving units to MapLibre, which
 * re-indexes them and repaints the map two or three times: that is what drains an iPad's battery and
 * keeps a laptop's fans on. So redraw only as often as the fastest thing moves on screen: zoomed out
 * to a whole theater, even a jet crosses less than a pixel a second.
 */

export interface FrameRateInput {
  /** Screen speed (CSS px per second) of the fastest thing moving, or null when nothing moves */
  pxPerSec: number | null;
  /** WebGL without a GPU (software rendering): every frame is expensive */
  softwareGl: boolean;
  /** Touch device (iPad, phone): usually on battery */
  touch: boolean;
  /** Battery saver: redraw at most twice a second, as often as new positions arrive (aircraft hop) */
  batterySaver?: boolean;
}

/** Battery saver's rate: the server sends new positions twice a second */
export const BATTERY_SAVER_MS = 500;

/** Move at most this far on screen between redraws: smooth to the eye, without redrawing still pixels */
const MAX_STEP_PX = 0.75;
/** Redraw at least this often while anything moves, so headings and labels keep up */
const SLOWEST_MS = 1000;

/** Milliseconds between redraws, or null when there is nothing to animate. */
export function drawIntervalMs({ pxPerSec, softwareGl, touch, batterySaver }: FrameRateInput): number | null {
  if (pxPerSec === null) return null;
  const fastest = batterySaver ? BATTERY_SAVER_MS : softwareGl ? 250 : touch ? 50 : 33;
  if (pxPerSec <= 0) return SLOWEST_MS;
  const ms = (MAX_STEP_PX / pxPerSec) * 1000;
  return Math.round(Math.min(SLOWEST_MS, Math.max(fastest, ms)));
}
