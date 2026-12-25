import { clamp } from './math';
import type { Vehicle } from './vehicle';

export type DriftEvent = { type: 'banked'; points: number } | { type: 'lost'; points: number };

/** Turns real vehicle motion into a drift score, and feeds the nitro tank. */
export class DriftScore {
  points = 0;        // current chain, before the multiplier
  multiplier = 1;
  total = 0; best = 0;
  active = false;
  angle = 0;         // degrees
  private held = 0; private grace = 0;
  static readonly GRACE = 1.3;   // seconds allowed between linked slides
  static readonly MAX = 5;

  /** `crash` is the largest sudden velocity change this step, m/s. */
  step(car: Vehicle, crash: number, dt: number): DriftEvent | null {
    const grounded = car.wheels.some((w) => !w.front && w.grounded);
    this.angle = Math.abs(car.slip) * 57.2958;
    this.active = grounded && car.speed > 7 && this.angle > 12 && this.angle < 100 && car.drift > 0.4;

    // Nitro: slides fill it quickest, speed fills it steadily, cruising barely at all.
    if (!car.boosting) {
      const rate = this.active ? 0.09 + this.angle * 0.0016 : 0.012 + 0.03 * clamp((car.speed - 25) / 30, 0, 1);
      car.nitro = Math.min(1, car.nitro + rate * dt);
    }

    if (crash > 4 && this.points > 0) return this.finish('lost');
    if (this.active) {
      this.points += clamp(this.angle, 0, 65) * car.speed * 0.32 * dt;
      this.held += dt; this.grace = DriftScore.GRACE;
      this.multiplier = Math.min(DriftScore.MAX, 1 + Math.floor(this.held / 1.6));
    } else if (this.points > 0 && (this.grace -= dt) <= 0) return this.finish('banked');
    return null;
  }

  /** Remaining share of the window for linking another slide. */
  get window() { return this.points > 0 ? clamp(this.grace / DriftScore.GRACE, 0, 1) : 0; }

  reset() { this.points = 0; this.held = 0; this.multiplier = 1; this.active = false; }

  private finish(type: 'banked' | 'lost'): DriftEvent | null {
    const points = Math.round(this.points * this.multiplier);
    this.reset();
    if (points < 50) return null;   // ignore twitches
    if (type === 'banked') { this.total += points; this.best = Math.max(this.best, points); }
    return { type, points };
  }
}
