import { clamp } from './math';
import type { Track, Tracker } from './track';
import type { DriveInput, Vehicle } from './vehicle';

export type Difficulty = 'rookie' | 'pro' | 'legend';
/** Share of the car's real cornering and braking ability a driver dares to use. */
const SKILL: Record<Difficulty, number> = { rookie: 0.6, pro: 0.8, legend: 0.96 };
const THROTTLE: Record<Difficulty, number> = { rookie: 0.62, pro: 0.85, legend: 1 };

/** Computer driver. It only gets the controls a player has: pedals, wheel and nitro, on the same car physics. */
export class Driver {
  readonly input: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
  stuck = 0;
  private push: number;
  private speeds: Float32Array; private shift = 0; private bias: number; private back = 0; private tick = 0;

  constructor(private track: Track, private car: Vehicle, difficulty: Difficulty, variation: number, private grip: number) {
    this.push = THROTTLE[difficulty];
    const k = SKILL[difficulty] * (1 + (variation - 0.5) * 0.07);
    this.speeds = track.speeds(12.4 * k * grip, 9.2 * k * grip, 58 + 34 * k);
    this.bias = (variation - 0.5) * 2.4;
  }

  /** `gap` is metres behind (+) or ahead (-) of the player, used for a small catch-up effect. */
  update(t: Tracker, others: { car: Vehicle; tracker: Tracker }[], gap: number, dt: number) {
    const { car, track, input } = this, p = car.body.translation(), v = Math.max(0, car.speed);
    // Planning at 30 Hz is plenty, and keeps a full grid cheap on a phone.
    if (this.tick++ % 4) return input;
    dt *= 4;

    // Overtaking: pick the side with more room when closing on a slower car.
    let want = 0;
    for (const o of others) {
      if (o.car === car) continue;
      let d = o.tracker.s - t.s; if (d < -track.length / 2) d += track.length; if (d > track.length / 2) d -= track.length;
      const side = o.tracker.lateral - t.lateral;
      if (d > 0 && d < 8 + v * 0.6 && Math.abs(side) < 2.6 && o.car.speed < v + 2) want = o.tracker.lateral > 0 ? o.tracker.lateral - 3.2 : o.tracker.lateral + 3.2;
      else if (Math.abs(d) < 5 && Math.abs(side) < 3) want = t.lateral + (side > 0 ? -1.2 : 1.2);
    }
    this.shift += (want - this.shift) * Math.min(1, dt * (want ? 2.6 : 0.8));

    const ahead = 7 + v * 0.42, half = track.at(t.s + ahead).half - 2;
    const lane = track.lineAt(t.s + ahead) + this.bias * 0.6, mix = clamp(Math.abs(this.shift) / 2, 0, 1);
    const aim = track.at(t.s + ahead, clamp(lane * (1 - mix) + this.shift * mix, -half, half));
    let a = Math.atan2(aim.x - p.x, aim.z - p.z) - car.yaw; a = Math.atan2(Math.sin(a), Math.cos(a));   // + = left
    const L = car.spec.frontAxle + car.spec.rearAxle;
    input.steer = clamp(Math.atan((-2 * L * Math.sin(a)) / Math.max(6, Math.hypot(aim.x - p.x, aim.z - p.z))) / car.steerLimit(), -1, 1);

    const pace = 1 + clamp(gap / 300, -0.07, 0.08);
    const target = this.speeds[track.index(t.s + v * 0.12)] * pace;
    const over = v - target;
    input.throttle = over < -0.5 ? this.push + clamp(gap / 400, 0, 0.15) : over < 0.8 ? 0.45 : 0;
    input.brake = over > 1 ? clamp(over / 5, 0.15, 1) : 0;
    input.nitro = this.push > 0.7 && car.nitro > (car.boosting ? 0.05 : 0.6) && Math.abs(input.steer) < 0.25 && this.speeds[track.index(t.s + v * 2.6)] * pace > v + 8;

    // Wedged against something: back out, then try again. The race lifts the car out if that fails.
    this.stuck = car.speed < 1.5 && this.back <= 0 ? this.stuck + dt : Math.max(0, this.stuck - dt * 0.4);
    if (this.stuck > 1.6 && this.back <= 0 && this.stuck < 1.75) this.back = 1.3;
    if (this.back > 0) { this.back -= dt; input.throttle = 0; input.brake = 1; input.steer = -input.steer; input.nitro = false; }
    input.throttle = Math.min(1, input.throttle);
    if (this.grip < 0.8) input.throttle *= 0.9;
    return input;
  }
}
