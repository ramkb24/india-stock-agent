import { rng } from './math';

/**
 * City layout as plain data. No rendering or physics imports, so the same
 * layout can drive the client visuals, the colliders and a future server.
 *
 * Conventions: metres, Y up, ground at y = 0.
 */
export interface GridRoad { axis: 'x' | 'z'; at: number; width: number; from: number; to: number; lanes: number }
export interface Block { x0: number; x1: number; z0: number; z1: number; kind: BlockKind; corner: [number, number] | null }
export type BlockKind = 'downtown' | 'midtown' | 'residential' | 'industrial' | 'park' | 'lot';
export interface Building { x: number; z: number; w: number; d: number; h: number; style: number; tint: number; tiers: number; shop: boolean; sign: number }
export interface Lamp { x: number; z: number; yaw: number }
export interface Tree { x: number; z: number; s: number }
export interface Wall { x: number; z: number; yaw: number; length: number }

/** Boulevard ring: the outermost grid lines, joined by large-radius bends. */
export const RING = { half: 600, radius: 120, width: 26 };
export const CURB = 0.13;
const LINES_X = [-600, -450, -310, -165, 0, 165, 310, 450, 600];
const LINES_Z = [-600, -460, -300, -150, 0, 150, 300, 460, 600];
const WIDTHS = [26, 16, 18, 16, 30, 16, 18, 16, 26];

export interface City {
  roads: GridRoad[]; blocks: Block[]; buildings: Building[];
  lamps: Lamp[]; trees: Tree[]; walls: Wall[];
  linesX: number[]; linesZ: number[]; widths: number[];
}

const lanesFor = (w: number) => (w >= 26 ? 6 : 4);

/** Signed distance to a rounded rectangle centred at the origin (negative inside). */
export function roundedRectDistance(x: number, z: number, half: number, r: number) {
  const qx = Math.abs(x) - half + r;
  const qz = Math.abs(z) - half + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - r;
}

function kindFor(ix: number, iz: number, cx: number, cz: number, r: number): BlockKind {
  if (ix === 5 && iz === 3) return 'lot';
  if ((ix === 2 && iz === 4) || (ix === 5 && iz === 6)) return 'park';
  if (Math.hypot(cx, cz) < 260) return 'downtown';
  if (cx > 300 && cz < 0) return 'industrial';
  if (cz > 300 || cx < -440) return r < 0.12 ? 'park' : 'residential';
  return 'midtown';
}

export function generateCity(seed = 4821): City {
  const rand = rng(seed);
  const inner = RING.half - RING.width / 2;
  const roads: GridRoad[] = [];
  for (let i = 1; i < 8; i++) {
    roads.push({ axis: 'z', at: LINES_X[i], width: WIDTHS[i], from: -inner, to: inner, lanes: lanesFor(WIDTHS[i]) });
    roads.push({ axis: 'x', at: LINES_Z[i], width: WIDTHS[i], from: -inner, to: inner, lanes: lanesFor(WIDTHS[i]) });
  }

  const blocks: Block[] = [];
  const buildings: Building[] = [];
  const trees: Tree[] = [];
  const slabRadius = RING.radius - RING.width / 2;

  for (let ix = 0; ix < 8; ix++) {
    for (let iz = 0; iz < 8; iz++) {
      const x0 = LINES_X[ix] + WIDTHS[ix] / 2, x1 = LINES_X[ix + 1] - WIDTHS[ix + 1] / 2;
      const z0 = LINES_Z[iz] + WIDTHS[iz] / 2, z1 = LINES_Z[iz + 1] - WIDTHS[iz + 1] / 2;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const kind = kindFor(ix, iz, cx, cz, rand());
      const isCorner = (ix === 0 || ix === 7) && (iz === 0 || iz === 7);
      blocks.push({ x0, x1, z0, z1, kind, corner: isCorner ? [Math.sign(cx), Math.sign(cz)] : null });
      const onSlab = (x: number, z: number, m: number) =>
        roundedRectDistance(x, z, inner, slabRadius) < -m;

      if (kind === 'lot') continue;
      if (kind === 'park') {
        for (let i = 0; i < 46; i++) {
          const x = x0 + 7 + rand() * (x1 - x0 - 14), z = z0 + 7 + rand() * (z1 - z0 - 14);
          if (onSlab(x, z, 6)) trees.push({ x, z, s: 0.8 + rand() * 0.8 });
        }
        continue;
      }

      const target = { downtown: 44, midtown: 34, residential: 26, industrial: 56 }[kind];
      const inset = kind === 'residential' ? 8 : 5;
      const nx = Math.max(1, Math.round((x1 - x0) / target)), nz = Math.max(1, Math.round((z1 - z0) / target));
      const sx = (x1 - x0 - inset * 2) / nx, sz = (z1 - z0 - inset * 2) / nz;
      for (let i = 0; i < nx; i++) {
        for (let j = 0; j < nz; j++) {
          const gap = kind === 'residential' ? 3.5 : 1.2;
          const w = sx - gap * (1 + rand()), d = sz - gap * (1 + rand());
          const x = x0 + inset + sx * (i + 0.5), z = z0 + inset + sz * (j + 0.5);
          const r1 = rand(), r2 = rand(), r3 = rand(), r4 = rand();
          const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
          if (!corners.every(([a, b]) => onSlab(x + (a * w) / 2, z + (b * d) / 2, 4))) continue;
          const edge = i === 0 || j === 0 || i === nx - 1 || j === nz - 1;
          if (!edge && r1 < 0.6) continue; // courtyards
          const near = 1 - Math.min(1, Math.hypot(x, z) / 300);
          const h = kind === 'downtown' ? 38 + r1 * 60 + near * near * 90 * r2
            : kind === 'midtown' ? 18 + r1 * 34
            : kind === 'industrial' ? 8 + r1 * 9 : 8 + r1 * 13;
          buildings.push({
            x, z, w, d, h, tint: r3,
            style: kind === 'downtown' ? (r2 < 0.6 ? 0 : 1) : kind === 'midtown' ? (r2 < 0.4 ? 1 : 2) : kind === 'industrial' ? 3 : 2,
            tiers: kind === 'downtown' && h > 70 ? 2 + Math.floor(r4 * 2) : 1,
            shop: edge && (kind === 'downtown' || kind === 'midtown'),
            sign: r4 < (kind === 'downtown' ? 0.6 : kind === 'midtown' ? 0.45 : 0.1) ? 1 + Math.floor(r3 * 8) : 0,
          });
        }
      }
    }
  }

  // Street lamps and kerb trees, alternating sides and clear of junctions.
  const lamps: Lamp[] = [];
  for (const r of roads) {
    const crossing = r.axis === 'z' ? LINES_Z : LINES_X;
    let side = 1, n = 0;
    for (let t = r.from + 18; t < r.to - 14; t += 12) {
      if (crossing.some((c, i) => Math.abs(t - c) < WIDTHS[i] / 2 + 7)) continue;
      side = -side;
      const o = r.at + side * (r.width / 2 + 1.1);
      const x = r.axis === 'z' ? o : t, z = r.axis === 'z' ? t : o;
      if (n++ % 4 < 2) lamps.push({ x, z, yaw: r.axis === 'z' ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : side > 0 ? Math.PI : 0 });
      else if (r.width > 16) trees.push({ x, z, s: 0.7 + rand() * 0.3 });
    }
  }
  ringPath(RING.width / 2 + 1.4, 34, (x, z, yaw) => lamps.push({ x, z, yaw: yaw - Math.PI / 2 }));

  const walls: Wall[] = [];
  ringPath(RING.width / 2 + 0.5, 12, (x, z, yaw, seg) => walls.push({ x, z, yaw, length: seg + 0.3 }));

  return { roads, blocks, buildings, lamps, trees, walls, linesX: LINES_X, linesZ: LINES_Z, widths: WIDTHS };
}

/**
 * Walk the ring at a lateral offset from its centreline (positive = outward),
 * anticlockwise seen from above. `yaw` is the travel heading (0 = +Z), and the
 * outside of the ring lies to the right of travel.
 */
export function ringPath(offset: number, spacing: number, visit: (x: number, z: number, yaw: number, seg: number) => void) {
  const straight = 2 * (RING.half - RING.radius);
  const r = RING.radius + offset;
  const c = RING.half - RING.radius;
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2; // side k faces this outward angle, measured from +X toward -Z
    const ox = Math.cos(a), oz = -Math.sin(a);      // outward
    const tx = -Math.sin(a), tz = -Math.cos(a);     // travel
    const n = Math.max(1, Math.round(straight / spacing)), s = straight / n;
    for (let i = 0; i < n; i++) {
      const t = -straight / 2 + s * (i + 0.5);
      visit(ox * (RING.half + offset) + tx * t, oz * (RING.half + offset) + tz * t, Math.atan2(tx, tz), s);
    }
    const ccx = ox * c + tx * c, ccz = oz * c + tz * c;
    const m = Math.max(2, Math.round((r * Math.PI) / 2 / spacing)), da = Math.PI / 2 / m;
    for (let i = 0; i < m; i++) {
      const b = a + da * (i + 0.5);
      visit(ccx + Math.cos(b) * r, ccz - Math.sin(b) * r, Math.atan2(-Math.sin(b), -Math.cos(b)), 2 * r * Math.tan(da / 2));
    }
  }
}

/** Nearest point on any road centre, with the road heading closest to `yaw`. */
export function nearestRoad(city: City, x: number, z: number, yaw: number) {
  let best = { x: 0, z: 0, yaw: 0, d: Infinity };
  for (const r of city.roads) {
    const along = Math.min(r.to, Math.max(r.from, r.axis === 'z' ? z : x));
    const px = r.axis === 'z' ? r.at : along, pz = r.axis === 'z' ? along : r.at;
    const d = Math.hypot(px - x, pz - z);
    if (d < best.d) best = { x: px, z: pz, yaw: r.axis === 'z' ? 0 : Math.PI / 2, d };
  }
  ringPath(0, 10, (px, pz, py) => {
    const d = Math.hypot(px - x, pz - z);
    if (d < best.d) best = { x: px, z: pz, yaw: py, d };
  });
  if (Math.cos(best.yaw - yaw) < 0) best.yaw += Math.PI;
  return best;
}
