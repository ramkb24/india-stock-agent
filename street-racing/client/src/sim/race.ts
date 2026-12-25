import { NO_INPUT, type DriveInput, type Vehicle } from './vehicle';
import { Driver, type Difficulty } from './driver';
import { Tracker, type Track } from './track';
import type { DriftScore } from './drift';

export interface Entrant {
  id: string; name: string; car: Vehicle; tracker: Tracker;
  driver: Driver | null; you: boolean; remote: boolean;
  time: number | null;        // finish time, seconds
  best: number | null; lapStart: number; laps: number[]; gone: boolean;
}
export type RaceEvent =
  | { type: 'count'; n: number } | { type: 'go' } | { type: 'lap'; lap: number; time: number; best: boolean } | { type: 'finalLap' }
  | { type: 'position'; place: number; up: boolean } | { type: 'finish'; place: number } | { type: 'over' };

export const GRID_GAP = 8;
/** Where a car lines up: slot 0 is pole. Returned as distance before the line and metres right of centre. */
export const gridSlot = (slot: number) => ({ s: -9 - slot * GRID_GAP, right: slot % 2 ? 2.7 : -2.7 });

export class Race {
  hold = false;                        // online: wait on the grid until everyone has loaded
  clock: number;                       // negative while counting down
  order: Entrant[]; over = false;
  readonly events: RaceEvent[] = [];
  private lastCount = 4; private place = 0; private settle = 0; private sinceDone = 0;

  constructor(readonly track: Track, readonly laps: number, readonly entrants: Entrant[], countdown = 4.2) {
    this.clock = -countdown; this.order = [...entrants];
    this.place = this.placeOf(this.you);
  }
  get you() { return this.entrants.find((e) => e.you)!; }
  placeOf(e: Entrant) { return this.order.indexOf(e) + 1; }

  /** Control inputs for one car this step. */
  inputFor(e: Entrant, player: DriveInput, dt: number): DriveInput {
    if (this.clock < 0) return { ...NO_INPUT, throttle: e.you ? player.throttle : Math.sin(this.clock * 5 + e.name.length) > 0.2 ? 0.8 : 0.1, handbrake: true };
    if (e.driver && (!e.you || e.time !== null)) return e.driver.update(e.tracker, this.entrants, e.you ? 0 : this.you.tracker.distance - e.tracker.distance, dt);
    return player;
  }

  step(dt: number) {
    if (this.hold) return;
    const before = this.clock;
    this.clock += dt;
    if (this.clock < 0) { const n = Math.ceil(-this.clock); if (n < this.lastCount && n <= 3) { this.lastCount = n; this.events.push({ type: 'count', n }); } return; }
    if (before < 0) this.events.push({ type: 'go' });

    for (const e of this.entrants) {
      if (e.remote) continue; // progress and finish time arrive from the car's owner
      const p = e.car.body.translation(), v = e.car.body.linvel(), lap = e.tracker.lap;
      e.tracker.update(p.x, p.z, v.x, v.z, dt);
      if (e.tracker.lap > lap && e.tracker.lap > e.laps.length && e.time === null) {
        const t = this.clock - e.lapStart; e.laps.push(t); e.lapStart = this.clock;
        const best = e.best === null || t < e.best; if (best) e.best = t;
        if (e.laps.length >= this.laps) {
          e.time = this.clock; this.sort();
          if (e.you) this.events.push({ type: 'finish', place: this.placeOf(e) });
        } else if (e.you) { this.events.push({ type: 'lap', lap: e.laps.length + 1, time: t, best }); if (e.laps.length === this.laps - 1) this.events.push({ type: 'finalLap' }); }
      }
      if (e.driver && !e.remote && e.driver.stuck > 4.5) { this.recover(e); e.driver.stuck = 0; }
    }
    this.sort();
    const now = this.placeOf(this.you);
    if (now !== this.place && this.you.time === null) {
      // Announce a place only once it has held for a moment, so side-by-side cars do not flicker.
      if ((this.settle += dt) > 0.6) { if (this.clock > 4) this.events.push({ type: 'position', place: now, up: now < this.place }); this.place = now; this.settle = 0; }
    } else this.settle = 0;
    if (!this.over && this.you.time !== null && ((this.sinceDone += dt) > 45 || this.entrants.every((e) => e.time !== null || e.gone))) { this.over = true; this.events.push({ type: 'over' }); }
  }

  /** Put a car back on the route where it left it. */
  recover(e: Entrant, drift?: DriftScore) {
    const at = this.track.at(e.tracker.s, Math.max(-4, Math.min(4, e.tracker.lateral)));
    e.car.reset(at.x, at.z, at.yaw); drift?.reset();
  }

  private sort() {
    this.order.sort((a, b) => (a.time !== null || b.time !== null ? (a.time ?? Infinity) - (b.time ?? Infinity) : b.tracker.distance - a.tracker.distance));
  }
  /** Final classification; anyone still running is placed by distance covered. */
  results() { return this.order.map((e, i) => ({ place: i + 1, id: e.id, name: e.name, time: e.time, best: e.best, you: e.you, gone: e.gone })); }
}

export const POINTS = [10, 8, 6, 5, 4, 3, 2, 1];
export const RIVALS = ['Mara Voss', 'Dez Okafor', 'Ilya Renn', 'June Castell', 'Tomas Brandt'];
export type { Difficulty };
