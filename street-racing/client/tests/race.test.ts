import { expect, it } from 'vitest';
import { STEP, Simulation } from '../src/sim/simulation';
import { NO_INPUT } from '../src/sim/vehicle';
import type { RaceEvent } from '../src/sim/race';
import { race } from './helper';

it('harder drivers are faster, and snow slows everyone', async () => {
  const best = async (d: 'rookie' | 'legend', g = 1) => { const x = await race('palmera', 0, 1, d, g); expect(x.times.every((t) => t !== null)).toBe(true); return Math.min(...x.ai.map((e) => e.best!)); };
  const [a, b, c] = [await best('rookie'), await best('legend'), await best('legend', 0.68)];
  expect(b).toBeLessThan(a - 3); expect(c).toBeGreaterThan(b + 2);
}, 60000);
it('holds the grid until go, and cutting across the city earns nothing', async () => {
  const sim = await Simulation.create('harbour'); const r = sim.startRace(0, 2, 0, 'pro', []);
  const p0 = sim.car.body.translation(); for (let t = 0; t < 4; t += STEP) sim.fixedStep({ ...NO_INPUT, throttle: 1 });
  const p1 = sim.car.body.translation(); expect(Math.hypot(p1.x - p0.x, p1.z - p0.z)).toBeLessThan(0.3); expect(sim.car.rpm).toBeGreaterThan(3000);
  for (let t = 0; t < 1; t += STEP) sim.fixedStep(NO_INPUT);
  const before = r.you.tracker.distance, far = r.track.at(r.track.length * 0.6);
  sim.place(far.x, far.z, far.yaw); for (let t = 0; t < 1; t += STEP) sim.fixedStep(NO_INPUT);
  expect(r.you.tracker.distance).toBeLessThan(before + 60); expect(r.you.time).toBeNull();
});
it('counts laps and times for the player', async () => {
  const sim = await Simulation.create('palmera'); const r = sim.startRace(0, 2, 0, 'pro', []);
  const you = r.you, seen: RaceEvent[] = [];
  r.inputFor = (e, _p, dt) => (r.clock < 0 ? { ...NO_INPUT, handbrake: true } : e.driver!.update(e.tracker, r.entrants, 0, dt));
  for (let t = 0; t < 260 && !r.over; t += STEP) { sim.fixedStep(NO_INPUT); seen.push(...r.events.splice(0)); }
  expect(you.laps.length).toBe(2); expect(you.time!).toBeCloseTo(you.laps[0] + you.laps[1], 1);
  expect(seen.map((e) => e.type)).toEqual(['count', 'count', 'count', 'go', 'lap', 'finalLap', 'finish', 'over']);
}, 60000);
