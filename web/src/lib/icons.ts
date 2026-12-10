import type maplibregl from 'maplibre-gl';
import { Coalition } from '../types';

const COALITION_COLORS: Record<Coalition, { fill: string; stroke: string; glow: string }> = {
  blue: { fill: '#38bdf8', stroke: '#0c4a6e', glow: 'rgba(56, 189, 248, 0.45)' },
  red: { fill: '#f87171', stroke: '#7f1d1d', glow: 'rgba(248, 113, 113, 0.45)' },
  neutral: { fill: '#cbd5e1', stroke: '#334155', glow: 'rgba(203, 213, 225, 0.35)' },
};

function createCanvasImage(size: number, draw: (ctx: CanvasRenderingContext2D, s: number) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, size);
  return ctx.getImageData(0, 0, size, size);
}

function drawFighter(ctx: CanvasRenderingContext2D, s: number, fill: string, stroke: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  // Sleek F10-style fighter jet pointing UP (0 deg north)
  ctx.moveTo(0, -s * 0.40);
  ctx.lineTo(s * 0.08, -s * 0.14);
  ctx.lineTo(s * 0.38, s * 0.08);
  ctx.lineTo(s * 0.38, s * 0.17);
  ctx.lineTo(s * 0.09, s * 0.10);
  ctx.lineTo(s * 0.07, s * 0.25);
  ctx.lineTo(s * 0.20, s * 0.34);
  ctx.lineTo(s * 0.20, s * 0.40);
  ctx.lineTo(0, s * 0.33);
  ctx.lineTo(-s * 0.20, s * 0.40);
  ctx.lineTo(-s * 0.20, s * 0.34);
  ctx.lineTo(-s * 0.07, s * 0.25);
  ctx.lineTo(-s * 0.09, s * 0.10);
  ctx.lineTo(-s * 0.38, s * 0.17);
  ctx.lineTo(-s * 0.38, s * 0.08);
  ctx.lineTo(-s * 0.08, -s * 0.14);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.4;
  ctx.lineJoin = 'round';
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawSupportPlane(ctx: CanvasRenderingContext2D, s: number, fill: string, stroke: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.40);
  ctx.lineTo(s * 0.07, -s * 0.16);
  ctx.lineTo(s * 0.42, s * 0.02);
  ctx.lineTo(s * 0.42, s * 0.10);
  ctx.lineTo(s * 0.07, s * 0.04);
  ctx.lineTo(s * 0.06, s * 0.26);
  ctx.lineTo(s * 0.22, s * 0.34);
  ctx.lineTo(s * 0.22, s * 0.39);
  ctx.lineTo(0, s * 0.34);
  ctx.lineTo(-s * 0.22, s * 0.39);
  ctx.lineTo(-s * 0.22, s * 0.34);
  ctx.lineTo(-s * 0.06, s * 0.26);
  ctx.lineTo(-s * 0.07, s * 0.04);
  ctx.lineTo(-s * 0.42, s * 0.10);
  ctx.lineTo(-s * 0.42, s * 0.02);
  ctx.lineTo(-s * 0.07, -s * 0.16);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.2;
  ctx.fill();
  ctx.stroke();

  // AWACS / heavy center disc
  ctx.beginPath();
  ctx.arc(0, s * 0.04, s * 0.10, 0, Math.PI * 2);
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawHeli(ctx: CanvasRenderingContext2D, s: number, fill: string, stroke: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  // Rotor blades X
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(-s * 0.26, -s * 0.26);
  ctx.lineTo(s * 0.26, s * 0.26);
  ctx.moveTo(s * 0.26, -s * 0.26);
  ctx.lineTo(-s * 0.26, s * 0.26);
  ctx.stroke();

  // Fuselage + tail boom
  ctx.beginPath();
  ctx.ellipse(0, -s * 0.04, s * 0.12, s * 0.20, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.2;
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(0, s * 0.14);
  ctx.lineTo(0, s * 0.37);
  ctx.moveTo(-s * 0.10, s * 0.34);
  ctx.lineTo(s * 0.10, s * 0.34);
  ctx.strokeStyle = fill;
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.restore();
}

function drawGround(ctx: CanvasRenderingContext2D, s: number, fill: string, stroke: string, isSam: boolean) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  if (isSam) {
    // NATO SAM dome/triangle emblem
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.34);
    ctx.lineTo(s * 0.34, s * 0.28);
    ctx.lineTo(-s * 0.34, s * 0.28);
    ctx.closePath();
    ctx.fillStyle = '#0f172a';
    ctx.fill();
    ctx.strokeStyle = fill;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, s * 0.08, s * 0.09, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  } else {
    // NATO armored box
    const w = s * 0.56;
    const h = s * 0.38;
    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = fill;
    ctx.lineWidth = 3;
    ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeRect(-w / 2, -h / 2, w, h);
    ctx.beginPath();
    ctx.ellipse(0, 0, w * 0.28, h * 0.28, 0, 0, Math.PI * 2);
    ctx.strokeStyle = fill;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    ctx.strokeStyle = stroke;
  }
  ctx.restore();
}

function drawShip(ctx: CanvasRenderingContext2D, s: number, fill: string, stroke: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.38);
  ctx.lineTo(s * 0.16, -s * 0.12);
  ctx.lineTo(s * 0.16, s * 0.34);
  ctx.lineTo(-s * 0.16, s * 0.34);
  ctx.lineTo(-s * 0.16, -s * 0.12);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 2.4;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawWeapon(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.36);
  ctx.lineTo(s * 0.14, s * 0.12);
  ctx.lineTo(0, s * 0.02);
  ctx.lineTo(-s * 0.14, s * 0.12);
  ctx.closePath();
  ctx.fillStyle = '#fbbf24';
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawAirbase(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.30, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.fill();
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2.8;
  ctx.stroke();

  // Runway bar
  ctx.save();
  ctx.rotate(-Math.PI / 4);
  ctx.fillStyle = fill;
  ctx.fillRect(-s * 0.05, -s * 0.22, s * 0.10, s * 0.44);
  ctx.restore();
  ctx.restore();
}

function drawBullseye(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2.2;
  for (const r of [0.12, 0.24, 0.36]) {
    ctx.beginPath();
    ctx.arc(0, 0, s * r, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-s * 0.44, 0);
  ctx.lineTo(s * 0.44, 0);
  ctx.moveTo(0, -s * 0.44);
  ctx.lineTo(0, s * 0.44);
  ctx.stroke();
  ctx.restore();
}

function drawMark(ctx: CanvasRenderingContext2D, s: number, fill: string) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.34);
  ctx.lineTo(s * 0.28, 0);
  ctx.lineTo(0, s * 0.34);
  ctx.lineTo(-s * 0.28, 0);
  ctx.closePath();
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.fill();
  ctx.strokeStyle = fill;
  ctx.lineWidth = 2.8;
  ctx.stroke();
  ctx.restore();
}

function drawJtacLaser(ctx: CanvasRenderingContext2D, s: number) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.strokeStyle = '#34d399';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.28, 0, Math.PI * 2);
  ctx.stroke();
  // Crosshair ticks
  ctx.beginPath();
  ctx.moveTo(-s * 0.42, 0);
  ctx.lineTo(-s * 0.16, 0);
  ctx.moveTo(s * 0.16, 0);
  ctx.lineTo(s * 0.42, 0);
  ctx.moveTo(0, -s * 0.42);
  ctx.lineTo(0, -s * 0.16);
  ctx.moveTo(0, s * 0.16);
  ctx.lineTo(0, s * 0.42);
  ctx.stroke();
  // Center laser dot
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.08, 0, Math.PI * 2);
  ctx.fillStyle = '#34d399';
  ctx.fill();
  ctx.restore();
}

function drawCsarBeacon(ctx: CanvasRenderingContext2D, s: number) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  ctx.beginPath();
  ctx.arc(0, 0, s * 0.34, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(249, 115, 22, 0.22)';
  ctx.fill();
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 3;
  ctx.stroke();
  // Rescue cross
  ctx.fillStyle = '#fed7aa';
  ctx.fillRect(-s * 0.07, -s * 0.20, s * 0.14, s * 0.40);
  ctx.fillRect(-s * 0.20, -s * 0.07, s * 0.40, s * 0.14);
  ctx.restore();
}

function drawCtldCrate(ctx: CanvasRenderingContext2D, s: number) {
  ctx.save();
  ctx.translate(s / 2, s / 2);
  const w = s * 0.44;
  ctx.fillStyle = 'rgba(250, 204, 21, 0.22)';
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 2.4;
  ctx.fillRect(-w / 2, -w / 2, w, w);
  ctx.strokeRect(-w / 2, -w / 2, w, w);
  ctx.beginPath();
  ctx.moveTo(-w / 2, -w / 2);
  ctx.lineTo(w / 2, w / 2);
  ctx.moveTo(w / 2, -w / 2);
  ctx.lineTo(-w / 2, w / 2);
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

export function registerTacticalIcons(map: maplibregl.Map): void {
  const size = 48;
  const coalitions: Coalition[] = ['blue', 'red', 'neutral'];

  const add = (id: string, data: ImageData) => {
    if (!map.hasImage(id)) {
      map.addImage(id, data, { pixelRatio: 2 });
    }
  };

  add('jtac-laser', createCanvasImage(44, (ctx, s) => drawJtacLaser(ctx, s)));
  add('csar-beacon', createCanvasImage(44, (ctx, s) => drawCsarBeacon(ctx, s)));
  add('ctld-crate', createCanvasImage(36, (ctx, s) => drawCtldCrate(ctx, s)));

  for (const c of coalitions) {
    const { fill, stroke } = COALITION_COLORS[c];
    add(`fighter-${c}`, createCanvasImage(size, (ctx, s) => drawFighter(ctx, s, fill, stroke)));
    add(`support-${c}`, createCanvasImage(size, (ctx, s) => drawSupportPlane(ctx, s, fill, stroke)));
    add(`heli-${c}`, createCanvasImage(size, (ctx, s) => drawHeli(ctx, s, fill, stroke)));
    add(`ground-${c}`, createCanvasImage(size, (ctx, s) => drawGround(ctx, s, fill, stroke, false)));
    add(`sam-${c}`, createCanvasImage(size, (ctx, s) => drawGround(ctx, s, fill, stroke, true)));
    add(`ship-${c}`, createCanvasImage(size, (ctx, s) => drawShip(ctx, s, fill, stroke)));
    add(`weapon-${c}`, createCanvasImage(36, (ctx, s) => drawWeapon(ctx, s, fill)));
    add(`airbase-${c}`, createCanvasImage(40, (ctx, s) => drawAirbase(ctx, s, fill)));
    add(`bullseye-${c}`, createCanvasImage(48, (ctx, s) => drawBullseye(ctx, s, fill)));
    add(`mark-${c}`, createCanvasImage(36, (ctx, s) => drawMark(ctx, s, fill)));
  }
}

/** Icons for the 3D view's floating aircraft and weapons, packed into one texture. */
export interface IconAtlas {
  canvas: HTMLCanvasElement;
  /** Texture rectangle per icon: u0, v0, u1, v1 (v0 = top) */
  uv: Record<string, [number, number, number, number]>;
  /** Drawn size in CSS pixels at icon-size 1 (same as the 2D symbols: images are 2x) */
  cssSize: Record<string, number>;
}

export function createAirIconAtlas(): IconAtlas {
  const cell = 48;
  const cols = 5;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const uv: IconAtlas['uv'] = {};
  const cssSize: IconAtlas['cssSize'] = {};
  let i = 0;
  const put = (name: string, drawSize: number, draw: (c: CanvasRenderingContext2D, s: number) => void) => {
    const x = (i % cols) * cell;
    const y = Math.floor(i / cols) * cell;
    i++;
    ctx.save();
    ctx.translate(x, y);
    draw(ctx, drawSize);
    ctx.restore();
    uv[name] = [x / size, y / size, (x + drawSize) / size, (y + drawSize) / size];
    cssSize[name] = drawSize / 2;
  };
  for (const c of ['blue', 'red', 'neutral'] as Coalition[]) {
    const { fill, stroke } = COALITION_COLORS[c];
    put(`fighter-${c}`, 48, (cx, s) => drawFighter(cx, s, fill, stroke));
    put(`support-${c}`, 48, (cx, s) => drawSupportPlane(cx, s, fill, stroke));
    put(`heli-${c}`, 48, (cx, s) => drawHeli(cx, s, fill, stroke));
    put(`weapon-${c}`, 36, (cx, s) => drawWeapon(cx, s, fill));
  }
  // Selection highlight, drawn behind the selected aircraft
  put('select-ring', 48, (cx, s) => {
    cx.beginPath();
    cx.arc(s / 2, s / 2, s * 0.44, 0, Math.PI * 2);
    cx.strokeStyle = '#fde047';
    cx.lineWidth = 3;
    cx.stroke();
  });
  return { canvas, uv, cssSize };
}
