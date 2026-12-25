import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { audio } from '../audio/audio';
import { commentary } from '../audio/commentary';
import { buzz } from '../input/haptics';
import { online } from '../net/online';
import type { Setup } from '../game/session';
import type { Turn } from '../sim/track';
import { actions, readInput } from '../input/controls';
import { clamp, damp, lerp } from '../sim/math';
import { STEP, Simulation } from '../sim/simulation';
import { NO_INPUT } from '../sim/vehicle';
import { useGame } from '../store';
import { buildCar, type CarView } from './carView';
import { buildCity, type CityView } from './cityView';
import { Effects } from './effects';
import { QUALITY, type Quality, type QualityName } from './quality';
import { scenery, type Scenery, type TimeOfDay, type Weather } from './environment';
import { buildEnvironment, buildPrecipitation, buildSky, type Sky } from './sky';
import { buildTrack, type TrackView } from './trackView';

/** Live values the HUD reads every frame without re-rendering React. */
export const telemetry = { speed: 0, rpm: 0, redline: 7800, gear: 1, fps: 0, scale: 1,
  nitro: 1, boosting: false, drift: { points: 0, multiplier: 1, window: 0, angle: 0, active: false, total: 0 },
  race: null as null | { place: number; field: number; lap: number; laps: number; time: number; lapTime: number; best: number | null; clock: number; waiting: boolean; wrong: boolean; done: boolean; turn: { dir: 1 | -1; tight: boolean; distance: number; inside: boolean } } };
/** The most recent drift result, for the HUD to announce. */
export const announce = { id: 0, text: '', good: true };
export const shout = (text: string, good = true) => { announce.id++; announce.text = text; announce.good = good; };
const ORDINAL = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const RIVAL_PAINT = ['#0d3b66', '#7a0c12', '#c9cac5', '#b3700a', '#124a2c'];

export const clockText = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(2).padStart(5, '0')}`;

const SPEED_BLUR = {
  uniforms: { tDiffuse: { value: null }, amount: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; varying vec2 vUv;
    void main(){ vec2 d = vUv - vec2(0.5, 0.47); float r = smoothstep(0.16, 0.75, length(d)); vec3 c = vec3(0.0);
      for (int i = 0; i < 8; i++) c += texture2D(tDiffuse, vUv - d * r * amount * (float(i) / 8.0)).rgb;
      gl_FragColor = vec4(c / 8.0, 1.0); }`,
};

const RIGS = {
  chase: { back: 5.5, up: 1.98, look: 0.95, ahead: 3.2, fov: 58 },
  close: { back: 4.1, up: 1.32, look: 0.85, ahead: 3.4, fov: 64 },
  bonnet: { back: 0, up: 0, look: 0, ahead: 0, fov: 70 },
};

export class Game {
  private env: THREE.WebGLRenderTarget;
  private city: CityView;
  private car: CarView;
  private composer: EffectComposer | null = null;
  private q: Quality;
  private sun = new THREE.DirectionalLight('#b9c9ec', 0.75);
  private lamps: THREE.PointLight[] = [];
  private pos = new THREE.Vector3(); private quat = new THREE.Quaternion(); private quat1 = new THREE.Quaternion();
  private camPos = new THREE.Vector3(); private camYaw = 0; private look = new THREE.Vector3();
  private shake = 0; private blend = 0; private menuTime = 0; private roll = 0;
  private frames: number[] = []; private scale = 1; private sinceScale = 0;
  private size = new THREE.Vector2();
  private fx: Effects; private blur: ShaderPass | null = null; private boost = 0; private sway = 0;
  private paint = ''; private resize = true;

  private e: Scenery; private sky: Sky; private rain: ReturnType<typeof buildPrecipitation>;
  private rivals = new Map<string, CarView>(); private track: TrackView | null = null; private called: Turn | null = null; private lastTurnDistance = 0;
  private finishing = 0; private tankFull = true;

  constructor(readonly sim: Simulation, private gl: THREE.WebGLRenderer, private scene: THREE.Scene, private cam: THREE.PerspectiveCamera, quality: QualityName, time: TimeOfDay, weather: Weather) {
    this.q = QUALITY[quality]; const e = (this.e = scenery(time, weather));
    sim.setGrip(e.grip);
    gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = e.exposure;
    gl.shadowMap.enabled = this.q.shadows > 0; gl.shadowMap.type = THREE.PCFShadowMap;
    this.env = buildEnvironment(gl, e);
    scene.fog = new THREE.FogExp2(e.fog, e.fogDensity);
    this.city = buildCity(sim.city, this.q, this.env.texture, e);
    this.car = buildCar(this.q, this.env.texture, sim.car.spec, { hero: true, reflect: this.q.reflections && e.wet > 0.05, lights: e.lamps });
    this.fx = new Effects(this.q.smoke, this.q.skids, sim.car.spec.comHeight);
    this.car.root.add(this.fx.flames.group); scene.add(this.fx.world);
    sim.onStep = () => this.fx.sample(sim.car, STEP);
    this.sky = buildSky(gl, scene, e, this.q.sky, this.q.starCount);
    this.rain = buildPrecipitation(e, this.q.rain); if (this.rain) scene.add(this.rain.points);
    this.sun.color.set(e.sun); this.sun.intensity = e.sunPower;
    scene.add(this.sky.group, this.city.group, this.car.root, ...(this.car.mirror ? [this.car.mirror] : []), new THREE.HemisphereLight(e.hemiSky, e.hemiGround, e.hemi), this.sun, this.sun.target);
    if (this.q.shadows) {
      this.sun.castShadow = true; this.sun.shadow.mapSize.setScalar(e.wideShadow ? 2048 : this.q.shadows);
      Object.assign(this.sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 60 });
      if (e.wideShadow) Object.assign(this.sun.shadow.camera, { left: -75, right: 75, top: 75, bottom: -75, near: 1, far: 420 });
      this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = e.wideShadow ? 0.12 : 0.02; this.sun.shadow.radius = 3;
    }
    for (let i = 0; i < (e.lamps > 0.5 ? this.q.streetLights : 0); i++) { const p = new THREE.PointLight('#ffae66', 0, 26, 1.6); this.lamps.push(p); scene.add(p); }
    if (this.q.bloom) {
      this.composer = new EffectComposer(gl, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
      this.composer.addPass(new RenderPass(scene, cam));
      this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(4, 4), e.day ? 0.12 : 0.38, 0.55, e.day ? 1.6 : 0.95));
      if (this.q.speedBlur) this.composer.addPass((this.blur = new ShaderPass(SPEED_BLUR)));
      this.composer.addPass(new OutputPass());
    }
    cam.near = 0.12; cam.far = this.q.far + 600;
    actions.reset = () => { sim.resetCar(); this.fx.clear(); this.snapCamera(); };
    this.snapCamera();
    if (sim.race) this.showRace(); // graphics settings changed mid-race
  }

  /** Cars, gantry and guidance for the race now in the simulation. */
  private showRace() {
    this.clearRace();
    const { sim, e, q } = this, race = sim.race!;
    sim.others.forEach((o, i) => {
      const v = buildCar(q, this.env.texture, sim.car.spec, { hero: false, reflect: q.speedBlur && e.wet > 0.05, lights: e.lamps, seed: i });
      v.setPaint(RIVAL_PAINT[i % 5], true);
      this.rivals.set(o.entrant.id, v); this.scene.add(v.root); if (v.mirror) this.scene.add(v.mirror);
    });
    this.track = buildTrack(race.track); this.scene.add(this.track.group);
  }
  private clearRace() {
    for (const v of this.rivals.values()) { this.scene.remove(v.root); if (v.mirror) this.scene.remove(v.mirror); v.dispose(); }
    this.rivals.clear();
    if (this.track) { this.scene.remove(this.track.group); this.track.dispose(); this.track = null; }
    telemetry.race = null; this.called = null; this.finishing = 0;
  }
  startRace(s: Setup) {
    const race = this.sim.startRace(s.circuit, s.laps, s.slot, s.difficulty, s.field, undefined, s.you);
    race.hold = s.mode === 'online';
    this.sim.setGrip(this.e.grip); this.fx.clear(); this.showRace(); this.snapCamera(); this.blend = 0;
    if (s.mode !== 'online') commentary.intro(this.sim.city.spec.name, race.track.name, s.laps);
  }

  private snapCamera() { this.camYaw = this.sim.car.yaw; this.camPos.set(Infinity, 0, 0); }

  toStart() { this.clearRace(); this.sim.toSpawn(); this.fx.clear(); this.snapCamera(); this.menuTime = 0; }

  frame(dt: number) {
    const s = useGame.getState(), { sim } = this;
    this.adapt(dt);
    dt = Math.min(dt, 0.1);
    const input = readInput(); // polled in every phase so a gamepad can un-pause
    const net = s.setup?.mode === 'online' && !!sim.race, driving = s.phase === 'driving';
    const moving = driving || s.phase === 'menu' || s.phase === 'results' || (net && s.phase === 'paused'); // a shared race cannot stop
    if (net) online.beforeFrame(sim, dt);
    const a = moving ? sim.advance(dt, driving ? input : NO_INPUT) : 1;

    this.pos.lerpVectors(sim.prev.p, sim.curr.p, a);
    const q0 = sim.prev.q, q1 = sim.curr.q;
    this.quat.set(q0.x, q0.y, q0.z, q0.w).slerp(this.quat1.set(q1.x, q1.y, q1.z, q1.w), a);
    this.car.root.position.copy(this.pos); this.car.root.quaternion.copy(this.quat);
    if (moving) this.car.update(sim.car, dt);
    this.sim.easy = s.help === 'easy';
    const look = s.paint + s.livery + s.glow;
    if (this.paint !== look) { this.paint = look; this.car.setPaint(s.paint, s.livery, s.glow); }

    let nearest = Infinity, near: (typeof sim.others)[number] | null = null;
    for (const o of sim.others) {
      const v = this.rivals.get(o.entrant.id); if (!v) continue;
      if (o.entrant.gone) { v.root.visible = false; if (v.mirror) v.mirror.visible = false; continue; }
      v.root.position.lerpVectors(o.prev.p, o.curr.p, a);
      const r0 = o.prev.q, r1 = o.curr.q; v.root.quaternion.set(r0.x, r0.y, r0.z, r0.w).slerp(this.quat1.set(r1.x, r1.y, r1.z, r1.w), a);
      const d = v.root.position.distanceTo(this.pos); if (d < nearest) { nearest = d; near = o; }
      if (moving) v.update(o.entrant.car, dt);
    }
    audio.rival(near && near.entrant.car, nearest, near ? clamp(-((near.curr.p.x - this.pos.x) * Math.cos(this.camYaw) - (near.curr.p.z - this.pos.z) * Math.sin(this.camYaw)) / 12, -1, 1) : 0);

    const hit = sim.car.takeImpact();
    if (hit > 2) this.shake = Math.min(1, this.shake + hit / 16);
    if (hit > 1.6 && driving) { audio.crash(hit); buzz(40 + hit * 12, clamp(hit / 12, 0.25, 1)); if (hit > 7) commentary.crash(); }
    this.shake *= 1 - damp(5, dt);
    for (const e of sim.events.splice(0)) {
      if (e.type === 'banked') { shout(`+${e.points.toLocaleString('en')}`); audio.bank(); if (e.points > 4000) commentary.drift(); } else shout('Drift lost', false);
    }
    const full = sim.car.nitro > 0.98; if (full && !this.tankFull && driving) shout('Nitro full'); if (full || sim.car.nitro < 0.7) this.tankFull = full;
    if (moving) this.boost = this.fx.update(sim.car, dt, this.gl.domElement.height, this.cam.fov);
    audio.update(sim.car, dt);
    if (driving && this.boost > 0.5) buzz(18, 0.25);
    this.raceFrame(dt, driving);
    if (net) online.afterFrame(sim, dt);

    this.updateCamera(dt, s.phase === 'menu', s.camera);
    this.updateLights(dt);

    telemetry.speed = Math.abs(sim.car.speed); telemetry.rpm = sim.car.rpm; telemetry.gear = sim.car.gear;
    telemetry.redline = sim.car.spec.redline; telemetry.nitro = sim.car.nitro; telemetry.boosting = sim.car.boosting;
    const d = sim.drift, t = telemetry.drift;
    t.points = d.points; t.multiplier = d.multiplier; t.window = d.window; t.angle = d.angle; t.active = d.active; t.total = d.total;
    if (this.blur) { this.blur.uniforms.amount.value = s.phase === 'driving' ? this.boost * 0.19 + clamp((telemetry.speed - 45) / 40, 0, 1) * 0.05 : 0; this.blur.enabled = this.blur.uniforms.amount.value > 0.004; }

    if (this.composer) this.composer.render(dt); else this.gl.render(this.scene, this.cam);
    this.fx.after();
  }

  private raceFrame(dt: number, driving: boolean) {
    const race = this.sim.race;
    if (!race) { telemetry.race = null; return; }
    const you = race.you, car = this.sim.car, t = you.tracker, next = race.track.nextTurn(t.s), st = useGame.getState();
    this.track?.update(t.s, Math.max(0, car.speed));
    if (this.track) this.track.group.children[0].visible = st.arrows && you.time === null;
    const dist = Math.max(0, next.distance);
    telemetry.race = {
      place: race.placeOf(you), field: race.entrants.filter((e) => !e.gone).length, lap: clamp(you.laps.length + 1, 1, race.laps), laps: race.laps, time: Math.max(0, you.time ?? race.clock),
      lapTime: Math.max(0, race.clock - you.lapStart), best: you.best, clock: race.clock, waiting: race.hold, wrong: t.wrongWay > 1 && race.clock > 0, done: you.time !== null,
      turn: { dir: next.turn.dir, tight: next.turn.tight, distance: dist, inside: dist === 0 },
    };
    if (driving && race.clock > 0 && you.time === null && dist > 0 && dist < Math.max(45, car.speed * 2.3) && this.called !== next.turn) { this.called = next.turn; commentary.turn(next.turn.dir, next.turn.tight); }
    if (dist > this.lastTurnDistance + 20) this.called = null; // on to the next corner
    this.lastTurnDistance = dist;
    if (t.wrongWay > 1.5 && race.clock > 0) commentary.wrongWay();
    for (const e of race.events.splice(0)) {
      if (e.type === 'count') { audio.beep(440, 0.16); buzz(30, 0.4); commentary.count(e.n); }
      else if (e.type === 'go') { audio.beep(880, 0.5); buzz(140, 0.8); shout('Go'); commentary.go(); }
      else if (e.type === 'lap') { audio.bank(); shout(`${e.best ? 'Best lap' : 'Lap'} ${clockText(e.time)}`); }
      else if (e.type === 'finalLap') { commentary.finalLap(race.placeOf(you)); audio.lift(); }
      else if (e.type === 'position') { shout(ORDINAL[e.place], e.up); commentary.position(e.place, e.up); }
      else if (e.type === 'finish') { audio.beep(1175, 0.7); buzz(260, 1); shout(`Finished ${ORDINAL[e.place]}`); commentary.finish(e.place, race.entrants.length); this.finishing = 3; }
    }
    if (this.finishing > 0 && (this.finishing -= dt) <= 0 && useGame.getState().phase !== 'menu') useGame.getState().set({ phase: 'results' });
  }

  private updateCamera(dt: number, menu: boolean, mode: keyof typeof RIGS) {
    const { cam, sim, pos } = this, car = sim.car, rig = RIGS[mode];
    const v = car.body.linvel(), speed = Math.hypot(v.x, v.z), fast = clamp(speed / 75, 0, 1);

    // Follow a blend of heading and direction of travel, so slides show the car's flank.
    let want = car.yaw;
    if (speed > 4 && car.speed > 0) { const d = Math.atan2(v.x, v.z) - car.yaw; want += Math.atan2(Math.sin(d), Math.cos(d)) * 0.55; }
    const diff = Math.atan2(Math.sin(want - this.camYaw), Math.cos(want - this.camYaw));
    this.camYaw += diff * damp(6.5, dt);

    const fresh = this.camPos.x === Infinity;
    // Nitro: the car surges ahead of the camera. Drift: swing wide to show the flank.
    this.sway += (clamp(car.slip, -0.8, 0.8) * car.drift - this.sway) * damp(3.5, dt);
    const back = rig.back + fast * 0.9 + this.boost * 1.15 + Math.abs(this.sway) * 0.7, sin = Math.sin(this.camYaw), cos = Math.cos(this.camYaw);
    const goal = new THREE.Vector3(pos.x - sin * back + cos * this.sway * 1.1, pos.y + rig.up - 0.46, pos.z - cos * back - sin * this.sway * 1.1);
    const eye = new THREE.Vector3(pos.x, pos.y + 1.0, pos.z);
    const dir = goal.clone().sub(eye), dist = dir.length(); dir.divideScalar(dist || 1);
    const clear = sim.probe(eye, dir, dist + 0.4);
    if (clear < dist + 0.4) goal.copy(eye).addScaledVector(dir, Math.max(1.2, clear - 0.4));
    if (fresh) this.camPos.copy(goal);
    else { this.camPos.x = goal.x; this.camPos.z = goal.z; this.camPos.y += (goal.y - this.camPos.y) * damp(12, dt); }
    this.look.set(pos.x + sin * rig.ahead, pos.y + rig.look - 0.3, pos.z + cos * rig.ahead);
    let fov = rig.fov + fast * 17 + this.boost * 17;

    const position = this.camPos.clone(), target = this.look.clone();
    let bank = -this.sway * 0.045;
    if (mode === 'bonnet') {
      position.set(0, 0.62, 0.55).applyQuaternion(this.quat).add(pos);
      target.set(0, 0.45, 12).applyQuaternion(this.quat).add(pos);
      this.roll += (Math.asin(clamp(new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat).y, -1, 1)) * 0.6 - this.roll) * damp(12, dt);
      bank += this.roll;
    }

    // Menu: slow showroom orbit, easing into the driving camera on start.
    this.blend += ((menu ? 1 : 0) - this.blend) * (fresh && menu ? 1 : damp(menu ? 3 : 2.6, dt));
    if (this.blend > 0.002) {
      this.menuTime += dt;
      // Behind the car, looking past it out to sea, where the galaxies (or the eclipse) hang.
      const narrow = cam.aspect < 1.2, az = car.yaw + (narrow ? 0.44 : 0.56) + Math.sin(this.menuTime * 0.09) * 0.13, r = narrow ? 6.4 : 5.7;
      const orbit = new THREE.Vector3(pos.x - Math.sin(az) * r, pos.y + 0.02, pos.z - Math.cos(az) * r);
      // Aim to the left of the car (+X side) so it sits clear of the menu column.
      const side = narrow ? 0 : 1.5;
      const at = new THREE.Vector3(pos.x + Math.cos(az) * side, pos.y + (narrow ? 0.5 : 0.92), pos.z - Math.sin(az) * side);
      const b = this.blend * this.blend * (3 - 2 * this.blend);
      position.lerp(orbit, b); target.lerp(at, b); fov = lerp(fov, narrow ? 62 : 50, b); bank *= 1 - b;
    }
    if (this.boost > 0.05 && !menu) { const t = performance.now() / 1000, k = this.boost * 0.014; position.x += Math.sin(t * 57) * k; position.y += Math.sin(t * 73) * k; }
    if (this.shake > 0.01) {
      const k = this.shake * 0.16, t = performance.now() / 1000;
      position.x += Math.sin(t * 71) * k; position.y += Math.sin(t * 83 + 1) * k; position.z += Math.sin(t * 77 + 2) * k;
    }
    if (speed > 45 && !menu) position.y += Math.sin(performance.now() * 0.045) * 0.004 * fast;
    cam.position.copy(position); cam.up.set(0, 1, 0); cam.lookAt(target);
    if (bank) cam.rotateZ(bank);
    // Keep horizontal view sensible on tall screens.
    const f = cam.aspect < 1 ? Math.min(95, fov / Math.max(0.6, cam.aspect)) : fov;
    if (Math.abs(cam.fov - f) > 0.01) { cam.fov = f; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld();
  }

  private updateLights(dt: number) {
    const { pos } = this;
    const D = this.e.sunDir, far = this.e.wideShadow ? 200 : 30, snap = this.e.wideShadow ? 8 : 0.001;
    this.sun.target.position.set(Math.round(pos.x / snap) * snap, this.e.wideShadow ? 0 : pos.y, Math.round(pos.z / snap) * snap); // stepped, so building shadows hold still
    this.sun.position.set(D[0], D[1], D[2]).normalize().multiplyScalar(far).add(this.sun.target.position);
    const v = this.sim.car.body.linvel(); this.rain?.update(dt, v.x, v.z, this.gl.domElement.height, this.cam.fov);
    if (!this.lamps.length) return;
    // Real lights are expensive, so a couple travel to whichever street lamps are closest.
    const near = this.sim.city.lamps.map((l) => ({ l, d: (l.x - pos.x) ** 2 + (l.z - pos.z) ** 2 })).sort((a, b) => a.d - b.d);
    const edge = Math.sqrt(near[this.lamps.length].d);
    this.lamps.forEach((p, i) => {
      const { l, d } = near[i];
      p.position.set(l.x + Math.sin(l.yaw) * 2.3, 7.6, l.z + Math.cos(l.yaw) * 2.3);
      p.intensity = 260 * this.e.lamps * clamp((edge - Math.sqrt(d)) / 7, 0, 1); // fades to nothing before it jumps
    });
  }

  /** Dynamic resolution: hold a playable frame rate before anything else. */
  private adapt(dt: number) {
    if (dt < 0.5) this.frames.push(dt);
    this.sinceScale += dt;
    const base = Math.min(window.devicePixelRatio || 1, this.q.maxDpr);
    if (this.frames.length >= 45) {
      const sorted = [...this.frames].sort((a, b) => a - b), median = sorted[22];
      telemetry.fps = Math.round(1 / median); this.frames.length = 0;
      if (median > 1 / 48 && this.sinceScale > 1) { this.scale = Math.max(this.q.minDpr / base, this.scale * 0.88); this.sinceScale = 0; }
      else if (median < 1 / 57 && this.sinceScale > 6 && this.scale < 1) { this.scale = Math.min(1, this.scale * 1.08); this.sinceScale = 0; }
    }
    const dpr = base * Math.min(1, this.scale), w = this.gl.domElement.clientWidth, h = this.gl.domElement.clientHeight;
    telemetry.scale = dpr;
    this.gl.getSize(this.size);
    if (w && h && (this.resize || Math.abs(this.gl.getPixelRatio() - dpr) > 0.01 || this.size.x !== w || this.size.y !== h)) {
      this.resize = false;
      this.gl.setPixelRatio(dpr); this.gl.setSize(w, h, false);
      this.composer?.setPixelRatio(dpr); this.composer?.setSize(w, h);
      this.cam.aspect = w / h; this.cam.updateProjectionMatrix();
    }
  }

  dispose() {
    this.clearRace(); this.rain?.dispose(); this.sky.dispose();
    this.sim.onStep = null; this.fx.dispose(); this.blur?.dispose();
    this.city.dispose(); this.car.dispose(); this.env.dispose(); this.composer?.dispose();
    this.sun.dispose(); this.scene.clear();
  }
}
