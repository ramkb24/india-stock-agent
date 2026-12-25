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

export interface Ring { half: number; radius: number; width: number }
export type CityId = 'harbour' | 'palmera' | 'norrholm';
/** One city's character. Everything else about it follows from the seed. */
export interface CitySpec {
  id: CityId; name: string; blurb: string; seed: number;
  ring: Ring;                     // outermost grid lines, joined by large-radius bends
  linesX: number[]; linesZ: number[]; widths: number[];
  downtown: number;               // radius of the tall centre
  tower: [number, number, number]; mid: [number, number]; low: [number, number];
  tree: 'broad' | 'palm' | 'pine'; tints: string[]; pave: string;
  circuits: { name: string; nodes: [number, number][] }[];   // grid junctions, in order
}
export const CITIES: Record<CityId, CitySpec> = {
  harbour: {
    id: 'harbour', name: 'Harbour City', blurb: 'Glass towers and a fast waterfront', seed: 4821,
    ring: { half: 600, radius: 120, width: 26 },
    linesX: [-600, -450, -310, -165, 0, 165, 310, 450, 600], linesZ: [-600, -460, -300, -150, 0, 150, 300, 460, 600],
    widths: [26, 16, 18, 16, 30, 16, 18, 16, 26],
    downtown: 260, tower: [38, 60, 90], mid: [18, 34], low: [8, 13], tree: 'broad', pave: '#6d6f70',
    tints: ['#ffffff', '#c9d6e4', '#e6d3bd', '#b9bfc4', '#d9b9a4', '#aebfcb'],
    circuits: [
      { name: 'Downtown', nodes: [[4, 2], [6, 2], [6, 5], [5, 5], [5, 6], [2, 6], [2, 3], [4, 3]] },
      { name: 'Waterfront', nodes: [[8, 0], [8, 8], [4, 8], [4, 0]] },
      { name: 'Full ring', nodes: [[0, 0], [8, 0], [8, 8], [0, 8]] },
    ],
  },
  palmera: {
    id: 'palmera', name: 'Palmera', blurb: 'Low pastel blocks, palms and long bends', seed: 9137,
    ring: { half: 480, radius: 150, width: 26 },
    linesX: [-480, -300, -150, 0, 130, 300, 480], linesZ: [-480, -300, -130, 0, 160, 300, 480], widths: [26, 16, 18, 26, 18, 16, 26],
    downtown: 110, tower: [24, 26, 24], mid: [9, 15], low: [6, 8], tree: 'palm', pave: '#8c8172',
    tints: ['#ffd9c2', '#fff0d2', '#cfe8e0', '#f6c7b6', '#ffffff', '#d5e2f2', '#f3dca0'],
    circuits: [
      { name: 'Old town', nodes: [[1, 1], [4, 1], [4, 2], [5, 2], [5, 4], [2, 4], [2, 3], [1, 3]] },
      { name: 'Boulevard', nodes: [[3, 0], [6, 0], [6, 6], [3, 6]] },
    ],
  },
  norrholm: {
    id: 'norrholm', name: 'Norrholm', blurb: 'Tight brick streets in the far north', seed: 3308,
    ring: { half: 540, radius: 110, width: 26 },
    linesX: [-540, -400, -270, -130, 0, 110, 260, 400, 540], linesZ: [-540, -400, -290, -140, 0, 130, 270, 400, 540],
    widths: [26, 16, 16, 18, 24, 18, 16, 16, 26],
    downtown: 120, tower: [28, 30, 20], mid: [16, 14], low: [9, 9], tree: 'pine', pave: '#5f6468',
    tints: ['#c98a6d', '#b5614a', '#d8c3a0', '#a9b4b8', '#8f4a3c', '#dcd6c8'],
    circuits: [
      { name: 'Canal quarter', nodes: [[2, 1], [5, 1], [5, 3], [7, 3], [7, 6], [4, 6], [4, 5], [2, 5]] },
      { name: 'Frost ring', nodes: [[0, 0], [8, 0], [8, 8], [0, 8]] },
    ],
  },
};
export const CURB = 0.13;

export interface City {
  spec: CitySpec; ring: Ring;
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

function kindFor(c: CitySpec, ix: number, iz: number, cx: number, cz: number, r: number): BlockKind {
  const n = c.linesX.length - 1, H = c.ring.half;
  if (ix === (n >> 1) + 1 && iz === (n >> 1) - 1) return 'lot';
  if ((ix === (n >> 1) - 2 && iz === n >> 1) || (ix === (n >> 1) + 1 && iz === (n >> 1) + 2)) return 'park';
  if (Math.hypot(cx, cz) < c.downtown) return 'downtown';
  if (cx > H * 0.5 && cz < 0) return 'industrial';
  if (cz > H * 0.5 || cx < -H * 0.72) return r < 0.12 ? 'park' : 'residential';
  return 'midtown';
}

export function generateCity(id: CityId = 'harbour'): City {
  const spec = CITIES[id], { ring: RING, linesX: LINES_X, linesZ: LINES_Z, widths: WIDTHS } = spec;
  const rand = rng(spec.seed), cells = LINES_X.length - 1;
  const inner = RING.half - RING.width / 2;
  const roads: GridRoad[] = [];
  for (let i = 1; i < cells; i++) {
    roads.push({ axis: 'z', at: LINES_X[i], width: WIDTHS[i], from: -inner, to: inner, lanes: lanesFor(WIDTHS[i]) });
    roads.push({ axis: 'x', at: LINES_Z[i], width: WIDTHS[i], from: -inner, to: inner, lanes: lanesFor(WIDTHS[i]) });
  }

  const blocks: Block[] = [];
  const buildings: Building[] = [];
  const trees: Tree[] = [];
  const slabRadius = RING.radius - RING.width / 2;

  for (let ix = 0; ix < cells; ix++) {
    for (let iz = 0; iz < cells; iz++) {
      const x0 = LINES_X[ix] + WIDTHS[ix] / 2, x1 = LINES_X[ix + 1] - WIDTHS[ix + 1] / 2;
      const z0 = LINES_Z[iz] + WIDTHS[iz] / 2, z1 = LINES_Z[iz + 1] - WIDTHS[iz + 1] / 2;
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const kind = kindFor(spec, ix, iz, cx, cz, rand());
      const isCorner = (ix === 0 || ix === cells - 1) && (iz === 0 || iz === cells - 1);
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
          const h = kind === 'downtown' ? spec.tower[0] + r1 * spec.tower[1] + near * near * spec.tower[2] * r2
            : kind === 'midtown' ? spec.mid[0] + r1 * spec.mid[1]
            : kind === 'industrial' ? 8 + r1 * 9 : spec.low[0] + r1 * spec.low[1];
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
  ringPath(RING, RING.width / 2 + 1.4, 34, (x, z, yaw) => lamps.push({ x, z, yaw: yaw - Math.PI / 2 }));

  const walls: Wall[] = [];
  ringPath(RING, RING.width / 2 + 0.5, 12, (x, z, yaw, seg) => walls.push({ x, z, yaw, length: seg + 0.3 }));

  return { spec, ring: RING, roads, blocks, buildings, lamps, trees, walls, linesX: LINES_X, linesZ: LINES_Z, widths: WIDTHS };
}

/**
 * Walk the ring at a lateral offset from its centreline (positive = outward),
 * anticlockwise seen from above. `yaw` is the travel heading (0 = +Z), and the
 * outside of the ring lies to the right of travel.
 */
export function ringPath(RING: Ring, offset: number, spacing: number, visit: (x: number, z: number, yaw: number, seg: number) => void) {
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
  ringPath(city.ring, 0, 10, (px, pz, py) => {
    const d = Math.hypot(px - x, pz - z);
    if (d < best.d) best = { x: px, z: pz, yaw: py, d };
  });
  if (Math.cos(best.yaw - yaw) < 0) best.yaw += Math.PI;
  return best;
}
