import { clamp } from './math';
import type { City } from './city';

export interface TrackPoint { x: number; z: number; yaw: number; half: number }
export interface Turn { s: number; end: number; dir: 1 | -1; tight: boolean }   // dir: 1 right, -1 left
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** A closed circuit along city streets, with a racing line and the speed it allows. */
export class Track {
  readonly points: TrackPoint[] = [];
  readonly turns: Turn[] = [];
  readonly length: number;
  readonly step: number;
  /** Racing line: metres to the right of centre at each point, and its curvature. */
  readonly offset: Float32Array; readonly curvature: Float32Array;

  constructor(readonly city: City, readonly name: string, nodes: [number, number][]) {
    const last = city.linesX.length - 1, n = nodes.length;
    const N = nodes.map(([ix, iz]) => ({ x: city.linesX[ix], z: city.linesZ[iz], wx: city.widths[ix], wz: city.widths[iz], ring: (ix === 0 || ix === last) && (iz === 0 || iz === last) }));
    const radius = N.map((a) => (a.ring ? city.ring.radius : 10 + (a.wx + a.wz) / 4));
    // Begin on the longest straight so the grid has room and turn one is not immediate.
    const run = N.map((a, i) => { const b = N[(i + 1) % n]; return Math.hypot(b.x - a.x, b.z - a.z) - radius[i] - radius[(i + 1) % n]; });
    const first = run.indexOf(Math.max(...run));
    const raw: TrackPoint[] = [], marks: { from: number; to: number; dir: 1 | -1; tight: boolean }[] = [];
    for (let k = 0; k < n; k++) {
      const i = (first + k) % n, A = N[i], B = N[(i + 1) % n], C = N[(i + 2) % n], r = radius[(i + 1) % n];
      const L = Math.hypot(B.x - A.x, B.z - A.z), dx = (B.x - A.x) / L, dz = (B.z - A.z) / L, yaw = Math.atan2(dx, dz);
      const half = (dx ? A.wz : A.wx) / 2;
      const m = Math.max(1, Math.round(run[i] / 3));
      for (let j = 0; j < m; j++) { const t = radius[i] + (run[i] * j) / m; raw.push({ x: A.x + dx * t, z: A.z + dz * t, yaw, half }); }
      const M = Math.hypot(C.x - B.x, C.z - B.z), ex = (C.x - B.x) / M, ez = (C.z - B.z) / M;
      const turn = wrapAngle(Math.atan2(ex, ez) - yaw), dir = turn < 0 ? 1 : -1, next = (ex ? B.wz : B.wx) / 2;
      const cx = B.x - dx * r + ex * r, cz = B.z - dz * r + ez * r, q = Math.max(6, Math.round((r * Math.PI) / 2 / 3)), from = raw.length;
      for (let j = 0; j < q; j++) {
        const t = j / q, a = (t * Math.PI) / 2;
        raw.push({ x: cx - ex * r * Math.cos(a) + dx * r * Math.sin(a), z: cz - ez * r * Math.cos(a) + dz * r * Math.sin(a), yaw: yaw + turn * t, half: half + (next - half) * t });
      }
      marks.push({ from, to: raw.length, dir, tight: r < 60 });
    }
    // Place the start 40% along the first straight.
    const shift = Math.floor((run[first] / 3) * 0.4), total = raw.length;
    for (let i = 0; i < total; i++) this.points.push(raw[(i + shift) % total]);
    let len = 0;
    for (let i = 0; i < total; i++) { const a = this.points[i], b = this.points[(i + 1) % total]; len += Math.hypot(b.x - a.x, b.z - a.z); }
    this.length = len; this.step = len / total;
    for (const m of marks) this.turns.push({ s: (m.from - shift) * this.step, end: (m.to - shift) * this.step, dir: m.dir, tight: m.tight });

    // Racing line: pull a taut band through the road, coarse to fine.
    const off = (this.offset = new Float32Array(total)), P = this.points, wrap = (i: number) => ((i % total) + total) % total;
    const px = (i: number) => P[i].x - Math.cos(P[i].yaw) * off[i], pz = (i: number) => P[i].z + Math.sin(P[i].yaw) * off[i];
    for (const stride of [12, 6, 3, 1]) for (let it = 0; it < 60; it++) for (let i = 0; i < total; i++) {
      const a = wrap(i - stride), b = wrap(i + stride), mx = (px(a) + px(b)) / 2, mz = (pz(a) + pz(b)) / 2, room = P[i].half - 2.6;
      const want = -(mx - P[i].x) * Math.cos(P[i].yaw) + (mz - P[i].z) * Math.sin(P[i].yaw);
      off[i] += (clamp(want, -room, room) - off[i]) * 0.6;
    }
    this.curvature = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      const a = wrap(i - 2), b = wrap(i + 2);
      const h1 = Math.atan2(px(i) - px(a), pz(i) - pz(a)), h2 = Math.atan2(px(b) - px(i), pz(b) - pz(i));
      this.curvature[i] = Math.abs(wrapAngle(h2 - h1)) / Math.max(1, Math.hypot(px(b) - px(a), pz(b) - pz(a)) / 2);
    }
  }

  wrap(s: number) { return ((s % this.length) + this.length) % this.length; }
  index(s: number) { return Math.floor(this.wrap(s) / this.step) % this.points.length; }

  /** World position at distance s, a number of metres right of centre. */
  at(s: number, right = 0) {
    const f = this.wrap(s) / this.step, i = Math.floor(f) % this.points.length, t = f - Math.floor(f);
    const a = this.points[i], b = this.points[(i + 1) % this.points.length], yaw = a.yaw + wrapAngle(b.yaw - a.yaw) * t;
    return { x: a.x + (b.x - a.x) * t - Math.cos(yaw) * right, z: a.z + (b.z - a.z) * t + Math.sin(yaw) * right, yaw, half: a.half };
  }
  lineAt(s: number) { const f = this.wrap(s) / this.step, i = Math.floor(f) % this.points.length, t = f - Math.floor(f); return this.offset[i] * (1 - t) + this.offset[(i + 1) % this.points.length] * t; }

  /** Highest speed at each point for given cornering and braking ability, m/s. */
  speeds(lateral: number, braking: number, top: number) {
    const n = this.points.length, v = new Float32Array(n);
    for (let i = 0; i < n; i++) v[i] = Math.min(top, Math.sqrt(lateral / Math.max(this.curvature[i], 1e-5)));
    for (let k = 0; k < 2; k++) for (let i = n - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[(i + 1) % n] ** 2 + 2 * braking * this.step));
    return v;
  }

  nextTurn(s: number) {
    s = this.wrap(s);
    let best: { turn: Turn; distance: number } | null = null;
    for (const turn of this.turns) { let d = turn.s - s; if (s > turn.s && s < turn.end) d = 0; else if (d < 0) d += this.length; if (!best || d < best.distance) best = { turn, distance: d }; }
    return best!;
  }
}

/** Follows one car round the track. Progress only moves along the route, so cutting across gains nothing. */
export class Tracker {
  lap = -1;             // completed laps; -1 until the start line is first crossed
  s = 0; lateral = 0; away = 0; wrongWay = 0;
  private i = 0;
  constructor(private track: Track, s: number) { this.place(s); }
  place(s: number) { this.lap = s < 0 ? -1 : 0; this.i = this.track.index(s); this.s = this.track.wrap(s); }
  /** Takes progress reported by a networked car's owner. */
  adopt(distance: number) { this.lap = Math.floor(distance / this.track.length); this.s = this.track.wrap(distance); this.i = this.track.index(this.s); }
  get distance() { return this.lap * this.track.length + this.s; }

  update(x: number, z: number, vx: number, vz: number, dt: number) {
    const { points: P, step } = this.track, n = P.length;
    let best = Infinity, at = 0;
    for (let k = -10; k <= 14; k++) { const p = P[(this.i + k + n) % n], d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < best) { best = d; at = k; } }
    this.away = Math.sqrt(best);
    const p = P[(this.i + at + n) % n], along = vx * Math.sin(p.yaw) + vz * Math.cos(p.yaw);
    this.wrongWay = along < -5 && this.away < 30 ? this.wrongWay + dt : 0;
    if (this.away > 34) return;
    const j = this.i + at;
    if (j >= n) this.lap++; else if (j < 0) this.lap--;
    this.i = (j + n) % n;
    const q = P[this.i];
    this.lateral = -(x - q.x) * Math.cos(q.yaw) + (z - q.z) * Math.sin(q.yaw);
    this.s = clamp(this.i * step + (x - q.x) * Math.sin(q.yaw) + (z - q.z) * Math.cos(q.yaw), 0, this.track.length - 0.001);
  }
}
