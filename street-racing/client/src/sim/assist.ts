import { clamp } from './math';
import type { Track, Tracker } from './track';
import type { DriveInput, Vehicle } from './vehicle';

/**
 * Easy driving. It leans on the wheel towards the road ahead, lifts and brakes when a bend is coming
 * too fast, and turns a tap of nitro into a full burst. It never takes over: hands off, the car still
 * runs wide in a sharp corner, and any slide you start yourself is left alone.
 */
export class Assist {
  private speeds: Float32Array | null; private burst = 0; private held = false;
  constructor(private track: Track | null, grip: number) { this.speeds = track && track.speeds(10.5 * grip, 7 * grip, 130); }

  apply(input: DriveInput, car: Vehicle, t: Tracker | null, dt: number): DriveInput {
    const out = { ...input }, v = car.speed;
    if (input.nitro && !this.held) this.burst = 1.3;
    this.held = input.nitro; this.burst = input.brake > 0.1 || input.handbrake ? 0 : Math.max(0, this.burst - dt);
    if (this.burst > 0) out.nitro = true;
    if (out.nitro && car.nitro > 0 && input.brake < 0.1) out.throttle = 1;
    if (!t || !this.track || !this.speeds || v < 6 || input.handbrake || car.drift > 0.3) return out;

    const road = this.track.at(t.s), p = car.body.translation();
    if (t.away > road.half + 6) return out;
    const ahead = 8 + v * 0.48, half = this.track.at(t.s + ahead).half - 2.6;
    const lane = clamp(t.lateral * 0.7 + this.track.lineAt(t.s + ahead) * 0.3, -half, half), aim = this.track.at(t.s + ahead, lane);
    let a = Math.atan2(aim.x - p.x, aim.z - p.z) - car.yaw; a = Math.atan2(Math.sin(a), Math.cos(a));
    if (Math.abs(a) > 1.1) return out;
    const L = car.spec.frontAxle + car.spec.rearAxle;
    const help = clamp(Math.atan((-2 * L * Math.sin(a)) / ahead) / car.steerLimit(), -1, 1), mine = input.steer;
    out.steer = clamp(Math.abs(mine) < 0.05 ? help * 0.6 : mine * help >= 0 ? mine * 0.42 + help * 0.72 : mine * 0.6 + help * 0.4, -1, 1);

    const over = v / this.speeds[this.track.index(t.s + v * 0.12)];
    if (over > 1.03) { out.throttle = Math.min(out.throttle, 0.15); out.nitro = false; this.burst = 0; }
    if (over > 1.07) out.brake = Math.max(out.brake, clamp((over - 1.04) * 5, 0, 0.9));
    return out;
  }
}
