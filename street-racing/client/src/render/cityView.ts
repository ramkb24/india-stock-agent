import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CURB, ringPath, type City } from '../sim/city';
import { blockOutline } from '../sim/simulation';
import type { Scenery } from './environment';
import { BAYS, FACADES, facadeMaterial } from './facade';
import { asphaltTextures, glowTexture, shopTextures, signTexture } from './textures';
import type { Quality } from './quality';

/** Accumulates quads into one BufferGeometry. */
class Quads {
  p: number[] = []; n: number[] = []; u: number[] = []; c: number[] = []; i: number[] = [];
  quad(v: number[][], normal: number[], uv: number[][], color: THREE.Color) {
    const o = this.p.length / 3;
    v.forEach((a, k) => { this.p.push(...a); this.n.push(...normal); this.u.push(...uv[k]); this.c.push(color.r, color.g, color.b); });
    this.i.push(o, o + 1, o + 2, o, o + 2, o + 3);
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.u, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    return g;
  }
}
const SIDES = [[0, 1], [1, 0], [0, -1], [-1, 0]] as const;

/** One wall of a box, wound to face outward. Corners run bottom-left, bottom-right, top-right, top-left. */
function wall(x: number, z: number, w: number, d: number, y0: number, y1: number, side: number, out = 0) {
  const [nx, nz] = SIDES[side];
  const half = nx ? w / 2 + out : d / 2 + out, run = nx ? d : w;
  const px = x + nx * half, pz = z + nz * half, tx = nz, tz = -nx;
  const at = (s: number, y: number) => [px + (tx * s * run) / 2, y, pz + (tz * s * run) / 2];
  return { v: [at(-1, y0), at(1, y0), at(1, y1), at(-1, y1)], n: [nx, 0, nz], run };
}

export interface CityView { group: THREE.Group; dispose(): void }

export function buildCity(city: City, q: Quality, env: THREE.Texture, e: Scenery): CityView {
  const RING = city.ring, spec = city.spec, wetLook = q.reflections && e.wet > 0.05, night = e.lamps;
  const group = new THREE.Group();
  const trash: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(x: T) => { trash.push(x); return x; };
  const add = (g: THREE.BufferGeometry, m: THREE.Material, order = 0) => {
    const mesh = new THREE.Mesh(keep(g), m);
    mesh.matrixAutoUpdate = false; mesh.renderOrder = order;
    group.add(mesh); return mesh;
  };
  const mirrored: THREE.Object3D[] = [];

  // Materials
  const facades = FACADES.map((_, i) => keep(facadeMaterial(i, e, env, q.rooms)));
  const shopT = shopTextures(); keep(shopT.map); keep(shopT.emissiveMap);
  const shop = keep(new THREE.MeshLambertMaterial({ map: shopT.map, emissiveMap: shopT.emissiveMap, emissive: 0xffffff, emissiveIntensity: 0.25 + 1.25 * night }));
  const sign = keep(new THREE.MeshBasicMaterial({ map: keep(signTexture()), color: new THREE.Color().setScalar(e.day ? 0.85 : 1.25) }));
  const plain = keep(streetLit(new THREE.MeshLambertMaterial({ vertexColors: true }), 0.6 * night));

  // Buildings, merged per material and chunk so distant quarters are frustum culled
  const chunks = new Map<string, { q: Quads; m: THREE.Material; mirror: boolean }>();
  const bucket = (x: number, z: number, key: string, m: THREE.Material, mirror: boolean) => {
    const k = `${key}:${Math.floor((x + 600) / 300)}:${Math.floor((z + 600) / 300)}`;
    let b = chunks.get(k);
    if (!b) chunks.set(k, (b = { q: new Quads(), m, mirror }));
    return b.q;
  };
  const tints = spec.tints.map((c) => new THREE.Color(c));
  const beacons: THREE.Vector3[] = [];
  const roofC = new THREE.Color(e.snow ? '#dfe6ee' : e.day ? '#6f7072' : '#2a2e33'), kit = new THREE.Color('#7c8286'), dark = new THREE.Color('#24282c'), snowC = new THREE.Color('#e8eef5'), frameC = new THREE.Color('#0d0f12'), white = new THREE.Color('#fff');

  city.buildings.forEach((b, id) => {
    const f = FACADES[b.style], tint = b.style === 0 ? tints[Math.floor(b.tint * tints.length)].clone().lerp(new THREE.Color('#b8c4cc'), 0.75) : tints[Math.floor(b.tint * tints.length)];
    const base = b.shop ? 5 : 0;
    let y = 0, w = b.w, d = b.d;
    for (let t = 0; t < b.tiers; t++) {
      const top = t === 0 ? b.h : y + b.h * 0.28;
      for (let s = 0; s < 4; s++) {
        const face = wall(b.x, b.z, w, d, t === 0 ? base : y, top, s);
        const cols = Math.max(1, Math.round(face.run / f.bay)), rows = Math.max(1, Math.round((top - (t === 0 ? base : y)) / f.floor));
        const ou = (id * 7 + s * 5) % BAYS, ov = (id * 3 + t * 5) % BAYS;
        const uv = [[ou, ov], [ou + cols, ov], [ou + cols, ov + rows], [ou, ov + rows]].map(([a, c]) => [a / BAYS, c / BAYS]);
        bucket(b.x, b.z, 'f' + b.style, facades[b.style], true).quad(face.v, face.n, uv, tint);
      }
      const roof = bucket(b.x, b.z, 'plain', plain, false);
      const rect = (rw: number, rd: number, ry: number, c: THREE.Color) => roof.quad(
        [[b.x - rw / 2, ry, b.z + rd / 2], [b.x + rw / 2, ry, b.z + rd / 2], [b.x + rw / 2, ry, b.z - rd / 2], [b.x - rw / 2, ry, b.z - rd / 2]],
        [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], c);
      rect(w, d, top, roofC);
      if (t === b.tiers - 1) { // plant room
        const pw = w * 0.4, pd = d * 0.4;
        for (let s = 0; s < 4; s++) { const pf = wall(b.x, b.z, pw, pd, top, top + 3, s); roof.quad(pf.v, pf.n, [[0, 0], [1, 0], [1, 1], [0, 1]], roofC); }
        rect(pw, pd, top + 3, roofC);
      }
      y = top; w *= 0.74; d *= 0.74;
    }
    // Relief: what makes a box read as a building
    const box = (cx: number, cz: number, bw: number, bd: number, y0: number, y1: number, c: THREE.Color, under = false) => {
      const g = bucket(b.x, b.z, 'plain', plain, false), uv = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let s = 0; s < 4; s++) { const f = wall(cx, cz, bw, bd, y0, y1, s); g.quad(f.v, f.n, uv, c); }
      const flat = (y: number, up: boolean) => { const x0 = cx - bw / 2, x1 = cx + bw / 2, z0 = cz - bd / 2, z1 = cz + bd / 2;
        g.quad(up ? [[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]] : [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], [0, up ? 1 : -1, 0], uv, up && e.snow ? snowC : c); };
      flat(y1, true); if (under) flat(y0, false);
    };
    const pick = (n: number) => { const v = Math.sin(id * 91.7 + n * 47.3) * 43758.5; return v - Math.floor(v); };
    const trim = tint.clone().multiplyScalar(b.style === 0 ? 0.42 : 0.72), body = tint.clone().multiplyScalar(0.62);
    // parapet and cornice
    for (const [dx, dz, pw, pd] of [[0, b.d / 2, b.w + 0.5, 0.35], [0, -b.d / 2, b.w + 0.5, 0.35], [b.w / 2, 0, 0.35, b.d + 0.5], [-b.w / 2, 0, 0.35, b.d + 0.5]])
      box(b.x + dx, b.z + dz, pw, pd, b.h - 0.35, b.h + 0.85, trim, true);
    if (b.style === 1 || b.style === 2) {
      box(b.x, b.z, b.w + 1.1, b.d + 1.1, b.h - 0.75, b.h - 0.35, trim, true);
      if (b.shop) box(b.x, b.z, b.w + 0.6, b.d + 0.6, 5, 5.45, trim, true);
      if (b.h > 26) box(b.x, b.z, b.w + 0.4, b.d + 0.4, 5 + FACADES[b.style].floor * 3, 5.3 + FACADES[b.style].floor * 3, trim, true);
    }
    for (let s = 0; s < 4; s++) {
      const [nx, nz] = SIDES[s], run = nx ? b.d : b.w, reach = (nx ? b.w : b.d) / 2, tx = nz, tz = -nx, cols = Math.max(1, Math.round(run / FACADES[b.style].bay)), bay = run / cols;
      const put = (along: number, out: number, wide: number, deep: number, y0: number, y1: number, c: THREE.Color, under = false) =>
        box(b.x + nx * (reach + out) + tx * along, b.z + nz * (reach + out) + tz * along, nx ? deep : wide, nx ? wide : deep, y0, y1, c, under);
      const from = b.shop ? 5 : 0;
      if (b.style === 1) for (let i = 0; i <= cols; i += 2) put(-run / 2 + i * bay, 0.12, 0.55, 0.34, from, b.h - 0.75, body);                       // piers
      if (b.style === 0 && pick(9) > 0.45) for (let i = 0; i <= cols; i += 3) put(-run / 2 + i * bay, 0.1, 0.16, 0.36, from, b.h, trim);                // fins
      if (b.style === 2 && q.rooms) {                                                                                                                   // balconies
        const rows = Math.max(1, Math.round((b.h - from) / FACADES[2].floor)), fh = (b.h - from) / rows, first = Math.floor(pick(s) * 3) + 1;
        for (let i = first; i < cols - 1; i += 4) for (let r = 1; r < rows; r++) {
          const y = from + r * fh + 0.1, a = -run / 2 + (i + 0.5) * bay;
          put(a, 0.55, bay * 0.94, 1.1, y - 0.14, y, trim, true); put(a, 1.06, bay * 0.94, 0.05, y, y + 0.95, dark);
          for (const k of [-1, 1]) put(a + k * bay * 0.45, 0.55, 0.05, 1.05, y, y + 0.95, dark);
        }
      }
      if (b.shop && (nx ? Math.abs(b.x + nx * reach) : 1)) {                                                                                             // awnings
        const n = Math.max(1, Math.round(run / 7)), w7 = run / n;
        for (let i = 0; i < n; i++) if (pick(s * 9 + i) > 0.55) {
          const c = new THREE.Color(['#8e2f22', '#1f5a57', '#c79a3b', '#2f3d59', '#5b3a55'][Math.floor(pick(i + s) * 5)]), a = -run / 2 + (i + 0.5) * w7, g = bucket(b.x, b.z, 'plain', plain, false);
          const at = (al: number, out: number, y: number) => [b.x + nx * (reach + out) + tx * al, y, b.z + nz * (reach + out) + tz * al], h = w7 * 0.42;
          g.quad([at(a - h, 1.5, 2.75), at(a + h, 1.5, 2.75), at(a + h, 0.05, 3.5), at(a - h, 0.05, 3.5)], [nx * 0.5, 0.86, nz * 0.5], [[0, 0], [1, 0], [1, 1], [0, 1]], c);
          put(a, 1.5, h * 2, 0.03, 2.5, 2.76, c);
        }
      }
    }
    // rooftop plant
    const topY = y, plant = 2 + Math.floor(pick(3) * 4), tw = w / 0.74, td = d / 0.74;
    for (let i = 0; i < plant; i++) { const px = b.x + (pick(20 + i) - 0.5) * tw * 0.7, pz = b.z + (pick(30 + i) - 0.5) * td * 0.7; box(px, pz, 1.4 + pick(i) * 2, 1.2 + pick(i + 5) * 1.6, topY, topY + 1 + pick(i + 8) * 0.9, kit); }
    if (b.style === 2 && b.h > 14 && pick(12) > 0.5) { const px = b.x + tw * 0.22, pz = b.z - td * 0.2; for (const [i, j] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) box(px + i, pz + j, 0.16, 0.16, topY, topY + 2.4, dark); box(px, pz, 2.7, 2.7, topY + 2.4, topY + 5, new THREE.Color('#6a4a34'), true); }
    if (b.h > 60) { box(b.x, b.z, 0.35, 0.35, topY + 3, topY + 17, dark); beacons.push(new THREE.Vector3(b.x, topY + 17.3, b.z)); }

    if (b.shop) for (let s = 0; s < 4; s++) {
      const face = wall(b.x, b.z, b.w, b.d, 0, 5, s, 0.02);
      const n = Math.max(1, Math.round(face.run / 7)), o = (id * 5 + s * 3) % 8;
      bucket(b.x, b.z, 'shop', shop, true).quad(face.v, face.n, [[o / 8, 0], [(o + n) / 8, 0], [(o + n) / 8, 1], [o / 8, 1]], white);
    }
    if (b.sign) {
      const k = b.sign - 1, side = id % 4, wide = side % 2 ? b.d : b.w;
      const size = Math.min(wide * 0.6, 16), roofSign = b.h < 45;
      const y0 = roofSign ? b.h + 1.5 : 12 + (id % 3) * 6;
      const u0 = (k % 4) / 4, v0 = 1 - (Math.floor(k / 4) + 1) / 2;
      const [sx, sz] = SIDES[side];
      const bx = b.x + sx * (b.w / 2) , bz = b.z + sz * (b.d / 2);
      const face = wall(bx, bz, sx ? 0.6 : size, sx ? size : 0.6, y0, y0 + size * 0.8, side, 0.02);
      const v1 = v0 + 0.5, crop = 0.05;
      bucket(b.x, b.z, 'sign', sign, true).quad(face.v, face.n, [[u0, v0 + crop], [u0 + 0.25, v0 + crop], [u0 + 0.25, v1 - crop], [u0, v1 - crop]], white);
      const fr = bucket(b.x, b.z, 'plain', plain, false);
      for (let s = 0; s < 4; s++) {
        const e = wall(bx, bz, sx ? 0.5 : size + 0.3, sx ? size + 0.3 : 0.5, roofSign ? b.h : y0 - 0.15, y0 + size * 0.8 + 0.15, s);
        fr.quad(e.v, e.n, [[0, 0], [1, 0], [1, 1], [0, 1]], frameC);
      }
    }
  });
  for (const { q: quads, m, mirror } of chunks.values()) {
    const mesh = add(quads.build(), m, -1);
    mesh.castShadow = e.wideShadow && m !== sign; mesh.receiveShadow = e.wideShadow;
    if (mirror) mirrored.push(mesh);
  }

  // Block slabs
  const slabGeo = { pave: [] as THREE.BufferGeometry[], grass: [] as THREE.BufferGeometry[] };
  for (const b of city.blocks) {
    if (b.kind === 'lot') continue;
    const shape = new THREE.Shape(blockOutline(city, b).map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: CURB, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    (b.kind === 'park' ? slabGeo.grass : slabGeo.pave).push(g);
  }
  add(mergeGeometries(slabGeo.pave)!, keep(streetLit(new THREE.MeshLambertMaterial({ color: e.snow ? '#e3e9f0' : spec.pave }), 0.22 * night)), -1).receiveShadow = true;
  add(mergeGeometries(slabGeo.grass)!, keep(new THREE.MeshLambertMaterial({ color: e.snow ? '#e8eef5' : e.day ? '#5d7f42' : '#33492f' })), -1).receiveShadow = true;

  // Road surface. Partly transparent where wet: the mirrored city underneath shows
  // through as a reflection, which costs no extra render pass.
  const asphalt = asphaltTextures(); keep(asphalt.map); keep(asphalt.wet);
  const roadMat = keep(new THREE.MeshStandardMaterial({ map: asphalt.map, roughness: 0.55, metalness: 0, envMap: env, envMapIntensity: e.day ? 0.5 : 0.38, transparent: wetLook }));
  roadMat.onBeforeCompile = (s) => {
    s.uniforms.wetness = { value: e.wet }; s.uniforms.snowy = { value: e.snow }; s.uniforms.bright = { value: e.day ? 1.5 : 0.72 };
    s.uniforms.wetMap = { value: asphalt.wet };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvW = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW; uniform sampler2D wetMap; uniform float wetness, snowy, bright; float slush = 0.0;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float wet = clamp(texture2D(wetMap, vW.xz / 41.0).r * 0.75 + texture2D(wetMap, vW.zx / 13.0).r * 0.45, 0.0, 1.0);
        slush = snowy * smoothstep(0.20, 0.52, wet * 0.9 + diffuseColor.g * 0.8);
        wet = smoothstep(0.62 - 0.64 * wetness, 1.17 - 0.75 * wetness, wet) * smoothstep(0.0, 0.1, wetness);
        diffuseColor.rgb *= mix(bright, bright * 0.47, wet);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.79, 0.86), slush * 0.72);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.78, 0.13, wet) + slush * 0.2;')
      .replace('#include <opaque_fragment>', wetLook ? `
        float facing = clamp(normalize(cameraPosition - vW).y, 0.0, 1.0);
        float fres = pow(1.0 - facing, 3.0);
        diffuseColor.a = 1.0 - clamp((0.03 + fres * (0.07 + 0.6 * wet)) * (1.0 - slush * 0.85), 0.0, 0.7);
        #include <opaque_fragment>` : '#include <opaque_fragment>');
  };
  const outline = roundedOutline(RING.half + RING.width / 2 + 0.9, RING.radius + RING.width / 2 + 0.9, 28);
  const roadGeo = new THREE.ShapeGeometry(new THREE.Shape(outline));
  roadGeo.rotateX(-Math.PI / 2);
  { const uv = roadGeo.attributes.uv, p = roadGeo.attributes.position; for (let i = 0; i < uv.count; i++) uv.setXY(i, p.getX(i) / 9, p.getZ(i) / 9); }
  add(roadGeo, roadMat).receiveShadow = true;

  // Markings
  const marks = new Quads();
  const paint = new THREE.Color('#c9c9c2'), yellow = new THREE.Color('#d9a01e');
  const strip = (x: number, z: number, yaw: number, w: number, l: number, c = paint) => {
    const sx = Math.cos(yaw) * w / 2, sz = -Math.sin(yaw) * w / 2, tx = Math.sin(yaw) * l / 2, tz = Math.cos(yaw) * l / 2, y = 0.012;
    marks.quad([[x - sx + tx, y, z - sz + tz], [x + sx + tx, y, z + sz + tz], [x + sx - tx, y, z + sz - tz], [x - sx - tx, y, z - sz - tz]],
      [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], c);
  };
  for (const r of city.roads) {
    const cross = r.axis === 'z' ? city.linesZ : city.linesX;
    const yaw = r.axis === 'z' ? 0 : Math.PI / 2;
    const put = (lat: number, t: number, w: number, l: number, c?: THREE.Color) =>
      r.axis === 'z' ? strip(r.at + lat, t, yaw, w, l, c) : strip(t, r.at + lat, yaw, w, l, c);
    for (let k = 0; k < cross.length - 1; k++) {
      const a = cross[k] + city.widths[k] / 2 + 1, b = cross[k + 1] - city.widths[k + 1] / 2 - 1;
      const s0 = a + 5.5, s1 = b - 5.5, L = s1 - s0, mid = (s0 + s1) / 2, lane = (r.width - 1.6) / r.lanes;
      put(-0.16, mid, 0.13, L, yellow); put(0.16, mid, 0.13, L, yellow);
      for (let i = 1; i < r.lanes / 2; i++) for (const side of [-1, 1])
        for (let t = s0 + 3; t < s1 - 2; t += 9) put(side * i * lane, t, 0.13, 3);
      for (const side of [-1, 1]) put(side * (r.width / 2 - 0.45), mid, 0.12, L);
      for (const [end, dir] of [[a, 1], [b, -1]]) {
        for (let x = -r.width / 2 + 1; x < r.width / 2 - 0.5; x += 1.15) put(x, end + dir * 1.9, 0.55, 3); // crossing
        // Drive on the right: the stop line covers the lanes arriving at this end.
        const right = r.axis === 'z' ? dir : -dir;
        put((right * r.width) / 4, end + dir * 4.6, r.width / 2 - 0.9, 0.4);
      }
    }
  }
  const lane = (RING.width - 1.6) / 6;
  for (const o of [-0.16, 0.16]) ringPath(RING, o, 5, (x, z, y, s) => strip(x, z, y, 0.13, s * 1.01, yellow));
  for (const o of [-lane * 2, -lane, lane, lane * 2]) ringPath(RING, o, 9, (x, z, y) => strip(x, z, y, 0.13, 3));
  ringPath(RING, RING.width / 2 - 0.5, 5, (x, z, y, s) => strip(x, z, y, 0.13, s * 1.01));
  for (const b of city.blocks) if (b.kind === 'lot')
    for (let x = b.x0 + 8; x < b.x1 - 6; x += 3.2) for (const z of [b.z0 + 5, b.z1 - 5]) strip(x, z, 0, 0.12, 5.4);
  add(marks.build(), keep(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, transparent: true, opacity: e.snow ? 0.4 : 0.85 })), 1).receiveShadow = true;

  // Street furniture (instanced)
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), UP = new THREE.Vector3(0, 1, 0), P = new THREE.Vector3(), S1 = new THREE.Vector3(1, 1, 1);
  const instanced = (g: THREE.BufferGeometry, m: THREE.Material, n: number, set: (i: number) => void, order = 0) => {
    const im = new THREE.InstancedMesh(keep(g), m, n);
    for (let i = 0; i < n; i++) { set(i); im.setMatrixAt(i, M); }
    im.renderOrder = order; im.frustumCulled = false;
    keep(im); group.add(im); return im;
  };
  const pole = mergeGeometries([
    new THREE.CylinderGeometry(0.07, 0.12, 8, 6).translate(0, 4, 0),
    new THREE.BoxGeometry(0.08, 0.08, 2.6).translate(0, 8, 1.2),
  ])!;
  const head = new THREE.BoxGeometry(0.26, 0.08, 0.8).translate(0, 7.94, 2.3);
  const setLamp = (i: number) => { const l = city.lamps[i]; Q.setFromAxisAngle(UP, l.yaw); M.compose(P.set(l.x, 0, l.z), Q, S1); };
  const L = city.lamps.length;
  instanced(pole, keep(new THREE.MeshLambertMaterial({ color: '#2a2e33' })), L, setLamp, -1);
  const headM = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.75, 1.05).multiplyScalar(Math.max(0.16, night)) }));
  mirrored.push(instanced(head, headM, L, setLamp, -1));
  const glow = keep(glowTexture());
  const pool = new THREE.PlaneGeometry(19, 19).rotateX(-Math.PI / 2).translate(0, 0.02, 3.4);
  if (night) instanced(pool, keep(new THREE.MeshBasicMaterial({ map: glow, color: '#ff9b45', opacity: 0.62 * night, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })), L, setLamp, 2);
  const halo = new THREE.BufferGeometry().setFromPoints(city.lamps.map((l) => new THREE.Vector3(l.x + Math.sin(l.yaw) * 2.3, 7.85, l.z + Math.cos(l.yaw) * 2.3)));
  const halos = new THREE.Points(keep(halo), keep(new THREE.PointsMaterial({ map: glow, color: '#ffb066', size: 3.4, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending })));
  halos.renderOrder = 4; if (night) group.add(halos);

  if (beacons.length && night) {
    const g = keep(new THREE.BufferGeometry().setFromPoints(beacons));
    group.add(new THREE.Points(g, keep(new THREE.PointsMaterial({ map: glow, color: '#ff2a1c', size: 7, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }))));
  }

  const T = city.trees.length;
  const setTree = (i: number) => { const t = city.trees[i]; Q.setFromAxisAngle(UP, i * 2.4); M.compose(P.set(t.x, CURB, t.z), Q, new THREE.Vector3(t.s, t.s, t.s)); };
  const kind = treeParts(spec.tree), leaf = e.snow ? { broad: '#c9d3da', palm: '#9fb3a0', pine: '#a9bbb8' }[spec.tree] : { broad: '#46713a', palm: '#4c7f43', pine: '#23452f' }[spec.tree];
  instanced(kind.trunk, keep(new THREE.MeshLambertMaterial({ color: spec.tree === 'palm' ? '#6b5642' : '#3a2e25' })), T, setTree, -1).castShadow = e.wideShadow;
  instanced(kind.leaves, keep(new THREE.MeshLambertMaterial({ color: leaf, flatShading: true, side: spec.tree === 'palm' ? THREE.DoubleSide : THREE.FrontSide })), T, setTree, -1).castShadow = e.wideShadow;

  // Outer barrier with reflectors
  const rail = mergeGeometries([new THREE.BoxGeometry(0.35, 0.5, 1).translate(0, 0.25, 0), new THREE.BoxGeometry(0.12, 0.3, 1).translate(0, 0.85, 0)])!;
  const setWall = (y: number, w: number, h: number, full: boolean) => (i: number) => {
    const b = city.walls[i]; Q.setFromAxisAngle(UP, b.yaw); M.compose(P.set(b.x, y, b.z), Q, new THREE.Vector3(w, h, full ? b.length : 0.12));
  };
  instanced(rail, keep(new THREE.MeshLambertMaterial({ color: '#8a8d8f' })), city.walls.length, setWall(0, 1, 1, true), -1);
  instanced(new THREE.BoxGeometry(1, 1, 1), keep(new THREE.MeshBasicMaterial({ color: '#ff7a2e' })), city.walls.length, setWall(0.85, 0.2, 0.14, false), -1);

  // Harbour and the far shore
  const seaShape = new THREE.Shape([[-3000, -3000], [3000, -3000], [3000, 3000], [-3000, 3000]].map(([x, y]) => new THREE.Vector2(x, y)));
  seaShape.holes.push(new THREE.Path(roundedOutline(RING.half + 24, RING.radius + 24, 20)));
  add(new THREE.ShapeGeometry(seaShape).rotateX(-Math.PI / 2).translate(0, -1.5, 0),
    keep(new THREE.MeshStandardMaterial({ color: e.day ? '#123d52' : '#0a1a24', roughness: 0.2, envMap: env, envMapIntensity: 0.9 })), -1);
  const shore = new Quads(), lights: number[] = [], shoreC = new THREE.Color(e.day ? '#8fa8bd' : '#141d2b');
  for (let i = 0; i < 150; i++) {
    const a = (i / 150) * Math.PI * 2, R = 1180 + ((i * 61) % 97) * 2, h = 18 + ((i * 37) % 53) * (i % 5 ? 1 : 2.4), w = 34 + (i % 7) * 7;
    const x = Math.cos(a) * R, z = Math.sin(a) * R;
    for (let s = 0; s < 4; s++) { const f = wall(x, z, w, w, -2, h, s); shore.quad(f.v, f.n, [[0, 0], [1, 0], [1, 1], [0, 1]], shoreC); }
    for (let k = 0; k < 10; k++) lights.push(Math.cos(a + (k - 5) * 0.004) * (R - 45), 3 + ((k * 29 + i * 13) % 97) / 97 * (h - 6), Math.sin(a + (k - 5) * 0.004) * (R - 45));
  }
  const far = keep(new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
  add(shore.build(), far, -1);
  const farLights = new THREE.Points(keep(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lights, 3))),
    keep(new THREE.PointsMaterial({ color: '#ffc58a', size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.7 })));
  if (night) group.add(farLights);
  const verge = new THREE.Shape(roundedOutline(RING.half + 24, RING.radius + 24, 20));
  verge.holes.push(new THREE.Path(roundedOutline(RING.half + 13.8, RING.radius + 13.8, 28)));
  const vg = new THREE.ShapeGeometry(verge); vg.rotateX(-Math.PI / 2);
  add(vg, keep(new THREE.MeshLambertMaterial({ color: e.snow ? '#dfe6ee' : e.day ? '#5a7440' : '#26331f' })), -1);

  if (wetLook) {
    // Mirror image, clipped to below the road by being drawn at y < 0.
    const m = new THREE.Group(); m.scale.y = -1;
    for (const o of mirrored) {
      const c = o instanceof THREE.InstancedMesh ? new THREE.InstancedMesh(o.geometry, o.material, o.count) : new THREE.Mesh((o as THREE.Mesh).geometry, (o as THREE.Mesh).material);
      if (c instanceof THREE.InstancedMesh) { c.instanceMatrix = (o as THREE.InstancedMesh).instanceMatrix; c.frustumCulled = false; }
      c.renderOrder = -2; m.add(c);
    }
    group.add(m);
  }
  return { group, dispose: () => trash.forEach((t) => t.dispose()) };
}

function treeParts(kind: 'broad' | 'palm' | 'pine') {
  if (kind === 'pine') return {
    trunk: new THREE.CylinderGeometry(0.1, 0.16, 1.6, 5).translate(0, 0.8, 0) as THREE.BufferGeometry,
    leaves: mergeGeometries([[1.9, 2.6, 2.1], [1.55, 2.4, 3.5], [1.15, 2.1, 4.8], [0.7, 1.8, 6]].map(([r, h, y]) => new THREE.ConeGeometry(r, h, 8).toNonIndexed().translate(0, y, 0)))!,
  };
  if (kind === 'palm') {
    const fronds: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const f = new THREE.PlaneGeometry(0.75, 3.2, 2, 5).rotateX(-Math.PI / 2).translate(0, 0, 1.6), p = f.attributes.position;
      for (let k = 0; k < p.count; k++) { const z = p.getZ(k), t = z / 3.2; p.setY(k, 0.75 * t - 1.9 * t * t - Math.abs(p.getX(k)) * 0.5); p.setX(k, p.getX(k) * Math.sin(Math.min(1, t * 1.3 + 0.12) * Math.PI) * 1.2); }
      fronds.push(f.rotateY((i / 9) * Math.PI * 2 + (i % 2) * 0.2).translate(0, 7.1 - (i % 2) * 0.12, 0).toNonIndexed());
    }
    return { trunk: new THREE.CylinderGeometry(0.11, 0.2, 7.1, 7).translate(0, 3.55, 0) as THREE.BufferGeometry, leaves: mergeGeometries(fronds)! };
  }
  return {
    trunk: new THREE.CylinderGeometry(0.1, 0.18, 3.2, 6).translate(0, 1.6, 0) as THREE.BufferGeometry,
    leaves: mergeGeometries([[0, 4.3, 0, 1.7], [0.95, 3.7, 0.5, 1.15], [-0.85, 3.9, -0.6, 1.2], [0.1, 5.4, -0.3, 1.1], [-0.5, 4.6, 0.9, 1.0], [0.7, 4.9, -0.8, 0.95]].map(([x, y, z, r]) => {
      const g = new THREE.IcosahedronGeometry(r, 2), p = g.attributes.position;
      for (let k = 0; k < p.count; k++) { const j = 1 + 0.16 * Math.sin(p.getX(k) * 9 + p.getY(k) * 7) * Math.cos(p.getZ(k) * 8); p.setXYZ(k, p.getX(k) * j, p.getY(k) * j * 0.85, p.getZ(k) * j); }
      return g.translate(x, y, z);
    }))!,
  };
}

/** Sodium light washing up from street level, without paying for real lamps. */
function streetLit<T extends THREE.Material>(m: T, k: number) {
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vH;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvH = abs((modelMatrix * vec4(position, 1.0)).y);');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vH;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.32) * ${k.toFixed(2)} * exp(-vH / 11.0);`);
  };
  m.customProgramCacheKey = () => 'street' + k;
  return m;
}

function roundedOutline(half: number, r: number, n: number) {
  const pts: THREE.Vector2[] = [];
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2, sx = [1, -1, -1, 1][k], sy = [1, 1, -1, -1][k];
    for (let i = 0; i <= n; i++) {
      const b = a + ((i / n) * Math.PI) / 2;
      pts.push(new THREE.Vector2(sx * (half - r) + Math.cos(b) * r, sy * (half - r) + Math.sin(b) * r));
    }
  }
  return pts;
}
