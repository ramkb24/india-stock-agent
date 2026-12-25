import { beforeEach, expect, it } from 'vitest';
import { CITIES, generateCity, roundedRectDistance } from '../src/sim/city';
import { STEP, Simulation } from '../src/sim/simulation';
import { NO_INPUT, type DriveInput } from '../src/sim/vehicle';

const ring = CITIES.harbour.ring;
let sim: Simulation;
beforeEach(async () => { sim = await Simulation.create(); });
const run = (s: number, i: Partial<DriveInput>, each?: () => void) => {
  for (let n = 0; n < s / STEP; n++) { sim.fixedStep({ ...NO_INPUT, ...i }); each?.(); }
};
const pos = () => sim.car.body.translation();

it('generates the same city every time, with buildings clear of roads', () => {
  const a = generateCity(), b = generateCity();
  expect(a).toEqual(b);
  expect(a.buildings.length).toBeGreaterThan(300);
  for (const h of a.buildings) for (const r of a.roads) {
    const d = Math.abs((r.axis === 'z' ? h.x : h.z) - r.at) - (r.axis === 'z' ? h.w : h.d) / 2;
    expect(d).toBeGreaterThan(r.width / 2);
  }
});

it('sits level and still at rest', () => {
  run(3, {});
  expect(Math.abs(sim.car.speed)).toBeLessThan(0.02);
  expect(pos().y).toBeCloseTo(sim.car.spec.comHeight, 1);
  expect(sim.car.upright).toBeGreaterThan(0.999);
  expect(sim.car.wheels.every((w) => w.grounded)).toBe(true);
});

it('accelerates like a sports car and runs straight', () => {
  sim.place(600, -470, 0); run(0.5, {});
  let t100 = 0, t = 0, top = 0;
  run(16, { throttle: 1 }, () => { t += STEP; top = Math.max(top, sim.car.speed); if (!t100 && sim.car.speed > 27.78) t100 = t; });
  console.log(`0-100 ${t100.toFixed(2)}s, ${(top * 3.6).toFixed(0)} km/h after ${(pos().z + 470).toFixed(0)} m, drift ${(pos().x - 600).toFixed(2)} m`);
  expect(t100).toBeGreaterThan(2.5); expect(t100).toBeLessThan(5);
  expect(top * 3.6).toBeGreaterThan(210);
});

it('brakes from 100 km/h in a plausible distance, then reverses', () => {
  sim.place(600, -470, 0);
  while (sim.car.speed < 27.78) sim.fixedStep({ ...NO_INPUT, throttle: 1 });
  const z = pos().z;
  while (sim.car.speed > 0.7) sim.fixedStep({ ...NO_INPUT, brake: 1 });
  const d = pos().z - z;
  console.log(`100-0 in ${d.toFixed(1)} m`);
  expect(d).toBeGreaterThan(24); expect(d).toBeLessThan(45);
  run(2, { brake: 1 });
  expect(sim.car.speed).toBeLessThan(-3);
  expect(sim.car.gear).toBe(-1);
});

it('steers right for right input, and corners flat out without spinning or rolling', () => {
  sim.place(237, -135, 0); // open lot
  run(1.6, { throttle: 0.7 });
  const x = pos().x; let slip = 0, up = 1, yr = 0;
  run(1.2, { throttle: 0.4, steer: 1 }, () => { slip = Math.max(slip, Math.abs(sim.car.slip)); up = Math.min(up, sim.car.upright); yr = Math.min(yr, sim.car.body.angvel().y); });
  console.log(`corner: slip ${(slip * 57.3).toFixed(1)} deg, lean ${(Math.acos(up) * 57.3).toFixed(1)} deg, yaw rate ${yr.toFixed(2)}, ${(sim.car.speed * 3.6).toFixed(0)} km/h`);
  expect(pos().x).toBeLessThan(x - 2);  // +Z forward, so right is -X
  expect(slip).toBeLessThan(0.35); expect(up).toBeGreaterThan(0.98);
});

it('handbrake breaks the rear loose, and it recovers on release', () => {
  sim.place(760, -300, 0);
  while (sim.car.speed < 22) sim.fixedStep({ ...NO_INPUT, throttle: 1 });
  let slip = 0;
  run(0.9, { steer: 0.8, handbrake: true }, () => { slip = Math.max(slip, Math.abs(sim.car.slip)); });
  run(1.5, { throttle: 0.3 });
  console.log(`handbrake slip ${(slip * 57.3).toFixed(0)} deg, after recovery ${(sim.car.slip * 57.3).toFixed(1)} deg`);
  expect(slip).toBeGreaterThan(0.3);
  expect(Math.abs(sim.car.slip)).toBeLessThan(0.15);
});

it('never escapes the city or goes through the ground under random driving', () => {
  let seed = 7; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let resets = 0;
  for (let i = 0; i < 160; i++) {
    run(1, { throttle: r() < 0.85 ? 1 : 0, brake: r() < 0.15 ? 1 : 0, steer: r() * 2 - 1, handbrake: r() < 0.1, nitro: r() < 0.2 });
    const p = pos();
    expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
    expect(p.y).toBeGreaterThan(0); expect(p.y).toBeLessThan(6);
    expect(roundedRectDistance(p.x, p.z, ring.half, ring.radius)).toBeLessThan(ring.width / 2 + 1);
    if (Math.abs(sim.car.speed) < 1 || sim.car.upright < 0.5) { sim.resetCar(); resets++; }
  }
  console.log('resets', resets);
}, 30000);

it('survives a head-on wall hit at speed', () => {
  sim.place(600, 200, Math.PI / 2);
  sim.car.body.setLinvel({ x: 70, y: 0, z: 0 }, true);
  run(2, { throttle: 1 });
  expect(pos().x).toBeLessThan(ring.half + ring.width / 2 + 1);
  expect(sim.car.takeImpact()).toBeGreaterThan(5);
});

// x = 760 is open ground beyond the city wall: room to slide without hitting anything
const startDrift = () => {
  sim.place(760, -300, 0);
  while (sim.car.speed < 22) sim.fixedStep({ ...NO_INPUT, throttle: 1 });
  run(0.45, { steer: 1, handbrake: true });
};

it('holds a drift on the throttle, scores it, and refills nitro', () => {
  sim.car.nitro = 0;
  startDrift();
  sim.car.nitro = 0;
  const seen: number[] = [], sp: number[] = [];
  run(3, { throttle: 1, steer: 0.35 }, () => { seen.push(Math.abs(sim.car.slip) * 57.3); sp.push(sim.car.speed); });
  const avg = seen.reduce((a, b) => a + b) / seen.length;
  console.log(`held drift: avg ${avg.toFixed(0)} min ${Math.min(...seen).toFixed(0)} max ${Math.max(...seen).toFixed(0)} deg, ${(sp[0] * 3.6).toFixed(0)}->${(sp.at(-1)! * 3.6).toFixed(0)} km/h, score ${sim.drift.points.toFixed(0)} x${sim.drift.multiplier}, nitro ${sim.car.nitro.toFixed(2)}`);
  expect(avg).toBeGreaterThan(20); expect(Math.max(...seen)).toBeLessThan(75);
  expect(sim.drift.multiplier).toBeGreaterThan(1);
  expect(sim.car.nitro).toBeGreaterThan(0.2);
});

it('steering changes the drift angle, and lifting off ends and banks it', () => {
  const angle = (steer: number) => { startDrift(); run(1.6, { throttle: 1, steer }); return Math.abs(sim.car.slip) * 57.3; };
  const into = angle(0.9), counter = angle(-0.3);
  console.log(`angle steering in ${into.toFixed(0)}, countering ${counter.toFixed(0)}`);
  expect(into).toBeGreaterThan(counter + 8);
  startDrift(); run(1.5, { throttle: 1, steer: 0.3 }); sim.events.length = 0;
  run(3, {});
  expect(Math.abs(sim.car.slip)).toBeLessThan(0.1);
  expect(sim.events[0]?.type).toBe('banked'); expect(sim.drift.total).toBeGreaterThan(0);
});

it('does not score or drift in ordinary cornering', () => {
  sim.place(760, -300, 0);
  while (sim.car.speed < 20) sim.fixedStep({ ...NO_INPUT, throttle: 1 });
  let d = 0; run(1.2, { throttle: 1, steer: 0.6 }, () => { d = Math.max(d, sim.car.drift); });
  expect(d).toBeLessThan(0.1); expect(sim.drift.points).toBe(0);
});

it('nitro pushes harder, runs out, and needs refilling', () => {
  const after = (nitro: boolean) => { sim.place(760, -300, 0); sim.car.nitro = 1; while (sim.car.speed < 30) sim.fixedStep({ ...NO_INPUT, throttle: 1 }); run(3, { throttle: 1, nitro }); return sim.car.speed * 3.6; };
  const a = after(false), b = after(true);
  console.log(`3 s from 108 km/h: ${a.toFixed(0)} plain, ${b.toFixed(0)} with nitro`);
  expect(b).toBeGreaterThan(a + 40);
  run(2.2, { throttle: 1, nitro: true }); expect(sim.car.nitro).toBeLessThan(0.03);
});

it('a crash loses the chain', () => {
  startDrift(); run(0.8, { throttle: 1, steer: 0.4 }); expect(sim.drift.points).toBeGreaterThan(0);
  const v = sim.car.body.linvel(); sim.car.body.setLinvel({ x: v.x * 0.5, y: 0, z: v.z * 0.5 }, true); sim.events.length = 0;
  run(0.1, {}); expect(sim.events[0]?.type ?? 'lost').toBe('lost'); expect(sim.drift.points).toBeLessThan(20);
});
