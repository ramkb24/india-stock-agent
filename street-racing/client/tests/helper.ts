import { expect, it } from 'vitest';
import { CITIES, type CityId } from '../src/sim/city';
import { STEP, Simulation } from '../src/sim/simulation';
import { NO_INPUT } from '../src/sim/vehicle';
import { RIVALS, type RaceEvent } from '../src/sim/race';

// The player's car is parked at the back unless `drive` hands it to a computer driver.
export async function race(city: CityId, circuit: number, laps: number, difficulty: 'rookie' | 'pro' | 'legend', grip = 1, limit = 420) {
  const sim = await Simulation.create(city); sim.setGrip(grip);
  const r = sim.startRace(circuit, laps, 5, difficulty, RIVALS.map((name, i) => ({ id: 'r' + i, name })));
  const ai = r.entrants.filter((e) => !e.you), events: RaceEvent[] = []; let resets = 0, away = 0, bumps = 0;
  const rec = r.recover.bind(r); r.recover = (e, d) => { resets++; rec(e, d); };
  for (let t = 0; t < limit && ai.some((e) => e.time === null); t += STEP) {
    sim.fixedStep(NO_INPUT); events.push(...r.events.splice(0));
    for (const e of ai) { away = Math.max(away, e.tracker.away); if (e.car.jolt > 4) bumps++; }
  }
  const times = ai.map((e) => e.time);
  console.log(`${city} ${r.track.name} ${difficulty} g${grip}: ${r.track.length.toFixed(0)} m, best laps ${ai.map((e) => e.best?.toFixed(1)).join(' ')}, resets ${resets}, max away ${away.toFixed(0)} m, hits ${bumps}`);
  return { sim, r, ai, times, resets, events };
}
export const circuits = (id: CityId) => CITIES[id].circuits.forEach((_, i) =>
  it(`computer drivers finish ${id} circuit ${i}`, async () => {
    const x = await race(id, i, 1, 'pro');
    expect(x.times.every((t) => t !== null)).toBe(true); expect(x.resets).toBeLessThan(3);
    expect(x.events.filter((e) => e.type === 'count').length).toBe(3); expect(x.events.some((e) => e.type === 'go')).toBe(true);
  }, 60000));
