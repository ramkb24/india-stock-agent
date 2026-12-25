import * as THREE from 'three';
import type { Vehicle } from '../sim/vehicle';
import { rotate, v3 } from '../sim/math';

/** Tyre smoke: one draw call of soft billboards, simulated on the CPU in a fixed ring of slots. */
class Smoke {
  readonly points: THREE.Points;
  private n: number; private next = 0; private live = 0;
  private pos: Float32Array; private vel: Float32Array; private look: Float32Array; private life: Float32Array; private span: Float32Array;
  private geo = new THREE.BufferGeometry();
  private mat: THREE.ShaderMaterial;

  constructor(count: number) {
    this.n = count;
    this.pos = new Float32Array(count * 3); this.vel = new Float32Array(count * 3);
    this.look = new Float32Array(count * 3); // size, opacity, seed
    this.life = new Float32Array(count).fill(1); this.span = new Float32Array(count).fill(1);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('look', new THREE.BufferAttribute(this.look, 3).setUsage(THREE.DynamicDrawUsage));
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { scale: { value: 500 }, glow: { value: new THREE.Color() } },
      vertexShader: `attribute vec3 look; uniform float scale; varying vec2 v; varying float d;
        void main(){ vec4 p = modelViewMatrix * vec4(position + vec3(0.0, look.x * 0.4, 0.0), 1.0); v = look.yz; d = -p.z;
          vec4 near = p; near.z += min(look.x * 0.5, d * 0.4); // draw in front of the road it rests on
          gl_Position = projectionMatrix * p; vec4 q = projectionMatrix * near; gl_Position.z = q.z / q.w * gl_Position.w; gl_PointSize = min(look.x * scale / max(d, 0.6), 420.0); }`,
      fragmentShader: `uniform vec3 glow; varying vec2 v; varying float d;
        void main(){ vec2 q = gl_PointCoord - 0.5; float r = length(q) * 2.0;
          float a = atan(q.y, q.x) + v.y * 6.28;
          float edge = 0.78 + 0.13 * sin(a * 3.0 + v.y * 40.0) + 0.09 * sin(a * 5.0 - v.y * 23.0);
          float k = smoothstep(edge, 0.05, r) * v.x * smoothstep(0.4, 2.2, d);
          if (k < 0.004) discard;
          vec3 c = mix(vec3(0.30,0.31,0.35), vec3(0.55,0.50,0.47), gl_PointCoord.y * -1.0 + 1.0) + glow * (1.0 - r * 0.6);
          gl_FragColor = vec4(c, k);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false; this.points.renderOrder = 8;
  }

  emit(x: number, y: number, z: number, vx: number, vz: number, strength: number) {
    const i = this.next; this.next = (i + 1) % this.n;
    const j = i * 3, r = Math.random;
    this.pos[j] = x + (r() - 0.5) * 0.25; this.pos[j + 1] = y + 0.12; this.pos[j + 2] = z + (r() - 0.5) * 0.25;
    this.vel[j] = vx * 0.22 + (r() - 0.5) * 1.3; this.vel[j + 1] = 0.5 + r() * 0.8; this.vel[j + 2] = vz * 0.22 + (r() - 0.5) * 1.3;
    this.life[i] = 0; this.span[i] = 0.7 + r() * 0.9 * (0.5 + strength); this.look[j + 2] = r();
    this.strength[i] = strength;
  }
  private strength = new Float32Array(600);

  update(dt: number, pixels: number, fov: number, brake: number) {
    this.live = 0;
    for (let i = 0; i < this.n; i++) {
      const j = i * 3;
      if (this.life[i] >= 1) { this.look[j + 1] = 0; this.look[j] = 0; continue; }
      const t = (this.life[i] = Math.min(1, this.life[i] + dt / this.span[i])), drag = Math.exp(-1.6 * dt);
      this.live++;
      for (let k = 0; k < 3; k++) this.pos[j + k] += this.vel[j + k] * dt;
      this.vel[j] *= drag; this.vel[j + 2] *= drag;
      this.look[j] = 0.45 + Math.sqrt(t) * (1.5 + this.strength[i] * 1.7);
      this.look[j + 1] = Math.min(1, t * 9) * (1 - t) ** 1.6 * (0.16 + 0.34 * this.strength[i]);
    }
    this.points.visible = this.live > 0;
    if (!this.live) return;
    this.geo.attributes.position.needsUpdate = true; this.geo.attributes.look.needsUpdate = true;
    this.mat.uniforms.scale.value = pixels / (2 * Math.tan((fov * Math.PI) / 360));
    this.mat.uniforms.glow.value.setRGB(0.10 + brake * 0.3, 0.02, 0.015);
  }
  get count() { return this.live; }
  clear() { this.life.fill(1); }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

/** Rubber laid on the road: one mesh, a ring of quads, oldest overwritten first. */
class Skids {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array; private alpha: Float32Array; private next = 0;
  private last: ({ x: number; y: number; z: number; lx: number; lz: number; rx: number; rz: number; a: number } | null)[] = [null, null, null, null];
  private geo = new THREE.BufferGeometry(); private mat: THREE.ShaderMaterial;
  laid = 0;

  constructor(private n: number) {
    this.pos = new Float32Array(n * 12); this.alpha = new Float32Array(n * 4);
    const idx: number[] = [];
    for (let i = 0; i < n; i++) { const o = i * 4; idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3); }
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('a', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
      vertexShader: 'attribute float a; varying float v; void main(){ v = a; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'varying float v; void main(){ gl_FragColor = vec4(0.004,0.004,0.006, v); }',
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat); this.mesh.frustumCulled = false; this.mesh.renderOrder = 2;
  }

  /** Sample one wheel. Marks are cut into short lengths so they curve with the car. */
  track(w: number, x: number, y: number, z: number, half: number, a: number) {
    const L = this.last[w];
    if (a <= 0) { this.last[w] = null; return; }
    if (!L) { this.last[w] = { x, y, z, lx: NaN, lz: 0, rx: 0, rz: 0, a: 0 }; return; }
    const dx = x - L.x, dz = z - L.z, d = Math.hypot(dx, dz);
    if (d < 0.22) return;
    if (d > 4) { this.last[w] = null; return; }
    const nx = (-dz / d) * half, nz = (dx / d) * half;
    if (Number.isNaN(L.lx)) { L.lx = L.x + nx; L.lz = L.z + nz; L.rx = L.x - nx; L.rz = L.z - nz; }
    const now = { x, y, z, lx: x + nx, lz: z + nz, rx: x - nx, rz: z - nz, a };
    const i = this.next; this.next = (i + 1) % this.n; this.laid++;
    this.pos.set([L.lx, L.y + 0.016, L.lz, L.rx, L.y + 0.016, L.rz, now.lx, y + 0.016, now.lz, now.rx, y + 0.016, now.rz], i * 12);
    this.alpha.set([L.a, L.a, a, a], i * 4);
    this.last[w] = now;
    const P = this.geo.attributes.position as THREE.BufferAttribute, A = this.geo.attributes.a as THREE.BufferAttribute;
    P.addUpdateRange(i * 12, 12); A.addUpdateRange(i * 4, 4); P.needsUpdate = A.needsUpdate = true;
  }
  flushed() { (this.geo.attributes.position as THREE.BufferAttribute).clearUpdateRanges(); (this.geo.attributes.a as THREE.BufferAttribute).clearUpdateRanges(); }
  lift() { this.last.fill(null); }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

/** Exhaust flames: long blue-white for nitro, a short orange pop on hard upshifts. */
class Flames {
  readonly group = new THREE.Group();
  private geo = new THREE.ConeGeometry(0.055, 1, 12, 6, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5);
  private mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    uniforms: { t: { value: 0 }, power: { value: 0 }, nitro: { value: 0 } },
    vertexShader: `varying float k; uniform float t; void main(){ k = -position.z; vec3 p = position;
      p.xy *= 1.0 + 0.35 * sin(k * 14.0 - t * 60.0) * k; gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0); }`,
    fragmentShader: `varying float k; uniform float power, nitro, t; void main(){
      vec3 hot = mix(vec3(3.0,1.5,0.5), vec3(1.6,2.2,3.4), nitro), cool = mix(vec3(1.6,0.25,0.03), vec3(0.12,0.35,2.6), nitro);
      float a = pow(1.0 - k, 1.4) * power * (0.8 + 0.2 * sin(t * 90.0 + k * 20.0));
      gl_FragColor = vec4(mix(hot, cool, smoothstep(0.05, 0.6, k)) * a, a);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  });
  private cones: THREE.Mesh[] = [];
  private pop = 0; private shifts = 0; private level = 0;
  constructor(comHeight: number) {
    for (const x of [-0.5, -0.36, 0.36, 0.5]) { const c = new THREE.Mesh(this.geo, this.mat); c.position.set(x, 0.49 - comHeight, -2.27); this.cones.push(c); this.group.add(c); }
  }
  update(car: Vehicle, dt: number) {
    if (car.shifts !== this.shifts) { if (car.throttle > 0.7 && car.rpm > 5000) this.pop = 1; this.shifts = car.shifts; }
    this.pop = Math.max(0, this.pop - dt * 7);
    this.level += ((car.boosting ? 1 : 0) - this.level) * Math.min(1, dt * 16);
    const p = Math.max(this.level, this.pop * 0.8), u = this.mat.uniforms;
    this.group.visible = p > 0.02;
    u.t.value += dt; u.power.value = p; u.nitro.value = this.level > this.pop * 0.5 ? 1 : 0;
    for (const c of this.cones) c.scale.set(1.2 + this.level * 0.5, 1.2 + this.level * 0.5, (0.35 + this.level * 1.5) * (0.82 + Math.random() * 0.36));
    return this.level;
  }
  dispose() { this.geo.dispose(); this.mat.dispose(); }
}

export class Effects {
  readonly world = new THREE.Group();
  readonly flames: Flames;
  private smoke: Smoke; private skids: Skids; private debt = [0, 0, 0, 0];

  constructor(particles: number, marks: number, comHeight: number) {
    this.smoke = new Smoke(particles); this.skids = new Skids(marks); this.flames = new Flames(comHeight);
    this.world.add(this.smoke.points, this.skids.mesh);
  }

  /** Runs after every physics step, so marks and smoke follow the true path of each tyre. */
  sample(car: Vehicle, dt: number) {
    const v = car.body.linvel(), back = rotate(car.body.rotation(), v3(0, 0, -1));
    car.wheels.forEach((w, i) => {
      const s = w.grounded ? w.slide : 0, on = s > 1.6;
      this.skids.track(i, w.contact.x, w.contact.y, w.contact.z, w.front ? 0.1 : 0.13, on ? Math.min(0.72, 0.14 + s * 0.05) * Math.min(1, w.load / 2500) : 0);
      if (!on || (w.front && s < 4)) { this.debt[i] = 0; return; }
      const k = Math.min(1, s / 11);
      this.debt[i] += dt * (14 + 46 * k) * (w.front ? 0.4 : 1);
      while (this.debt[i] >= 1) { this.debt[i]--; this.smoke.emit(w.contact.x, w.contact.y, w.contact.z, v.x + back.x * 3, v.z + back.z * 3, k); }
    });
  }
  update(car: Vehicle, dt: number, pixels: number, fov: number) { this.smoke.update(dt, pixels, fov, car.braking ? 1 : 0); return this.flames.update(car, dt); }
  after() { this.skids.flushed(); }
  clear() { this.skids.lift(); this.smoke.clear(); }
  get stats() { return { smoke: this.smoke.count, marks: this.skids.laid }; }
  dispose() { this.smoke.dispose(); this.skids.dispose(); this.flames.dispose(); }
}
