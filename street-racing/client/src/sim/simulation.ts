import RAPIER from '@dimforge/rapier3d-compat';
import { CURB, RING, generateCity, nearestRoad, type City } from './city';
import { DriftScore, type DriftEvent } from './drift';
import { v3, yawQuat, type Q4, type V3 } from './math';
import { GRAVITY, KESTREL, Vehicle, type DriveInput } from './vehicle';

export const STEP = 1 / 120;
export const SPAWN = { x: 5, z: -245, yaw: 0 };

export interface Pose { p: V3; q: Q4 }

/** Fixed-step world. Renderer-free: also runs under Node for tests and, later, the server. */
export class Simulation {
  readonly world: RAPIER.World;
  readonly city: City;
  readonly car: Vehicle;
  readonly drift = new DriftScore();
  readonly events: DriftEvent[] = [];   // drained by the renderer each frame
  onStep: (() => void) | null = null;   // effects sampled at physics rate
  prev: Pose; curr: Pose;
  time = 0;
  private acc = 0;

  static async create() { await RAPIER.init(); return new Simulation(); }

  private constructor() {
    this.world = new RAPIER.World(v3(0, -GRAVITY, 0));
    this.world.timestep = STEP;
    this.city = generateCity();
    this.buildColliders();
    this.car = new Vehicle(this.world, KESTREL, SPAWN.x, SPAWN.z, SPAWN.yaw);
    this.world.step(); // builds the query structures used by the wheel rays
    this.prev = this.curr = this.pose();
  }

  private buildColliders() {
    const { world, city } = this;
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const put = (d: RAPIER.ColliderDesc | null) => { if (d) world.createCollider(d, fixed); };
    put(RAPIER.ColliderDesc.cuboid(900, 1, 900).setTranslation(0, -1, 0).setFriction(0.6));
    for (const b of city.blocks) {
      if (b.kind === 'lot') continue;
      const pts: number[] = [];
      for (const [x, z] of blockOutline(b)) pts.push(x, 0, z, x, CURB, z);
      put(RAPIER.ColliderDesc.convexHull(new Float32Array(pts)));
    }
    for (const b of city.buildings)
      put(RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.h / 2, b.z).setFriction(0.1));
    for (const w of city.walls)
      put(RAPIER.ColliderDesc.cuboid(0.4, 6, w.length / 2).setTranslation(w.x, 6, w.z).setRotation(yawQuat(w.yaw)).setFriction(0.05));
    for (const l of city.lamps) put(RAPIER.ColliderDesc.cylinder(3, 0.12).setTranslation(l.x, 3, l.z));
    for (const t of city.trees) put(RAPIER.ColliderDesc.cylinder(2, 0.2 * t.s).setTranslation(t.x, 2, t.z));
  }

  private pose(): Pose {
    const p = this.car.body.translation(), q = this.car.body.rotation();
    return { p: v3(p.x, p.y, p.z), q: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }

  fixedStep(input: DriveInput) {
    this.car.step(input, STEP);
    this.world.step();
    this.time += STEP;
    const e = this.drift.step(this.car, this.car.jolt, STEP);
    if (e && this.events.length < 8) this.events.push(e);
    this.onStep?.();
    this.prev = this.curr;
    this.curr = this.pose();
  }

  /** Advance by a frame's worth of time; returns the interpolation factor between prev and curr. */
  advance(dt: number, input: DriveInput) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) { this.fixedStep(input); this.acc -= STEP; }
    return this.acc / STEP;
  }

  resetCar() {
    const p = this.car.body.translation();
    const r = nearestRoad(this.city, p.x, p.z, this.car.yaw);
    this.place(r.x, r.z, r.yaw);
  }

  place(x: number, z: number, yaw: number) {
    this.car.reset(x, z, yaw);
    this.drift.reset();
    this.prev = this.curr = this.pose();
  }

  /** Distance to the nearest solid along a ray, ignoring the player's car (camera occlusion). */
  probe(from: V3, dir: V3, max: number) {
    const hit = this.world.castRay(new RAPIER.Ray(from, dir), max, true, undefined, undefined, undefined, this.car.body);
    return hit ? hit.timeOfImpact : max;
  }
}

/** Kerb outline of a block, with rounded corners; ring corner blocks follow the bend. */
export function blockOutline(b: City['blocks'][number]): [number, number][] {
  const out: [number, number][] = [];
  const big = RING.radius - RING.width / 2;
  for (const [sx, sz] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    const outer = b.corner && b.corner[0] === sx && b.corner[1] === sz;
    const r = outer ? big : 5, n = outer ? 24 : 5;
    const cx = (sx > 0 ? b.x1 : b.x0) - sx * r, cz = (sz > 0 ? b.z1 : b.z0) - sz * r;
    const start = Math.atan2(sz, sx) - Math.PI / 4;
    for (let i = 0; i <= n; i++) {
      const a = start + (i / n) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  }
  return out;
}
