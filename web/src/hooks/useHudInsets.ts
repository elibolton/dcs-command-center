import { useLayoutEffect, type RefObject } from 'react';

const GAP = 8;
/** Room a detail panel needs before the map's zoom buttons give way to it */
const PANEL_MIN = 160;

/**
 * Keeps CSS variables on the map frame in step with the floating bars, so side panels always
 * start below the top bar (and the cockpit strip) and stop above the bottom controls, whatever
 * the screen size, the font size or how many lines a bar has wrapped onto.
 *
 *   --hud-top     where the cockpit strip goes (just under the top bar)
 *   --panel-top   where the side columns start (under the top bar and the cockpit strip)
 *   --hud-bottom  room the bottom stack (replay, ruler, coordinates) takes, from the bottom edge
 *   --ctl-h       height of the map's own buttons in the bottom-right corner
 *
 * It also sets `hud-tight` on the frame when the map's zoom buttons and scale bar have no room
 * (see index.css), and takes it off again once there is.
 */
export function useHudInsets(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    let frame = 0;
    let observed: Element[] = [];
    let fullControls = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    const set = (name: string, px: number) => {
      const value = `${Math.max(0, Math.round(px))}px`;
      if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
    };

    function measure() {
      frame = 0;
      const q = (s: string) => root!.querySelector<HTMLElement>(s);
      const header = q('[data-hud="header"]');
      const strip = q('[data-hud="strip"]');
      const bottom = q('[data-hud="bottom"]');
      const controls = q('.maplibregl-ctrl-bottom-right');
      const detailOpen = Boolean(q('[data-hud="right"]')?.childElementCount);
      const now = [root!, header, strip, bottom, controls].filter((el): el is HTMLElement => Boolean(el));
      if (now.length !== observed.length || now.some((el, i) => el !== observed[i])) {
        resize.disconnect();
        now.forEach((el) => resize.observe(el));
        observed = now;
      }
      const box = root!.getBoundingClientRect();
      const below = (el: HTMLElement | null) => (el ? el.getBoundingClientRect().bottom - box.top : 0);
      const headerBottom = below(header);
      const panelTop = Math.max(headerBottom, below(strip)) + GAP;
      const bottomInset = bottom ? box.bottom - bottom.getBoundingClientRect().top + GAP : GAP;
      set('--hud-top', headerBottom + GAP);
      set('--panel-top', panelTop);
      set('--hud-bottom', bottomInset);
      // The map's zoom buttons give way when they would reach up into the top bars, or squeeze
      // an open detail panel (unit, weapon, zone, Foothold) down to almost nothing
      const controlsHeight = controls ? controls.getBoundingClientRect().height : 0;
      const tight = root!.classList.contains('hud-tight');
      if (!tight) fullControls = controlsHeight;
      const shouldBeTight =
        box.height - panelTop - bottomInset < fullControls + GAP + (detailOpen ? PANEL_MIN : 0);
      if (shouldBeTight !== tight) {
        root!.classList.toggle('hud-tight', shouldBeTight);
        schedule();
      }
      set('--ctl-h', controlsHeight);
    }

    // Bars come and go (cockpit strip, replay, ruler) and the map adds its buttons after loading
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true });
    window.addEventListener('resize', schedule);
    measure();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [ref]);
}
