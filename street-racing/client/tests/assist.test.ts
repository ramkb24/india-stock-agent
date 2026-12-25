import { expect, it } from 'vitest';
import { STEP, Simulation } from '../src/sim/simulation';
import type { CityId } from '../src/sim/city';

/** A clumsy player: never brakes, only full-lock taps, and reacts a quarter of a second late. */
async function clumsy(city: CityId, easy: boolean) {
  const sim = await Simulation.create(city); sim.easy = easy;
  const r = sim.startRace(0, 1, 0, 'pro', []), late: number[] = []; let hits = 0, quiet = 0, stuck = 0, resets = 0;
  for (let t = 0; t < 200 && r.you.time === null; t += STEP) {
    const s = r.you.tracker.s, v = Math.max(8, sim.car.speed), aim = r.track.at(s + 6 + v * 0.45), p = sim.car.body.translation();
    let a = Math.atan2(aim.x - p.x, aim.z - p.z) - sim.car.yaw; a = Math.atan2(Math.sin(a), Math.cos(a));
    late.push(Math.abs(a) > 0.07 ? -Math.sign(a) : 0);
    sim.fixedStep({ throttle: 1, brake: 0, steer: late.length > 30 ? late.shift()! : 0, handbrake: false, nitro: false });
    stuck = r.clock > 1 && Math.abs(sim.car.speed) < 1.5 ? stuck + STEP : 0; if (stuck > 1.5) { sim.resetCar(); resets++; stuck = 0; }
    quiet -= STEP; if (sim.car.jolt > 2.5 && quiet < 0) { hits++; quiet = 0.5; }
  }
  return { hits, resets, time: r.you.time };
}
for (const city of ['harbour', 'palmera', 'norrholm'] as const) it(`easy driving keeps a clumsy player out of the walls in ${city}`, async () => {
  const off = await clumsy(city, false), on = await clumsy(city, true);
  console.log(city, 'unaided', off, 'easy', on);
  expect(on.time).not.toBeNull(); expect(on.hits).toBeLessThanOrEqual(2); expect(on.resets).toBe(0); expect(on.time!).toBeLessThan(off.time ?? 999);
}, 60000);
it('a tap of nitro gives a full burst in easy driving, and braking cancels it', async () => {
  const sim = await Simulation.create('harbour'); sim.easy = true; const none = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
  while (sim.car.speed < 20) sim.fixedStep({ ...none, throttle: 1 });
  sim.car.nitro = 1; sim.fixedStep({ ...none, nitro: true }); for (let i = 0; i < 100; i++) sim.fixedStep(none);
  expect(sim.car.boosting).toBe(true); sim.fixedStep({ ...none, brake: 1 }); sim.fixedStep(none); expect(sim.car.boosting).toBe(false);
});
