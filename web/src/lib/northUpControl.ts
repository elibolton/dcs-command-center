import type maplibregl from 'maplibre-gl';

/**
 * Compass button: the needle always points to true north, and clicking it (or pressing N) turns the
 * map back to north up. Tilt is kept, so the 3D view stays 3D.
 */
export class NorthUpControl implements maplibregl.IControl {
  private map?: maplibregl.Map;
  private container?: HTMLDivElement;
  private button?: HTMLButtonElement;
  private needle?: SVGGElement;

  private readonly onRotate = () => this.update();
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key !== 'n' && e.key !== 'N') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    // Only when the map is on screen
    if (!this.map || this.map.getContainer().offsetParent === null) return;
    this.northUp();
  };

  onAdd(map: maplibregl.Map): HTMLElement {
    this.map = map;
    const container = document.createElement('div');
    container.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    const button = document.createElement('button');
    button.type = 'button';
    button.title = 'North up (N)';
    button.setAttribute('aria-label', 'Rotate map to north up');
    button.style.cssText = 'display:flex;align-items:center;justify-content:center;';
    button.innerHTML = `
      <svg width="22" height="22" viewBox="-11 -11 22 22" aria-hidden="true">
        <g class="needle">
          <path d="M0,-9 L3.4,0 L-3.4,0 Z" fill="#ef4444" />
          <path d="M0,9 L3.4,0 L-3.4,0 Z" fill="#94a3b8" />
          <text x="0" y="-5.2" text-anchor="middle" font-size="5.5" font-weight="700" fill="#fff" font-family="system-ui,sans-serif">N</text>
        </g>
      </svg>`;
    button.addEventListener('click', () => this.northUp());
    container.appendChild(button);
    this.container = container;
    this.button = button;
    this.needle = button.querySelector('g.needle') as SVGGElement;
    map.on('rotate', this.onRotate);
    window.addEventListener('keydown', this.onKey);
    this.update();
    return container;
  }

  onRemove(): void {
    this.map?.off('rotate', this.onRotate);
    window.removeEventListener('keydown', this.onKey);
    this.container?.remove();
    this.map = undefined;
  }

  private northUp(): void {
    this.map?.easeTo({ bearing: 0, duration: 450 });
  }

  private update(): void {
    if (!this.map || !this.needle || !this.button) return;
    const bearing = this.map.getBearing();
    this.needle.setAttribute('transform', `rotate(${-bearing})`);
    // Highlight the button while the map is rotated, so it reads as "click to fix"
    const rotated = Math.abs(bearing) > 0.5;
    this.button.style.boxShadow = rotated ? 'inset 0 0 0 2px rgba(251, 191, 36, 0.75)' : '';
    this.button.title = rotated ? `Map rotated ${Math.round(bearing)}° — click for north up (N)` : 'North up (N)';
  }
}
