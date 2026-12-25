import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { actions, readInput } from '../input/controls';
import { clamp, damp, lerp } from '../sim/math';
import { Simulation, SPAWN } from '../sim/simulation';
import { NO_INPUT } from '../sim/vehicle';
import { useGame } from '../store';
import { buildCar, type CarView } from './carView';
import { buildCity, type CityView } from './cityView';
import { QUALITY, type Quality, type QualityName } from './quality';
import { FOG, buildEnvironment, buildSky } from './sky';

/** Live values the HUD reads every frame without re-rendering React. */
export const telemetry = { speed: 0, rpm: 0, redline: 7800, gear: 1, fps: 0, scale: 1 };

const RIGS = {
  chase: { back: 5.3, up: 1.62, look: 0.9, ahead: 3.2, fov: 58 },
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
  private paint = ''; private resize = true;

  constructor(readonly sim: Simulation, private gl: THREE.WebGLRenderer, private scene: THREE.Scene, private cam: THREE.PerspectiveCamera, quality: QualityName) {
    this.q = QUALITY[quality];
    gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = 1.15;
    gl.shadowMap.enabled = this.q.shadows > 0; gl.shadowMap.type = THREE.PCFShadowMap;
    this.env = buildEnvironment(gl);
    scene.fog = new THREE.FogExp2(FOG, 0.0021);
    this.city = buildCity(sim.city, this.q, this.env.texture);
    this.car = buildCar(this.q, this.env.texture, sim.car.spec);
    const sky = buildSky();
    scene.add(sky, this.city.group, this.car.root, ...(this.car.mirror ? [this.car.mirror] : []), new THREE.HemisphereLight('#6f8cc4', '#6b4c34', 1.9), this.sun, this.sun.target);
    if (this.q.shadows) {
      this.sun.castShadow = true; this.sun.shadow.mapSize.setScalar(this.q.shadows);
      Object.assign(this.sun.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 1, far: 60 });
      this.sun.shadow.bias = -0.0006; this.sun.shadow.normalBias = 0.02; this.sun.shadow.radius = 3;
    }
    for (let i = 0; i < this.q.streetLights; i++) { const p = new THREE.PointLight('#ffae66', 0, 26, 1.6); this.lamps.push(p); scene.add(p); }
    if (this.q.bloom) {
      this.composer = new EffectComposer(gl, new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
      this.composer.addPass(new RenderPass(scene, cam));
      this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(4, 4), 0.38, 0.55, 0.95));
      this.composer.addPass(new OutputPass());
    }
    cam.near = 0.12; cam.far = this.q.far + 600;
    actions.reset = () => { sim.resetCar(); this.snapCamera(); };
    this.snapCamera();
    this.disposeSky = () => { sky.geometry.dispose(); (sky.material as THREE.Material).dispose(); };
  }
  private disposeSky: () => void;

  private snapCamera() { this.camYaw = this.sim.car.yaw; this.camPos.set(Infinity, 0, 0); }

  toStart() { this.sim.place(SPAWN.x, SPAWN.z, SPAWN.yaw); this.snapCamera(); this.menuTime = 0; }

  frame(dt: number) {
    const s = useGame.getState(), { sim } = this;
    this.adapt(dt);
    dt = Math.min(dt, 0.1);
    const input = readInput(); // polled in every phase so a gamepad can un-pause
    const moving = s.phase === 'driving' || s.phase === 'menu';
    const a = moving ? sim.advance(dt, s.phase === 'driving' ? input : NO_INPUT) : 1;

    this.pos.lerpVectors(sim.prev.p, sim.curr.p, a);
    const q0 = sim.prev.q, q1 = sim.curr.q;
    this.quat.set(q0.x, q0.y, q0.z, q0.w).slerp(this.quat1.set(q1.x, q1.y, q1.z, q1.w), a);
    this.car.root.position.copy(this.pos); this.car.root.quaternion.copy(this.quat);
    if (moving) this.car.update(sim.car, dt);
    const look = s.paint + s.livery;
    if (this.paint !== look) { this.paint = look; this.car.setPaint(s.paint, s.livery); }

    const hit = sim.car.takeImpact();
    if (hit > 2) this.shake = Math.min(1, this.shake + hit / 16);
    this.shake *= 1 - damp(5, dt);

    this.updateCamera(dt, s.phase === 'menu', s.camera);
    this.updateLights();

    telemetry.speed = Math.abs(sim.car.speed); telemetry.rpm = sim.car.rpm; telemetry.gear = sim.car.gear;
    telemetry.redline = sim.car.spec.redline;

    if (this.composer) this.composer.render(dt); else this.gl.render(this.scene, this.cam);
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
    const back = rig.back + fast * 0.9, sin = Math.sin(this.camYaw), cos = Math.cos(this.camYaw);
    const goal = new THREE.Vector3(pos.x - sin * back, pos.y + rig.up - 0.46, pos.z - cos * back);
    const eye = new THREE.Vector3(pos.x, pos.y + 1.0, pos.z);
    const dir = goal.clone().sub(eye), dist = dir.length(); dir.divideScalar(dist || 1);
    const clear = sim.probe(eye, dir, dist + 0.4);
    if (clear < dist + 0.4) goal.copy(eye).addScaledVector(dir, Math.max(1.2, clear - 0.4));
    if (fresh) this.camPos.copy(goal);
    else { this.camPos.x = goal.x; this.camPos.z = goal.z; this.camPos.y += (goal.y - this.camPos.y) * damp(12, dt); }
    this.look.set(pos.x + sin * rig.ahead, pos.y + rig.look - 0.3, pos.z + cos * rig.ahead);
    let fov = rig.fov + fast * 17;

    const position = this.camPos.clone(), target = this.look.clone();
    let bank = 0;
    if (mode === 'bonnet') {
      position.set(0, 0.62, 0.55).applyQuaternion(this.quat).add(pos);
      target.set(0, 0.45, 12).applyQuaternion(this.quat).add(pos);
      this.roll += (Math.asin(clamp(new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat).y, -1, 1)) * 0.6 - this.roll) * damp(12, dt);
      bank = this.roll;
    }

    // Menu: slow showroom orbit, easing into the driving camera on start.
    this.blend += ((menu ? 1 : 0) - this.blend) * (fresh && menu ? 1 : damp(menu ? 3 : 2.6, dt));
    if (this.blend > 0.002) {
      this.menuTime += dt;
      const t = 0.62 + Math.sin(this.menuTime * 0.11) * 0.42, r = 5.4;
      const narrow = cam.aspect < 1.2;
      const orbit = new THREE.Vector3(pos.x + Math.sin(t) * r, pos.y + 0.42, pos.z + Math.cos(t) * r);
      // Aim off-centre so the car sits clear of the menu column.
      const side = narrow ? 0 : 1.35;
      const at = new THREE.Vector3(pos.x + Math.cos(t) * -side, pos.y + (narrow ? -0.6 : 0.22), pos.z + Math.sin(t) * side);
      const b = this.blend * this.blend * (3 - 2 * this.blend);
      position.lerp(orbit, b); target.lerp(at, b); fov = lerp(fov, narrow ? 62 : 42, b); bank *= 1 - b;
    }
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

  private updateLights() {
    const { pos } = this;
    this.sun.position.set(pos.x + 11, pos.y + 24, pos.z + 13); this.sun.target.position.copy(pos);
    if (!this.lamps.length) return;
    // Real lights are expensive, so a couple travel to whichever street lamps are closest.
    const near = this.sim.city.lamps.map((l) => ({ l, d: (l.x - pos.x) ** 2 + (l.z - pos.z) ** 2 })).sort((a, b) => a.d - b.d);
    const edge = Math.sqrt(near[this.lamps.length].d);
    this.lamps.forEach((p, i) => {
      const { l, d } = near[i];
      p.position.set(l.x + Math.sin(l.yaw) * 2.3, 7.6, l.z + Math.cos(l.yaw) * 2.3);
      p.intensity = 260 * clamp((edge - Math.sqrt(d)) / 7, 0, 1); // fades to nothing before it jumps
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
    this.city.dispose(); this.car.dispose(); this.env.dispose(); this.composer?.dispose(); this.disposeSky();
    this.sun.dispose(); this.scene.clear();
  }
}
