import RAPIER from '@dimforge/rapier3d-compat';
import { CITIES, CURB, generateCity, nearestRoad, type City, type CityId } from './city';
import { DriftScore, type DriftEvent } from './drift';
import { Assist } from './assist';
import { Driver, type Difficulty } from './driver';
import { Race, gridSlot, type Entrant } from './race';
import { Track, Tracker } from './track';
import { v3, yawQuat, type Q4, type V3 } from './math';
import { GRAVITY, KESTREL, KESTREL_RS, Vehicle, type DriveInput } from './vehicle';

export const STEP = 1 / 120;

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

  race: Race | null = null;
  /** Supplies positions for cars driven on other devices. */
  remotePose: ((e: Entrant, dt: number) => { p: V3; q: Q4 } | null) | null = null;
  easy = false; private assist: Assist | null = null; private assistFor: unknown = null;
  grip = 1;
  /** Free roam starts on the waterfront, facing up the long straight. */
  readonly spawn: { x: number; z: number; yaw: number };

  static async create(city: CityId = 'harbour') { await RAPIER.init(); return new Simulation(city); }

  private constructor(cityId: CityId) {
    this.world = new RAPIER.World(v3(0, -GRAVITY, 0));
    this.world.timestep = STEP;
    this.city = generateCity(cityId);
    const r = this.city.ring; this.spawn = { x: r.half - 5, z: -(r.half - r.radius) + 60, yaw: 0 };
    this.buildColliders();
    this.car = new Vehicle(this.world, KESTREL_RS, this.spawn.x, this.spawn.z, this.spawn.yaw);
    this.world.step(); // builds the query structures used by the wheel rays
    this.prev = this.curr = this.pose(this.car);
  }

  private buildColliders() {
    const { world, city } = this;
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    const put = (d: RAPIER.ColliderDesc | null) => { if (d) world.createCollider(d, fixed); };
    put(RAPIER.ColliderDesc.cuboid(900, 1, 900).setTranslation(0, -1, 0).setFriction(0.6));
    for (const b of city.blocks) {
      if (b.kind === 'lot') continue;
      const pts: number[] = [];
      for (const [x, z] of blockOutline(city, b)) pts.push(x, 0, z, x, CURB, z);
      put(RAPIER.ColliderDesc.convexHull(new Float32Array(pts)));
    }
    for (const b of city.buildings)
      put(RAPIER.ColliderDesc.cuboid(b.w / 2, b.h / 2, b.d / 2).setTranslation(b.x, b.h / 2, b.z).setFriction(0.1));
    for (const w of city.walls)
      put(RAPIER.ColliderDesc.cuboid(0.4, 6, w.length / 2).setTranslation(w.x, 6, w.z).setRotation(yawQuat(w.yaw)).setFriction(0.05));
    for (const l of city.lamps) put(RAPIER.ColliderDesc.cylinder(3, 0.12).setTranslation(l.x, 3, l.z));
    for (const t of city.trees) put(RAPIER.ColliderDesc.cylinder(2, 0.2 * t.s).setTranslation(t.x, 2, t.z));
  }

  private pose(car: Vehicle): Pose {
    const p = car.body.translation(), q = car.body.rotation();
    return { p: v3(p.x, p.y, p.z), q: { x: q.x, y: q.y, z: q.z, w: q.w } };
  }

  fixedStep(input: DriveInput) {
    const race = this.race;
    this.car.steady = this.easy ? 1 : 0;
    if (this.easy && !(race && (race.clock < 0 || race.you.time !== null))) {
      if (!this.assist || this.assistFor !== race) { this.assist = new Assist(race?.track ?? null, this.grip); this.assistFor = race; }
      input = this.assist.apply(input, this.car, race?.you.tracker ?? null, STEP);
    }
    if (race) for (const e of race.entrants) {
      if (e.remote) {
        const at = this.remotePose?.(e, STEP);
        if (at) { e.car.body.setNextKinematicTranslation(at.p); e.car.body.setNextKinematicRotation(at.q); }
        continue;
      }
      const i = race.inputFor(e, input, STEP);
      // Holding on the line: revs are free, but the car stays put.
      e.car.step(race.clock < 0 ? { ...i, brake: 0 } : i, STEP);
      if (!e.you && !e.car.boosting) e.car.nitro = Math.min(1, e.car.nitro + STEP * 0.05);
    } else this.car.step(input, STEP);
    this.world.step();
    race?.step(STEP);
    this.time += STEP;
    const e = this.drift.step(this.car, this.car.jolt, STEP);
    if (e && this.events.length < 8) this.events.push(e);
    this.onStep?.();
    this.prev = this.curr;
    this.curr = this.pose(this.car);
    for (const o of this.others) { o.prev = o.curr; o.curr = this.pose(o.entrant.car); }
  }

  /** Every other car in the race, with poses for interpolation. */
  others: { entrant: Entrant; prev: Pose; curr: Pose }[] = [];

  setGrip(g: number) { this.grip = g; this.car.grip = g; for (const o of this.others) o.entrant.car.grip = g; }

  /**
   * Line up a race. `field` lists the other cars; `slot` is the player's grid position.
   * Remote entrants are driven by network positions instead of a computer driver.
   */
  startRace(circuit: number, laps: number, slot: number, difficulty: Difficulty, field: { id: string; name: string; remote?: boolean }[], countdown?: number, you = 'You') {
    this.endRace();
    const c = CITIES[this.city.spec.id].circuits[circuit], track = new Track(this.city, c.name, c.nodes);
    const make = (car: Vehicle, k: number, id: string, name: string, me: boolean, remote: boolean): Entrant => {
      const g = gridSlot(k), at = track.at(g.s, g.right);
      car.reset(at.x, at.z, at.yaw); car.nitro = 1; car.grip = this.grip;
      return { id, name, car, tracker: new Tracker(track, g.s), driver: remote ? null : new Driver(track, car, me ? 'pro' : difficulty, ((k * 37) % 11) / 10, this.grip), you: me, remote, time: null, best: null, lapStart: 0, laps: [], gone: false };
    };
    const entrants: Entrant[] = [];
    let k = 0;
    for (const f of field) {
      if (k === slot) k++;
      const car = new Vehicle(this.world, KESTREL, 0, 900 + k * 6);
      const e = make(car, k++, f.id, f.name, false, !!f.remote);
      if (f.remote) car.makeRemote();
      entrants.push(e); this.others.push({ entrant: e, prev: this.pose(car), curr: this.pose(car) });
    }
    entrants.push(make(this.car, slot, 'you', you, true, false));
    this.drift.reset(); this.drift.total = 0; this.events.length = 0;
    this.prev = this.curr = this.pose(this.car); this.acc = 0;
    this.race = new Race(track, laps, entrants, countdown);
    return this.race;
  }

  endRace() {
    for (const o of this.others) o.entrant.car.remove();
    this.others = []; this.race = null;
  }
  free() { this.onStep = null; this.world.free(); }
  toSpawn() { this.endRace(); this.car.nitro = 1; this.drift.total = 0; this.place(this.spawn.x, this.spawn.z, this.spawn.yaw); }

  /** Advance by a frame's worth of time; returns the interpolation factor between prev and curr. */
  advance(dt: number, input: DriveInput) {
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) { this.fixedStep(input); this.acc -= STEP; }
    return this.acc / STEP;
  }

  resetCar() {
    if (this.race) { if (this.race.clock > 0) { this.race.recover(this.race.you, this.drift); this.prev = this.curr = this.pose(this.car); } return; }
    const p = this.car.body.translation();
    const r = nearestRoad(this.city, p.x, p.z, this.car.yaw);
    this.place(r.x, r.z, r.yaw);
  }

  place(x: number, z: number, yaw: number) {
    this.car.reset(x, z, yaw);
    this.drift.reset();
    this.prev = this.curr = this.pose(this.car);
  }

  /** Distance to the nearest solid along a ray, ignoring the player's car (camera occlusion). */
  probe(from: V3, dir: V3, max: number) {
    const hit = this.world.castRay(new RAPIER.Ray(from, dir), max, true, RAPIER.QueryFilterFlags.ONLY_FIXED);
    return hit ? hit.timeOfImpact : max;
  }
}

/** Kerb outline of a block, with rounded corners; ring corner blocks follow the bend. */
export function blockOutline(city: City, b: City['blocks'][number]): [number, number][] {
  const out: [number, number][] = [];
  const big = city.ring.radius - city.ring.width / 2;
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
