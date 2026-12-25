import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Vehicle } from '../sim/vehicle';
import { glowTexture, shadowTexture } from './textures';
import type { Quality } from './quality';

/**
 * Original sports car, lofted in code. Model space: +Z forward, +X left, y = 0 on the road.
 * The body is a grid of cross-sections; lights, vents and shut lines are patches laid
 * on the same surface so they follow its curvature exactly.
 */
type Curve = (z: number) => number;
/** Monotone cubic through control points (no overshoot, so no lumps in the bodywork). */
function curve(pts: [number, number][]): Curve {
  const n = pts.length, d = pts.slice(1).map((p, i) => (p[1] - pts[i][1]) / (p[0] - pts[i][0]));
  const m = pts.map((_, i) => (i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])));
  return (z) => {
    if (z <= pts[0][0]) return pts[0][1];
    if (z >= pts[n - 1][0]) return pts[n - 1][1];
    let i = 0; while (z > pts[i + 1][0]) i++;
    const h = pts[i + 1][0] - pts[i][0], t = (z - pts[i][0]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * pts[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (3 * t2 - 2 * t3) * pts[i + 1][1] + (t3 - t2) * h * m[i + 1];
  };
}

const AXLES = [1.36, -1.29], WHEEL_Y = 0.34, ARCH = 0.405, TAIL = -2.16, NOSE = 2.3;
const width = curve([[-2.16, 0.8], [-2.02, 0.9], [-1.8, 0.98], [-1.29, 1.035], [-0.6, 0.93], [0.1, 0.89], [0.7, 0.92], [1.36, 1.005], [1.8, 0.95], [2.1, 0.82], [2.24, 0.66], [2.3, 0.56]]);
const shoulder = curve([[-2.16, 0.9], [-1.9, 0.94], [-1.35, 0.95], [-0.8, 0.88], [0, 0.81], [0.7, 0.8], [1.3, 0.8], [1.75, 0.7], [2.1, 0.59], [2.3, 0.5]]);
const deck = curve([[-2.16, 0.94], [-1.8, 0.97], [-1.2, 0.95], [-0.4, 0.88], [0.6, 0.84], [1.1, 0.77], [1.6, 0.67], [2.1, 0.56], [2.3, 0.49]]);
const sill = curve([[-2.16, 0.44], [-1.95, 0.34], [-1.7, 0.21], [0, 0.17], [1.8, 0.17], [2.15, 0.2], [2.3, 0.24]]);
const SIDE = 0.56; // share of the section parameter spent on the flank

function bottom(z: number) {
  let y = sill(z);
  for (const a of AXLES) { const d = Math.abs(z - a); if (d < ARCH) y = Math.max(y, WHEEL_Y + Math.sqrt(ARCH * ARCH - d * d)); }
  return y;
}
const bump = (x: number, c: number, w: number) => Math.exp(-(((x - c) / w) ** 2));

/** Point on the left half of the body: v = 0 at the sill, 1 on the centreline. */
function body(z: number, v: number): [number, number] {
  const w = width(z), sh = shoulder(z), lip = sh - 0.035;
  if (v <= SIDE) {
    const y = bottom(z) + (lip - bottom(z)) * (v / SIDE);
    const t = (y - 0.17) / (lip - 0.17);
    const tuck = 0.05 * (1 - Math.min(1, t * 3)) ** 2;
    const scoop = 0.05 * bump(z, -0.35, 0.65) * bump(t, 0.42, 0.24);
    const over = 0.07 * Math.max(0, t - 0.72) ** 2 / 0.0784 * 0.6;
    return [w - tuck - scoop - over, y];
  }
  const u = (v - SIDE) / (1 - SIDE), xs = w - 0.042;
  const crest = 0.03 * Math.sin(Math.min(1, u / 0.36) * Math.PI) * (0.4 + bump(z, 1.36, 0.5) + bump(z, -1.29, 0.5));
  const e = 1 - (1 - Math.min(1, u / 0.5)) ** 2;
  return [xs * (1 - u), lip + (deck(z) + 0.02 * u - lip) * e + crest];
}

const roof = curve([[-1.78, 0.955], [-1.35, 1.03], [-0.85, 1.11], [-0.35, 1.16], [0.0, 1.155], [0.3, 1.095], [0.62, 0.98], [0.98, 0.8]]);
const cabinW = curve([[-1.78, 0.56], [-1.1, 0.74], [-0.3, 0.79], [0.4, 0.77], [0.98, 0.66]]);
/** Glasshouse section: 0 at the beltline, 0.5 at the cant rail, 1 on the centreline. */
function cabin(z: number, v: number): [number, number] {
  const base = 0.76, h = roof(z), w = cabinW(z), top = w * 0.74, rail = base + (h - base) * 0.88;
  if (v <= 0.5) { const t = v / 0.5; return [w + (top - w) * t + 0.022 * Math.sin(t * Math.PI), base + (rail - base) * t]; }
  const u = (v - 0.5) / 0.5;
  return [top * (1 - u), rail + (h - rail) * (1 - (1 - u) ** 2.2)];
}

type Section = (z: number, v: number) => [number, number];
/** Mirror-symmetric loft. `pick` sorts each cell into a named surface. */
function loft(sec: Section, zs: number[], vs: number[], pick: (z: number, v: number) => string, caps: boolean) {
  const pos: number[] = [], groups: Record<string, number[]> = {};
  const nv = vs.length * 2 - 1;
  for (const z of zs) {
    for (let j = 0; j < nv; j++) {
      const left = j < vs.length, v = left ? vs[j] : vs[nv - 1 - j];
      const [x, y] = sec(z, v);
      pos.push(left ? x : -x, y, z);
    }
  }
  for (let i = 0; i < zs.length - 1; i++) for (let j = 0; j < nv - 1; j++) {
    const jj = j < vs.length - 1 ? j : nv - 2 - j;
    const g = (groups[pick((zs[i] + zs[i + 1]) / 2, (vs[jj] + vs[jj + 1]) / 2)] ??= []);
    const a = i * nv + j, b = a + 1, c = a + nv, d = c + 1;
    g.push(a, b, c, b, d, c);
  }
  const full = new THREE.BufferGeometry();
  full.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  full.setIndex(Object.values(groups).flat());
  full.computeVertexNormals();
  const out: Record<string, THREE.BufferGeometry> = {};
  for (const [k, idx] of Object.entries(groups)) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', full.attributes.position); g.setAttribute('normal', full.attributes.normal);
    g.setIndex(idx); out[k] = g.toNonIndexed();
  }
  if (caps) for (const [i, s] of [[0, -1], [zs.length - 1, 1]] as const) {
    const q = new THREE.BufferGeometry(), p: number[] = [], n: number[] = [];
    for (let j = 0; j < vs.length - 1; j++) {
      const [xa, ya] = sec(zs[i], vs[j]), [xb, yb] = sec(zs[i], vs[j + 1]);
      const A = [xa, ya, zs[i]], B = [xb, yb, zs[i]], C = [-xb, yb, zs[i]], D = [-xa, ya, zs[i]];
      for (const t of s > 0 ? [A, B, C, A, C, D] : [A, C, B, A, D, C]) { p.push(...t); n.push(0, 0, s); }
    }
    q.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); q.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    out.paint = mergeGeometries([out.paint, q])!;
  }
  return out;
}

/** A panel following a lofted surface, raised slightly, on both sides of the car. */
function patch(sec: Section, z0: number, z1: number, v0: Curve | number, v1: Curve | number, off: number, nz = 14, nv = 5) {
  const p: number[] = [], idx: number[] = [];
  const V = (c: Curve | number, t: number) => (typeof c === 'number' ? c : c(t));
  const at = (z: number, v: number) => { const [x, y] = sec(z, v); return new THREE.Vector3(x, y, z); };
  for (const side of [1, -1]) {
    const o = p.length / 3;
    for (let i = 0; i <= nz; i++) for (let j = 0; j <= nv; j++) {
      const t = i / nz, z = z0 + (z1 - z0) * t, v = V(v0, t) + (V(v1, t) - V(v0, t)) * (j / nv), e = 0.004;
      const c = at(z, v), n = at(z, v + e).sub(at(z, v - e)).cross(at(z + e, v).sub(at(z - e, v))).normalize();
      c.addScaledVector(n, off); p.push(c.x * side, c.y, c.z);
    }
    for (let i = 0; i < nz; i++) for (let j = 0; j < nv; j++) {
      const a = o + i * (nv + 1) + j, b = a + 1, c = a + nv + 1, d = c + 1;
      if (side > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g.toNonIndexed();
}

const strip = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
const box = (w: number, h: number, l: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) =>
  strip(new THREE.BoxGeometry(w, h, l).applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1))));
const both = (f: (s: number) => THREE.BufferGeometry) => [f(1), f(-1)];
const range = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

/** Original graphic, evaluated in model space so it wraps the body without UVs. */
const LIVERY = `#include <common>
varying vec3 vP; uniform float livery, seed;
float lh(vec2 p){ p += seed; return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
vec3 paintJob(vec3 base, vec3 p) {
  float s = p.z + p.y * 0.9;                                  // raked forward
  // Blades sweeping back from the door, widening until they cover the tail
  float q = (p.z + p.y * 1.25) * 1.9 + seed * 0.37, w = fwidth(q) + 1e-4, id = floor(q), f = fract(q);
  float fill = clamp(0.30 - p.z * 0.62 + (lh(vec2(id, 2.0)) - 0.5) * 0.25, 0.0, 0.8);
  float blade = smoothstep(0.0, w, f) * (1.0 - smoothstep(fill - w, fill, f)) + step(1.0, fill);
  float low = 0.30 + 0.10 * lh(vec2(id, 7.0)), lw = fwidth(p.y) + 1e-4;
  float shard = clamp(blade, 0.0, 1.0) * smoothstep(low - lw, low + lw, p.y) * step(p.y, 0.9) * step(0.55, abs(p.x)) * step(p.z, 0.55);
  float band = step(abs(abs(s - 0.35) - 0.0), 0.075) + step(abs(s - 0.12), 0.03);
  float flank = step(0.6, abs(p.x)) * step(p.y, 0.86);
  float spine = step(abs(p.x - 0.23), 0.085) + step(abs(p.x - 0.07), 0.02);
  float top = step(0.45, p.y) * (1.0 - flank);
  vec3 white = mix(vec3(0.78, 0.79, 0.8), vec3(0.03), step(2.5, seed)), red = seed < 0.5 ? vec3(0.78,0.035,0.03) : seed < 1.5 ? vec3(0.02,0.42,0.62) : seed < 2.5 ? vec3(0.95,0.52,0.02) : seed < 3.5 ? vec3(0.75,0.78,0.80) : vec3(0.05,0.55,0.25);
  vec3 c = mix(base, white, shard);
  c = mix(c, red, clamp(step(0.74, lh(vec2(id, 11.0))) * shard + band * flank + spine * top, 0.0, 1.0));
  return mix(base, c, livery);
}`;

type MatName = 'paint' | 'glass' | 'black' | 'metal' | 'rim' | 'tyre' | 'caliper' | 'head' | 'tail' | 'reverse';
let MODEL: Partial<Record<MatName, THREE.BufferGeometry>> | null = null; // built once, shared by every car
function shellParts() {
  const parts: Partial<Record<MatName, THREE.BufferGeometry[]>> = {};
  const put = (m: MatName, ...g: THREE.BufferGeometry[]) => (parts[m] ??= []).push(...g);

  // Body shell: stations cluster at the arch edges, where the lower edge is steepest
  const zs = new Set<number>(range(TAIL, NOSE, 60));
  for (const a of AXLES) for (let i = 0; i <= 22; i++) zs.add(a - Math.cos((i / 22) * Math.PI) * ARCH);
  const stations = [...zs].sort((a, b) => a - b).filter((z, i, l) => i === 0 || z - l[i - 1] > 1e-4);
  const shell = loft(body, stations, [...range(0, SIDE, 20), ...range(SIDE, 1, 14).slice(1)], () => 'paint', true);
  put('paint', shell.paint);

  // Glasshouse
  const cab = loft(cabin, [...range(-1.78, -1.02, 9), ...range(-1.0, 0.16, 14), ...range(0.18, 0.98, 10)],
    [0, 0.05, 0.12, 0.25, 0.38, 0.45, 0.5, 0.56, 0.62, 0.7, 0.8, 0.9, 1], (z, v) => {
      if (v < 0.05) return 'black';
      if (z > 0.17) return v > 0.45 && v < 0.56 ? 'paint' : v < 0.45 && z > 0.62 ? 'black' : 'glass';     // windscreen, A-pillars
      if (z > -1.01) return v > 0.45 ? 'paint' : 'glass';                                                   // roof, side glass
      return v < 0.62 ? 'paint' : v < 0.7 ? 'black' : 'glass';                                              // C-pillars, rear screen
    }, false);
  for (const [k, g] of Object.entries(cab)) put(k as MatName, g);
  put('black', patch(cabin, -0.42, -0.36, 0.05, 0.45, 0.004, 1, 8));

  // Lamps and surface details
  put('black', patch(body, 1.72, 2.225, (t) => 0.47 + t * 0.03, (t) => 0.68 - t * 0.06, 0.006, 24, 16));
  put('head', patch(body, 1.78, 2.2, (t) => 0.535 + t * 0.015, (t) => 0.575 + t * 0.012, 0.012, 24, 6), patch(body, 2.02, 2.2, 0.6, 0.63, 0.012, 6, 4));
  put('black', patch(body, -0.86, -0.5, (t) => 0.22 + t * 0.09, (t) => 0.46 - t * 0.1, 0.01, 24, 20));                 // side intake
  put('black', patch(body, 0.62, 0.628, 0.02, SIDE, 0.003, 1, 14), patch(body, -0.5, -0.492, 0.02, SIDE, 0.003, 1, 14)); // door
  put('black', patch(body, 1.0, 1.5, (t) => 0.78 + t * 0.03, (t) => 0.83 + t * 0.005, 0.009, 24, 12));                // bonnet vents
  put('black', patch(body, -0.8, 0.85, 0, 0.1, 0.014, 40, 8));                                                // sill skirt
  put('metal', ...both((s) => box(0.012, 0.018, 0.16, s * 0.893, 0.68, -0.24)));

  // Nose
  put('black', box(1.02, 0.15, 0.05, 0, 0.33, 2.29), box(0.7, 0.05, 0.05, 0, 0.225, 2.3), box(1.6, 0.014, 0.34, 0, 0.145, 2.14), ...both((s) => box(0.012, 0.075, 0.2, s * 0.8, 0.185, 2.1)),
    ...both((s) => box(0.24, 0.19, 0.2, s * 0.62, 0.33, 2.17, 0, s * 0.62)), ...both((s) => box(0.012, 0.012, 0.26, s * 0.76, 0.33, 2.12)));
  for (const s of [-1, 1]) for (const [y, l] of [[0.34, 0.26], [0.44, 0.2]]) put('black', box(0.13, 0.01, l, s * 0.9, y, 1.98, -0.28, s * 0.2, s * 0.16)); // canards
  for (let i = -4; i <= 4; i++) put('black', box(0.01, 0.14, 0.03, i * 0.11, 0.33, 2.318));
  put('metal', box(1.0, 0.008, 0.02, 0, 0.408, 2.316));
  put('head', ...both((s) => box(0.012, 0.15, 0.02, s * 0.555, 0.325, 2.30)));                                            // daytime running strips
  put('black', box(0.34, 0.045, 0.3, 0, 1.165, -0.2, -0.03)); // roof scoop
  // Tail
  put('black', box(1.5, 0.2, 0.05, 0, 0.8, -2.165), box(1.42, 0.2, 0.3, 0, 0.42, -2.06, -0.3));
  for (let i = -3; i <= 3; i++) put('black', box(0.014, 0.13, 0.34, i * 0.17, 0.33, -2.08, -0.3));
  // Twin round lamps each side: a bright ring around a smaller core
  for (const s of [-1, 1]) for (const [o, r] of [[0.6, 0.088], [0.37, 0.07]] as const) {
    put('black', strip(new THREE.CylinderGeometry(r + 0.022, r + 0.022, 0.05, 28).rotateX(Math.PI / 2).translate(s * o, 0.8, -2.19)));
    put('tail', strip(new THREE.TorusGeometry(r, 0.014, 8, 32).translate(s * o, 0.8, -2.222)), strip(new THREE.CylinderGeometry(r * 0.42, r * 0.42, 0.02, 20).rotateX(Math.PI / 2).translate(s * o, 0.8, -2.215)));
  }
  put('tail', box(1.36, 0.012, 0.02, 0, 0.9, -2.19));
  put('reverse', ...both((s) => box(0.12, 0.025, 0.02, s * 0.2, 0.735, -2.195)));
  // Arch flares and skirts
  AXLES.forEach((a) => put('black', ...both((s) => strip(new THREE.TorusGeometry(ARCH + 0.008, 0.024, 6, 30, Math.PI).rotateY(Math.PI / 2).scale(1.9, 1, 1).translate(s * (width(a) - 0.028), WHEEL_Y, a)))));
  put('black', ...both((s) => box(0.1, 0.03, 1.75, s * 0.915, 0.155, 0.03)), ...both((s) => box(0.02, 0.12, 0.3, s * 0.955, 0.2, -0.7)));
  for (const s of [-1, 1]) for (const o of [0.36, 0.5])
    put('metal', strip(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 18, 1, true).rotateX(Math.PI / 2).translate(s * o, 0.49, -2.19)),
      strip(new THREE.TorusGeometry(0.05, 0.007, 6, 18).translate(s * o, 0.49, -2.27)));
  // Wing and mirrors
  put('black', box(1.66, 0.02, 0.27, 0, 1.2, -2.08, 0.13), box(1.66, 0.014, 0.1, 0, 1.245, -2.235, 0.55), ...both((s) => box(0.014, 0.15, 0.3, s * 0.835, 1.19, -2.12, 0.1)),
    ...both((s) => box(0.02, 0.3, 0.075, s * 0.42, 1.09, -1.97, 0.42)), ...both((s) => box(0.02, 0.02, 0.2, s * 0.42, 1.235, -2.03, 0.13)), box(1.5, 0.018, 0.13, 0, 0.965, -2.1, 0.32));
  put('tail', ...both((s) => box(0.016, 0.012, 0.22, s * 0.835, 1.268, -2.12, 0.1)));
  put('paint', ...both((s) => strip(new THREE.SphereGeometry(0.1, 14, 10).scale(1.05, 0.62, 0.75).translate(s * 0.93, 0.93, 0.47))));
  put('black', ...both((s) => box(0.16, 0.022, 0.05, s * 0.83, 0.885, 0.47)), box(1.5, 0.05, 3.6, 0, 0.2, 0));
  // Wheel wells
  for (const a of AXLES) put('black', ...both((s) => {
    const g = new THREE.CylinderGeometry(ARCH, ARCH, 0.42, 26, 1, true, 0, Math.PI).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2);
    g.scale(-1, 1, 1); // seen from inside
    return strip(g.translate(s * 0.75, WHEEL_Y, a));
  }), box(1.0, 0.24, 0.8, 0, 0.44, a));
  return Object.fromEntries(Object.entries(parts).map(([k, list]) => [k, mergeGeometries(list!.map((x) => { x.deleteAttribute('uv'); return x.index ? x.toNonIndexed() : x; }))!])) as Partial<Record<MatName, THREE.BufferGeometry>>;
}

export interface CarView {
  root: THREE.Group;
  update(car: Vehicle, dt: number): void;
  /** Upside-down twin seen through the wet road; add it to the scene beside `root`. */
  mirror: THREE.Group | null;
  setPaint(color: string, livery: boolean, underglow?: string): void;
  dispose(): void;
}

export function buildCar(q: Quality, env: THREE.Texture, spec: Vehicle['spec'], opts: { hero: boolean; reflect: boolean; lights: number; seed?: number } = { hero: true, reflect: true, lights: 1 }): CarView {
  const mats = {
    paint: q.physicalPaint && opts.hero
      ? new THREE.MeshPhysicalMaterial({ color: '#23272d', metalness: 0.55, roughness: 0.36, clearcoat: 1, clearcoatRoughness: 0.03, envMap: env, envMapIntensity: 1.35 })
      : new THREE.MeshStandardMaterial({ color: '#23272d', metalness: 0.3, roughness: 0.25, envMap: env, envMapIntensity: 1.5 }),
    glass: new THREE.MeshStandardMaterial({ color: '#05080b', metalness: 0.4, roughness: 0.06, envMap: env, envMapIntensity: 1.6 }),
    black: new THREE.MeshStandardMaterial({ color: '#08090a', metalness: 0.1, roughness: 0.5, envMap: env, envMapIntensity: 0.38 }),
    metal: new THREE.MeshStandardMaterial({ color: '#9aa0a6', metalness: 1, roughness: 0.28, envMap: env, envMapIntensity: 1.5 }),
    rim: new THREE.MeshStandardMaterial({ color: opts.hero ? '#8a5a2b' : '#24272b', metalness: 0.95, roughness: 0.3, envMap: env, envMapIntensity: 1.7 }),
    tyre: new THREE.MeshStandardMaterial({ color: '#0f1011', roughness: 0.92 }),
    caliper: new THREE.MeshStandardMaterial({ color: '#d3200f', roughness: 0.35 }),
    head: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 2.75, 3) }),
    tail: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.3, 0.05, 0.03) }),
    reverse: new THREE.MeshBasicMaterial({ color: '#22252a' }),
  };
  const livery = { value: 1 }, seed = { value: opts.seed ?? 0 };
  mats.paint.onBeforeCompile = (sh) => {
    sh.uniforms.livery = livery; sh.uniforms.seed = seed;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', LIVERY).replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb = paintJob(diffuseColor.rgb, vP);');
  };
  const model = (MODEL ??= shellParts());
  mats.black.side = THREE.DoubleSide;

  const root = new THREE.Group(), shellGroup = new THREE.Group();
  shellGroup.position.y = -spec.comHeight;
  root.add(shellGroup);
  const geos: THREE.BufferGeometry[] = [];
  for (const [k, g] of Object.entries(model)) {
    const m = new THREE.Mesh(g, mats[k as MatName]);
    m.castShadow = k === 'paint' || k === 'black' || k === 'glass';
    shellGroup.add(m);
  }

  // Wheels
  const wheelGeo = (tw: number) => {
    const R = spec.wheelRadius, h = tw / 2, rr = 0.268;
    const prof = [[rr, -h * 0.9], [R - 0.022, -h], [R - 0.006, -h * 0.86], [R, -h * 0.6], [R, h * 0.6], [R - 0.006, h * 0.86], [R - 0.022, h], [rr, h * 0.9]].map(([x, y]) => new THREE.Vector2(x, y));
    const rim = [[rr - 0.02, -h * 0.85], [rr - 0.03, h * 0.6], [rr - 0.012, h * 0.86], [rr + 0.004, h * 0.93], [rr + 0.004, h * 0.8]].map(([x, y]) => new THREE.Vector2(x, y));
    const spokes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) for (const o of [-0.13, 0.13])
      spokes.push(new THREE.BoxGeometry(0.026, 0.036, rr - 0.03).rotateY(o * 1.1).translate(o * 0.1, h * 0.68, rr / 2).rotateY((i / 5) * Math.PI * 2 + o * 1.2));
    spokes.push(new THREE.CylinderGeometry(0.042, 0.05, 0.05, 16).translate(0, h * 0.68, 0));
    const turn = (g: THREE.BufferGeometry) => strip(g.rotateZ(-Math.PI / 2)); // outer face toward +X
    return {
      tyre: turn(new THREE.LatheGeometry(prof, 40)),
      rim: mergeGeometries([turn(new THREE.LatheGeometry(rim, 40)), ...spokes.map(turn)])!,
      disc: turn(new THREE.CylinderGeometry(0.2, 0.2, 0.024, 32).translate(0, h * 0.2, 0)),
    };
  };
  mats.rim.side = THREE.DoubleSide;
  const sets = [wheelGeo(0.25), wheelGeo(0.3)];
  sets.forEach((s) => geos.push(s.tyre, s.rim, s.disc));
  const caliperG = new THREE.BoxGeometry(0.06, 0.2, 0.08).translate(0.045, 0, -0.17); geos.push(caliperG);
  const wheels = Array.from({ length: 4 }, (_, i) => {
    const hub = new THREE.Group(), spin = new THREE.Group(), flip = new THREE.Group(), s = sets[i < 2 ? 0 : 1];
    if (i % 2) flip.rotation.y = Math.PI;
    for (const [g, m] of [[s.tyre, mats.tyre], [s.rim, mats.rim], [s.disc, mats.metal]] as const) {
      const mesh = new THREE.Mesh(g, m); mesh.castShadow = m === mats.tyre; spin.add(mesh);
    }
    flip.add(spin, new THREE.Mesh(caliperG, mats.caliper)); hub.add(flip); root.add(hub);
    return { hub, spin, dir: i % 2 ? -1 : 1 };
  });

  let mirror: THREE.Group | null = null, twin: THREE.Object3D | null = null;
  if (opts.reflect) {
    mirror = new THREE.Group(); mirror.scale.y = -1;
    twin = root.clone(true); twin.traverse((o) => { o.castShadow = false; o.renderOrder = -2; }); mirror.add(twin);
  }

  // Lamp glows, contact shadow and headlight beam
  const glow = glowTexture(), shade = shadowTexture();
  const sprite = (color: string, size: number, x: number, y: number, z: number) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.scale.set(size, size, 1); s.position.set(x, y - spec.comHeight, z); root.add(s); return s;
  };
  const tails = [sprite('#ff2010', 0.9, 0.5, 0.8, -2.3), sprite('#ff2010', 0.9, -0.5, 0.8, -2.3)];
  const heads = [sprite('#dfe9ff', 0.8, 0.72, 0.6, 2.3), sprite('#dfe9ff', 0.8, -0.72, 0.6, 2.3)];
  const blobG = new THREE.PlaneGeometry(2.7, 5.4).rotateX(-Math.PI / 2); geos.push(blobG);
  const blob = new THREE.Mesh(blobG, new THREE.MeshBasicMaterial({ map: shade, color: '#000', transparent: true, opacity: 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
  blob.renderOrder = 3; root.add(blob);
  const beam = new THREE.SpotLight('#e8f0ff', 420, 75, 0.52, 0.7, 1.5);
  beam.position.set(0, 0.25, 1.9); beam.target.position.set(0, -0.75, 16);
  beam.intensity = 420 * opts.lights;
  if (opts.hero && opts.lights) root.add(beam, beam.target);
  for (const h of heads) h.visible = opts.lights > 0;

  // Underglow: light thrown on the road from beneath the sills
  const neon = new THREE.Mesh(blobG, new THREE.MeshBasicMaterial({ map: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7 }));
  neon.scale.set(1.75, 1, 1.35); neon.renderOrder = 4; neon.visible = false; root.add(neon); let neonOn = false, pulse = 0;

  // Tail lamps smeared down the wet road behind the car
  const smearG = new THREE.PlaneGeometry(0.75, 5.2).rotateX(-Math.PI / 2); geos.push(smearG);
  const smears = [0.5, -0.5].map((x) => {
    const m = new THREE.Mesh(smearG, new THREE.MeshBasicMaterial({ map: glow, color: '#ff1808', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }));
    m.position.set(x, 0, -4.0); m.renderOrder = 5; root.add(m); return m;
  });

  let brakeGlow = 0;
  return {
    root,
    mirror,
    setPaint(c, on, under = 'off') { mats.paint.color.set(c); livery.value = on ? 1 : 0; neonOn = under !== 'off' && opts.lights > 0; neon.visible = neonOn; if (neonOn) neon.material.color.set(under); },
    update(car, dt) {
      let ground = 0;
      wheels.forEach((w, i) => {
        const s = car.wheels[i];
        w.hub.position.set(s.local.x, s.local.y - s.length, s.local.z);
        w.hub.rotation.y = s.front ? -car.steerAngle : 0;
        w.spin.rotation.x = (w.spin.rotation.x + s.spin * dt * w.dir) % (Math.PI * 2);
        ground += (s.local.y - s.length - spec.wheelRadius) / 4;
      });
      blob.position.y = ground + 0.03;
      if (neonOn) { pulse += ((car.boosting ? 1 : 0) - pulse) * Math.min(1, dt * 8); neon.position.y = ground + 0.035; neon.material.opacity = (0.62 + pulse * 0.38) * opts.lights; neon.scale.set(1.75 + pulse * 0.5, 1, 1.35 + pulse * 0.35); }
      for (const m of smears) { m.visible = opts.lights > 0; m.position.y = ground + 0.04; m.material.opacity = 0.42 + brakeGlow * 0.58; }
      if (twin) {
        twin.position.copy(root.position); twin.quaternion.copy(root.quaternion);
        wheels.forEach((w, i) => {
          const h = twin.children[1 + i]; h.position.copy(w.hub.position); h.rotation.copy(w.hub.rotation);
          h.children[0].children[0].rotation.copy(w.spin.rotation);
        });
      }
      brakeGlow += ((car.braking ? 1 : 0) - brakeGlow) * Math.min(1, dt * 20);
      mats.tail.color.setRGB(1.3 + brakeGlow * 3.2, 0.05 + brakeGlow * 0.16, 0.03 + brakeGlow * 0.1);
      for (const t of tails) { t.material.opacity = 0.3 + brakeGlow * 0.7; t.scale.setScalar(0.8 + brakeGlow * 0.9); }
      mats.reverse.color.set(car.gear < 0 ? '#ffffff' : '#22252a');
    },
    dispose() {
      geos.forEach((g) => g.dispose()); Object.values(mats).forEach((m) => m.dispose()); glow.dispose(); shade.dispose();
      [...tails, ...heads, ...smears, blob, neon].forEach((o) => (o.material as THREE.Material).dispose());
    },
  };
}
