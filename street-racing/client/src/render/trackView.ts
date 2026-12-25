import * as THREE from 'three';
import type { Track } from '../sim/track';

/** Route guidance in the world: start gantry, glowing turn boards, and speed-coloured arrows on the road. */
export function buildTrack(track: Track) {
  const group = new THREE.Group(), trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };

  // Road arrows along the racing line. Colour compares your speed with what the bend ahead allows.
  const gap = 11, n = Math.floor(track.length / gap), allowed = track.speeds(11.5, 8, 90);
  const chev = new THREE.BufferGeometry();
  chev.setAttribute('position', new THREE.Float32BufferAttribute([-0.62, 0, -0.75, 0, 0, 0.1, 0, 0, 0.75, -0.62, 0, -0.1, 0.62, 0, -0.75, 0.62, 0, -0.1], 3));
  chev.setIndex([0, 2, 1, 0, 3, 2, 4, 1, 2, 4, 2, 5]);
  const geo = keep(new THREE.InstancedBufferGeometry()); geo.index = chev.index; geo.setAttribute('position', chev.attributes.position);
  const at = new Float32Array(n * 4), info = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { const s = i * gap, p = track.at(s, track.lineAt(s)), q = track.at(s + 3, track.lineAt(s + 3)); at.set([p.x, p.z, Math.atan2(q.x - p.x, q.z - p.z), 0], i * 4); info.set([s, allowed[track.index(s)]], i * 2); }
  geo.setAttribute('at', new THREE.InstancedBufferAttribute(at, 4)); geo.setAttribute('info', new THREE.InstancedBufferAttribute(info, 2)); geo.instanceCount = n;
  const mat = keep(new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -7, polygonOffsetUnits: -7,
    uniforms: { me: { value: 0 }, speed: { value: 0 }, len: { value: track.length } },
    vertexShader: `attribute vec4 at; attribute vec2 info; uniform float me, speed, len; varying vec4 c;
      void main(){ float s = sin(at.z), k = cos(at.z); vec3 p = position*vec3(2.3,1.0,3.6);
        vec3 w = vec3(at.x + p.x*k + p.z*s, 0.03, at.y - p.x*s + p.z*k); gl_Position = projectionMatrix*viewMatrix*vec4(w,1.0);
        float d = mod(info.x - me, len), show = smoothstep(4.0,10.0,d)*(1.0-smoothstep(80.0,140.0,d));
        float over = speed*speed - info.y*info.y, need = over > 0.0 ? over/(2.0*max(d,4.0)) : 0.0;     // braking needed to make it
        vec3 go = vec3(0.02,0.75,0.62), ease = vec3(1.0,0.62,0.05), stop = vec3(1.0,0.08,0.05);
        c = vec4(mix(mix(go, ease, smoothstep(1.5,5.0,need)), stop, smoothstep(5.0,9.0,need)), show*0.9); }`,
    fragmentShader: `varying vec4 c; void main(){ if (c.a < 0.01) discard; gl_FragColor = c;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
  }));
  const arrows = new THREE.Mesh(geo, mat); arrows.frustumCulled = false; arrows.renderOrder = 6; group.add(arrows);

  // Turn boards straight ahead of every sharp corner, pointing the way
  const c = document.createElement('canvas'); c.width = 512; c.height = 128; const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(20,4,0,.72)'; g.fillRect(0, 0, 512, 128); g.strokeStyle = '#ff5a24'; g.lineWidth = 5; g.strokeRect(3, 3, 506, 122); g.fillStyle = '#ff6a30';
  for (let i = 0; i < 5; i++) { const x = 30 + i * 96; g.beginPath(); g.moveTo(x, 18); g.lineTo(x + 34, 18); g.lineTo(x + 72, 64); g.lineTo(x + 34, 110); g.lineTo(x, 110); g.lineTo(x + 38, 64); g.fill(); }
  const tex = keep(new THREE.CanvasTexture(c)); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
  const board = keep(new THREE.PlaneGeometry(1, 1)), bm = keep(new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, color: new THREE.Color(1.7, 1.7, 1.7), depthWrite: false }));
  for (const t of track.turns) {
    const p = track.at(t.s), r = (t.end - t.s) / (Math.PI / 2), out = t.tight ? r + 15 : r * 0.46 + 16, w = t.tight ? 15 : 20;
    const m = new THREE.Mesh(board, bm); m.scale.set(w, w / 4, 1);
    m.position.set(p.x + Math.sin(p.yaw) * out, 3.1, p.z + Math.cos(p.yaw) * out); m.rotation.y = p.yaw + Math.PI;  // faces oncoming cars; the art points right
    if (t.dir < 0) m.scale.x *= -1;
    m.renderOrder = 7; group.add(m);
  }

  // Start and finish
  const s0 = track.at(0), W = s0.half * 2 + 2, gate = new THREE.Group(); gate.position.set(s0.x, 0, s0.z); gate.rotation.y = s0.yaw; group.add(gate);
  const f = document.createElement('canvas'); f.width = 1024; f.height = 128; const k = f.getContext('2d')!;
  k.fillStyle = '#0c0f14'; k.fillRect(0, 0, 1024, 128);
  for (let x = 0; x < 64; x++) for (let y = 0; y < 8; y++) if ((x + y) % 2 && (x < 14 || x >= 50)) { k.fillStyle = '#f3efe6'; k.fillRect(x * 16, y * 16, 16, 16); }
  k.fillStyle = '#ff5a24'; k.font = '700 96px "Barlow Condensed", "Arial Narrow", sans-serif'; k.textAlign = 'center'; k.fillText('START  FINISH', 512, 98, 540);
  const ft = keep(new THREE.CanvasTexture(f)); ft.colorSpace = THREE.SRGBColorSpace; ft.anisotropy = 8;
  const banner = new THREE.Mesh(keep(new THREE.PlaneGeometry(W, W / 8)), keep(new THREE.MeshBasicMaterial({ map: ft, color: new THREE.Color(1.3, 1.3, 1.3) }))); banner.rotation.y = Math.PI; banner.position.set(0, 7, -0.16); gate.add(banner);
  const steel = keep(new THREE.MeshStandardMaterial({ color: '#30353b', roughness: 0.5, metalness: 0.6 })), post = keep(new THREE.BoxGeometry(0.5, 8.4, 0.5)), beam = keep(new THREE.BoxGeometry(W, W / 8 + 0.2, 0.28));
  for (const x of [-1, 1]) { const m = new THREE.Mesh(post, steel); m.position.set((x * W) / 2, 4.2, 0); gate.add(m); }
  const b = new THREE.Mesh(beam, steel); b.position.set(0, 7, 0); gate.add(b);
  const lc = document.createElement('canvas'); lc.width = 256; lc.height = 32; const l = lc.getContext('2d')!; for (let x = 0; x < 32; x++) for (let y = 0; y < 4; y++) { l.fillStyle = (x + y) % 2 ? '#e9e6de' : '#101215'; l.fillRect(x * 8, y * 8, 8, 8); }
  const lt = keep(new THREE.CanvasTexture(lc)); lt.magFilter = THREE.NearestFilter; lt.colorSpace = THREE.SRGBColorSpace;
  const line = new THREE.Mesh(keep(new THREE.PlaneGeometry(W - 2, 1.8).rotateX(-Math.PI / 2)), keep(new THREE.MeshLambertMaterial({ map: lt, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }))); line.position.y = 0.02; line.renderOrder = 1; gate.add(line);

  return { group, update(s: number, speed: number) { mat.uniforms.me.value = s; mat.uniforms.speed.value = speed; }, dispose() { chev.dispose(); trash.forEach((t) => t.dispose()); } };
}
export type TrackView = ReturnType<typeof buildTrack>;
