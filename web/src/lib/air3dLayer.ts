import maplibregl from 'maplibre-gl';
import { createAirIconAtlas, type IconAtlas } from './icons';
import { TERRAIN_EXAGGERATION } from './view3d';

/**
 * 3D view: aircraft and weapons drawn at their real altitude.
 *
 * MapLibre's symbol and line layers always sit on the ground, so this custom WebGL layer draws the
 * floating icons (screen-facing, rotated to heading) and the trails (screen-width ribbons through the
 * air). Labels are HTML positioned from the same projection, and `pick` finds the icon under a click.
 *
 * Positions are uploaded relative to an origin near the data and the matrix is offset in float64 on the
 * CPU, so icons don't jitter from float32 precision when zoomed in.
 */

import { placeLabels, type ProjectedLabel } from './labelPlacement';

export interface FloatItem {
  priority?: number;
  id: string;
  kind: 'unit' | 'weapon';
  lon: number;
  lat: number;
  /** Metres above mean sea level */
  altM: number;
  /** Degrees true */
  hdg: number;
  /** Atlas icon name, e.g. fighter-blue */
  icon: string;
  /** Multiplier on the icon's base size (same as the 2D icon-size) */
  scale: number;
  selected?: boolean;
  label?: string;
  labelColor?: string;
}

export interface FloatTrail {
  /** RGBA, 0..1 */
  color: [number, number, number, number];
  /** lon, lat, metres MSL */
  points: Array<[number, number, number]>;
}

const ICON_VS = `
precision highp float;
attribute vec3 a_pos;
attribute vec2 a_corner;
attribute float a_hdg;
attribute float a_size;
attribute vec4 a_uv;
uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_bearing;
uniform float u_dpr;
varying vec2 v_uv;
void main() {
  vec4 c = u_matrix * vec4(a_pos, 1.0);
  if (c.w <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float ang = -(a_hdg - u_bearing);
  float s = sin(ang);
  float co = cos(ang);
  vec2 r = vec2(a_corner.x * co - a_corner.y * s, a_corner.x * s + a_corner.y * co);
  c.xy += r * a_size * u_dpr / u_viewport * c.w;
  v_uv = vec2(mix(a_uv.x, a_uv.z, a_corner.x * 0.5 + 0.5), mix(a_uv.w, a_uv.y, a_corner.y * 0.5 + 0.5));
  gl_Position = c;
}`;

const ICON_FS = `
precision mediump float;
uniform sampler2D u_tex;
varying vec2 v_uv;
void main() {
  vec4 t = texture2D(u_tex, v_uv);
  if (t.a < 0.02) discard;
  gl_FragColor = t;
}`;

const TRAIL_VS = `
precision highp float;
attribute vec3 a_pos;
attribute vec3 a_other;
attribute float a_side;
attribute vec4 a_color;
uniform mat4 u_matrix;
uniform vec2 u_viewport;
uniform float u_width;
varying vec4 v_color;
void main() {
  vec4 c = u_matrix * vec4(a_pos, 1.0);
  vec4 o = u_matrix * vec4(a_other, 1.0);
  if (c.w <= 0.0 || o.w <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 d = (o.xy / o.w - c.xy / c.w) * u_viewport;
  float len = length(d);
  vec2 dir = len > 0.0001 ? d / len : vec2(1.0, 0.0);
  vec2 n = vec2(-dir.y, dir.x);
  c.xy += n * a_side * u_width / u_viewport * c.w;
  v_color = a_color;
  gl_Position = c;
}`;

const TRAIL_FS = `
precision mediump float;
varying vec4 v_color;
void main() {
  gl_FragColor = vec4(v_color.rgb * v_color.a, v_color.a);
}`;

type GL = WebGLRenderingContext | WebGL2RenderingContext;

function compile(gl: GL, vs: string, fs: string): WebGLProgram {
  const make = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader error');
    return sh;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link error');
  return p;
}

/** Column-major 4x4 times a translation by (tx, ty, 0), in float64. */
function translateMatrix(m: ArrayLike<number>, tx: number, ty: number): Float64Array {
  const r = Float64Array.from(m as ArrayLike<number>);
  for (let i = 0; i < 4; i++) r[12 + i] = m[i] * tx + m[4 + i] * ty + m[12 + i];
  return r;
}

const ICON_STRIDE = 11; // pos3 corner2 hdg1 size1 uv4
const TRAIL_STRIDE = 11; // pos3 other3 side1 color4
const CORNERS: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];

export class Air3dLayer implements maplibregl.CustomLayerInterface {
  readonly id = 'air-3d';
  readonly type = 'custom' as const;
  readonly renderingMode = '3d' as const;

  private map?: maplibregl.Map;
  private atlas?: IconAtlas;
  private iconProgram?: WebGLProgram;
  private trailProgram?: WebGLProgram;
  private texture?: WebGLTexture;
  private iconBuffer?: WebGLBuffer;
  private trailBuffer?: WebGLBuffer;
  private iconCount = 0;
  private trailCount = 0;

  private items: FloatItem[] = [];
  private trails: FloatTrail[] = [];
  private labelHalo = 'rgba(7, 11, 18, 0.92)';
  private dirty = false;
  /** Mercator origin the uploaded positions are relative to */
  private origin: [number, number] = [0, 0];
  /** Relative mercator positions of each item, for labels and picking */
  private rel: Array<[number, number, number]> = [];
  /** Last projected screen positions (CSS px), for picking */
  private screen: Array<{ id: string; kind: FloatItem['kind']; x: number; y: number; r: number }> = [];

  private labelBox?: HTMLDivElement;
  private measure?: CanvasRenderingContext2D;
  private widths = new Map<string,number>();
  private labelEls = new Map<string, HTMLDivElement>();

  public setData(items: FloatItem[], trails: FloatTrail[], labelHalo: string): void {
    // Empty and still empty (the 2D view): nothing to redraw, so don't make the map repaint
    if (items.length === 0 && trails.length === 0 && this.items.length === 0 && this.trails.length === 0) return;
    this.items = items;
    this.trails = trails;
    this.labelHalo = labelHalo;
    this.dirty = true;
    this.map?.triggerRepaint();
  }

  /** The aircraft or weapon whose icon is under a point (CSS px), nearest first. */
  public pick(point: { x: number; y: number }): { id: string; kind: FloatItem['kind'] } | null {
    let best: { id: string; kind: FloatItem['kind'] } | null = null;
    let bestD = Infinity;
    for (const s of this.screen) {
      const d = Math.hypot(s.x - point.x, s.y - point.y);
      if (d <= s.r && d < bestD) {
        best = { id: s.id, kind: s.kind };
        bestD = d;
      }
    }
    return best;
  }

  onAdd(map: maplibregl.Map, gl: GL): void {
    this.map = map;
    this.atlas = createAirIconAtlas();
    this.iconProgram = compile(gl, ICON_VS, ICON_FS);
    this.trailProgram = compile(gl, TRAIL_VS, TRAIL_FS);
    this.iconBuffer = gl.createBuffer()!;
    this.trailBuffer = gl.createBuffer()!;

    this.texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.atlas.canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const box = document.createElement('div');
    box.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:1;';
    map.getCanvasContainer().appendChild(box);
    this.labelBox = box;
  }

  onRemove(_map: maplibregl.Map, gl: GL): void {
    if (this.iconProgram) gl.deleteProgram(this.iconProgram);
    if (this.trailProgram) gl.deleteProgram(this.trailProgram);
    if (this.texture) gl.deleteTexture(this.texture);
    if (this.iconBuffer) gl.deleteBuffer(this.iconBuffer);
    if (this.trailBuffer) gl.deleteBuffer(this.trailBuffer);
    this.labelBox?.remove();
    this.labelEls.clear();
    this.map = undefined;
  }

  private mercator(lon: number, lat: number, altM: number): [number, number, number] {
    const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat], altM * TERRAIN_EXAGGERATION);
    return [m.x - this.origin[0], m.y - this.origin[1], m.z];
  }

  private rebuild(gl: GL): void {
    const atlas = this.atlas!;
    const c = this.map!.getCenter();
    const o = maplibregl.MercatorCoordinate.fromLngLat(c);
    this.origin = [o.x, o.y];

    // Icons: selection rings first so they sit behind their aircraft
    this.rel = this.items.map((it) => this.mercator(it.lon, it.lat, it.altM));
    const quads: Array<{ p: [number, number, number]; hdg: number; size: number; uv: [number, number, number, number] }> = [];
    this.items.forEach((it, i) => {
      const base = (atlas.cssSize[it.icon] ?? 24) * it.scale;
      if (it.selected) quads.push({ p: this.rel[i], hdg: 0, size: base * 1.7, uv: atlas.uv['select-ring'] });
    });
    this.items.forEach((it, i) => {
      const uv = atlas.uv[it.icon];
      if (!uv) return;
      quads.push({ p: this.rel[i], hdg: (it.hdg * Math.PI) / 180, size: (atlas.cssSize[it.icon] ?? 24) * it.scale, uv });
    });
    const iconData = new Float32Array(quads.length * 6 * ICON_STRIDE);
    let k = 0;
    for (const q of quads) {
      for (const [cx, cy] of CORNERS) {
        iconData.set([q.p[0], q.p[1], q.p[2], cx, cy, q.hdg, q.size, q.uv[0], q.uv[1], q.uv[2], q.uv[3]], k);
        k += ICON_STRIDE;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.iconBuffer!);
    gl.bufferData(gl.ARRAY_BUFFER, iconData, gl.DYNAMIC_DRAW);
    this.iconCount = quads.length * 6;

    // Trails: one quad per segment, older segments fading out
    let segs = 0;
    for (const t of this.trails) segs += Math.max(0, t.points.length - 1);
    const trailData = new Float32Array(segs * 6 * TRAIL_STRIDE);
    k = 0;
    for (const t of this.trails) {
      const pts = t.points.map(([lon, lat, alt]) => this.mercator(lon, lat, alt));
      const n = pts.length;
      for (let i = 0; i < n - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const alphaA = t.color[3] * (0.15 + 0.85 * (i / (n - 1)));
        const alphaB = t.color[3] * (0.15 + 0.85 * ((i + 1) / (n - 1)));
        // A+, A-, B+ | A-, B-, B+ (at B the direction is reversed, so its sides are swapped)
        const verts: Array<[[number, number, number], [number, number, number], number, number]> = [
          [a, b, 1, alphaA], [a, b, -1, alphaA], [b, a, -1, alphaB],
          [a, b, -1, alphaA], [b, a, 1, alphaB], [b, a, -1, alphaB],
        ];
        for (const [p, other, side, alpha] of verts) {
          trailData.set([p[0], p[1], p[2], other[0], other[1], other[2], side, t.color[0], t.color[1], t.color[2], alpha], k);
          k += TRAIL_STRIDE;
        }
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer!);
    gl.bufferData(gl.ARRAY_BUFFER, trailData, gl.DYNAMIC_DRAW);
    this.trailCount = segs * 6;
    this.dirty = false;
  }

  render(gl: GL, options: maplibregl.CustomRenderMethodInput): void {
    const map = this.map;
    if (!map) return;
    if (this.dirty) this.rebuild(gl);

    const matrix64 = translateMatrix(options.defaultProjectionData.mainMatrix, this.origin[0], this.origin[1]);
    const matrix = new Float32Array(matrix64);
    const vw = gl.drawingBufferWidth;
    const vh = gl.drawingBufferHeight;
    const dpr = window.devicePixelRatio || 1;

    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const bindAttr = (program: WebGLProgram, name: string, size: number, stride: number, offset: number) => {
      const loc = gl.getAttribLocation(program, name);
      if (loc < 0) return;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, stride * 4, offset * 4);
    };
    const used: number[] = [];
    const track = (program: WebGLProgram, names: string[]) => {
      for (const n of names) {
        const loc = gl.getAttribLocation(program, n);
        if (loc >= 0) used.push(loc);
      }
    };

    if (this.trailCount > 0) {
      const p = this.trailProgram!;
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.trailBuffer!);
      bindAttr(p, 'a_pos', 3, TRAIL_STRIDE, 0);
      bindAttr(p, 'a_other', 3, TRAIL_STRIDE, 3);
      bindAttr(p, 'a_side', 1, TRAIL_STRIDE, 6);
      bindAttr(p, 'a_color', 4, TRAIL_STRIDE, 7);
      track(p, ['a_pos', 'a_other', 'a_side', 'a_color']);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, 'u_matrix'), false, matrix);
      gl.uniform2f(gl.getUniformLocation(p, 'u_viewport'), vw, vh);
      gl.uniform1f(gl.getUniformLocation(p, 'u_width'), 2 * dpr);
      gl.drawArrays(gl.TRIANGLES, 0, this.trailCount);
    }

    if (this.iconCount > 0) {
      const p = this.iconProgram!;
      gl.useProgram(p);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.iconBuffer!);
      bindAttr(p, 'a_pos', 3, ICON_STRIDE, 0);
      bindAttr(p, 'a_corner', 2, ICON_STRIDE, 3);
      bindAttr(p, 'a_hdg', 1, ICON_STRIDE, 5);
      bindAttr(p, 'a_size', 1, ICON_STRIDE, 6);
      bindAttr(p, 'a_uv', 4, ICON_STRIDE, 7);
      track(p, ['a_pos', 'a_corner', 'a_hdg', 'a_size', 'a_uv']);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture!);
      gl.uniform1i(gl.getUniformLocation(p, 'u_tex'), 0);
      gl.uniformMatrix4fv(gl.getUniformLocation(p, 'u_matrix'), false, matrix);
      gl.uniform2f(gl.getUniformLocation(p, 'u_viewport'), vw, vh);
      gl.uniform1f(gl.getUniformLocation(p, 'u_bearing'), (map.getBearing() * Math.PI) / 180);
      gl.uniform1f(gl.getUniformLocation(p, 'u_dpr'), dpr);
      gl.drawArrays(gl.TRIANGLES, 0, this.iconCount);
    }
    for (const loc of used) gl.disableVertexAttribArray(loc);

    this.updateScreen(matrix64);
  }

  /** Projects each item to CSS pixels for labels and picking. */
  private updateScreen(m: Float64Array): void {
    const canvas = this.map!.getCanvas();
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const atlas = this.atlas!;
    const screen: Air3dLayer['screen'] = [];
    const seen = new Set<string>();
    const labels:ProjectedLabel[]=[];
    const byKey=new Map<string,FloatItem>();
    this.measure ??= document.createElement('canvas').getContext('2d') ?? undefined;
    if (this.measure) this.measure.font='600 12px "Open Sans",system-ui,sans-serif';
    if(this.widths.size>4096) this.widths.clear();
    this.items.forEach((it, i) => {
      const [x, y, z] = this.rel[i] ?? [0, 0, 0];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0) return;
      const sx = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw) * 0.5 + 0.5;
      const sy = 0.5 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / cw) * 0.5;
      const px = sx * w;
      const py = sy * h;
      const half = ((atlas.cssSize[it.icon] ?? 24) * it.scale) / 2;
      screen.push({ id: it.id, kind: it.kind, x: px, y: py, r: Math.max(10, half) });
      if (!it.label || px < -200 || px > w + 200 || py < -100 || py > h + 100) return;
      const id=it.kind+':'+it.id;
      const lines=it.label.split('\n');
      const max=Math.max(...lines.map(line=>{
        let width=this.widths.get(line);
        if(width===undefined) {
          width=this.measure?.measureText(line).width ?? line.length*12;
          this.widths.set(line,width);
        }
        return width;
      }));
      labels.push({id,x:px,y:py,offset:half+3,width:Math.ceil(max)+10,height:lines.length*15+6,
        priority:it.selected?0:it.priority??4});
      byKey.set(id,it);
    });
    for(const [id,box] of placeLabels(labels,w,h)) {
      const it=byKey.get(id)!;
      seen.add(id);
      let el = this.labelEls.get(id);
      if (!el) {
        el = document.createElement('div');
        el.style.cssText =
          'position:absolute;left:0;top:0;white-space:pre;text-align:center;font:600 12px/1.25 "Open Sans",system-ui,sans-serif;will-change:transform;';
        this.labelBox?.appendChild(el);
        this.labelEls.set(id, el);
      }
      if (el.textContent !== it.label) el.textContent = it.label!;
      el.style.color = it.labelColor ?? '#e2e8f0';
      const halo = this.labelHalo;
      el.style.textShadow = `0 0 2px ${halo}, 0 0 2px ${halo}, 0 0 3px ${halo}`;
      el.style.transform = `translate(${box.left+5}px, ${box.top+3}px)`;
    }
    for (const [id, el] of this.labelEls) {
      if (!seen.has(id)) {
        el.remove();
        this.labelEls.delete(id);
      }
    }
    this.screen = screen;
  }
}
