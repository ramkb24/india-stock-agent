import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CURB, RING, ringPath, type City } from '../sim/city';
import { blockOutline } from '../sim/simulation';
import { BAYS, FACADES, asphaltTextures, facadeTextures, glowTexture, shopTextures, signTexture } from './textures';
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

export function buildCity(city: City, q: Quality, env: THREE.Texture): CityView {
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
  const facades = FACADES.map((_, s) => {
    const t = facadeTextures(s); keep(t.map); keep(t.emissiveMap);
    return keep(streetLit(new THREE.MeshLambertMaterial({ map: t.map, emissiveMap: t.emissiveMap, emissive: 0xffffff, emissiveIntensity: 1.15, vertexColors: true }), 0.9));
  });
  const shopT = shopTextures(); keep(shopT.map); keep(shopT.emissiveMap);
  const shop = keep(new THREE.MeshLambertMaterial({ map: shopT.map, emissiveMap: shopT.emissiveMap, emissive: 0xffffff, emissiveIntensity: 1.5 }));
  const sign = keep(new THREE.MeshBasicMaterial({ map: keep(signTexture()), color: new THREE.Color(1.25, 1.25, 1.25) }));
  const plain = keep(new THREE.MeshLambertMaterial({ vertexColors: true }));

  // Buildings, merged per material and chunk so distant quarters are frustum culled
  const chunks = new Map<string, { q: Quads; m: THREE.Material; mirror: boolean }>();
  const bucket = (x: number, z: number, key: string, m: THREE.Material, mirror: boolean) => {
    const k = `${key}:${Math.floor((x + 600) / 300)}:${Math.floor((z + 600) / 300)}`;
    let b = chunks.get(k);
    if (!b) chunks.set(k, (b = { q: new Quads(), m, mirror }));
    return b.q;
  };
  const tints = ['#ffffff', '#c9d6e4', '#e6d3bd', '#b9bfc4', '#d9b9a4', '#aebfcb'].map((c) => new THREE.Color(c));
  const roofC = new THREE.Color('#1d2126'), frameC = new THREE.Color('#0d0f12'), white = new THREE.Color('#fff');

  city.buildings.forEach((b, id) => {
    const f = FACADES[b.style], tint = tints[Math.floor(b.tint * tints.length)];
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
    if (mirror) mirrored.push(mesh);
  }

  // Block slabs
  const slabGeo = { pave: [] as THREE.BufferGeometry[], grass: [] as THREE.BufferGeometry[] };
  for (const b of city.blocks) {
    if (b.kind === 'lot') continue;
    const shape = new THREE.Shape(blockOutline(b).map(([x, z]) => new THREE.Vector2(x, -z)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: CURB, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    (b.kind === 'park' ? slabGeo.grass : slabGeo.pave).push(g);
  }
  add(mergeGeometries(slabGeo.pave)!, keep(streetLit(new THREE.MeshLambertMaterial({ color: '#6d6f70' }), 0.22)), -1);
  add(mergeGeometries(slabGeo.grass)!, keep(new THREE.MeshLambertMaterial({ color: '#33492f' })), -1);

  // Road surface. Partly transparent where wet: the mirrored city underneath shows
  // through as a reflection, which costs no extra render pass.
  const asphalt = asphaltTextures(); keep(asphalt.map); keep(asphalt.wet);
  const roadMat = keep(new THREE.MeshStandardMaterial({ map: asphalt.map, roughness: 0.55, metalness: 0, envMap: env, envMapIntensity: 0.38, transparent: q.reflections }));
  roadMat.onBeforeCompile = (s) => {
    s.uniforms.wetMap = { value: asphalt.wet };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvW = (modelMatrix * vec4(position, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW; uniform sampler2D wetMap;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        float wet = clamp(texture2D(wetMap, vW.xz / 41.0).r * 0.75 + texture2D(wetMap, vW.zx / 13.0).r * 0.45, 0.0, 1.0);
        wet = smoothstep(0.3, 0.85, wet);
        diffuseColor.rgb *= mix(0.72, 0.34, wet);`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.72, 0.16, wet);')
      .replace('#include <opaque_fragment>', q.reflections ? `
        float facing = clamp(normalize(cameraPosition - vW).y, 0.0, 1.0);
        float fres = pow(1.0 - facing, 3.0);
        diffuseColor.a = 1.0 - clamp(0.03 + fres * (0.07 + 0.6 * wet), 0.0, 0.7);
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
  for (const o of [-0.16, 0.16]) ringPath(o, 5, (x, z, y, s) => strip(x, z, y, 0.13, s * 1.01, yellow));
  for (const o of [-lane * 2, -lane, lane, lane * 2]) ringPath(o, 9, (x, z, y) => strip(x, z, y, 0.13, 3));
  ringPath(RING.width / 2 - 0.5, 5, (x, z, y, s) => strip(x, z, y, 0.13, s * 1.01));
  for (const b of city.blocks) if (b.kind === 'lot')
    for (let x = b.x0 + 8; x < b.x1 - 6; x += 3.2) for (const z of [b.z0 + 5, b.z1 - 5]) strip(x, z, 0, 0.12, 5.4);
  add(marks.build(), keep(new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, transparent: true, opacity: 0.85 })), 1).receiveShadow = true;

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
  const headM = keep(new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.75, 1.05) }));
  mirrored.push(instanced(head, headM, L, setLamp, -1));
  const glow = keep(glowTexture());
  const pool = new THREE.PlaneGeometry(19, 19).rotateX(-Math.PI / 2).translate(0, 0.02, 3.4);
  instanced(pool, keep(new THREE.MeshBasicMaterial({ map: glow, color: '#ff9b45', opacity: 0.62, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })), L, setLamp, 2);
  const halo = new THREE.BufferGeometry().setFromPoints(city.lamps.map((l) => new THREE.Vector3(l.x + Math.sin(l.yaw) * 2.3, 7.85, l.z + Math.cos(l.yaw) * 2.3)));
  const halos = new THREE.Points(keep(halo), keep(new THREE.PointsMaterial({ map: glow, color: '#ffb066', size: 3.4, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending })));
  halos.renderOrder = 4; group.add(halos);

  const T = city.trees.length;
  const setTree = (i: number) => { const t = city.trees[i]; Q.setFromAxisAngle(UP, i * 2.4); M.compose(P.set(t.x, CURB, t.z), Q, new THREE.Vector3(t.s, t.s, t.s)); };
  instanced(new THREE.CylinderGeometry(0.1, 0.18, 3.2, 5).translate(0, 1.6, 0), keep(new THREE.MeshLambertMaterial({ color: '#2f261f' })), T, setTree, -1);
  const crown = mergeGeometries([[0, 4.3, 0, 1.9], [0.9, 3.7, 0.5, 1.3], [-0.8, 3.9, -0.6, 1.4], [0.1, 5.5, -0.3, 1.2]].map(([x, y, z, r]) =>
    new THREE.IcosahedronGeometry(r, 1).scale(1, 0.85, 1).translate(x, y, z)))!;
  instanced(crown, keep(new THREE.MeshLambertMaterial({ color: '#3a5a34', flatShading: true })), T, setTree, -1);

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
    keep(new THREE.MeshStandardMaterial({ color: '#0a1a24', roughness: 0.2, envMap: env, envMapIntensity: 0.9 })), -1);
  const shore = new Quads(), lights: number[] = [], shoreC = new THREE.Color('#141d2b');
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
  group.add(farLights);
  const verge = new THREE.Shape(roundedOutline(RING.half + 24, RING.radius + 24, 20));
  verge.holes.push(new THREE.Path(roundedOutline(RING.half + 13.8, RING.radius + 13.8, 28)));
  const vg = new THREE.ShapeGeometry(verge); vg.rotateX(-Math.PI / 2);
  add(vg, keep(new THREE.MeshLambertMaterial({ color: '#26331f' })), -1);

  if (q.reflections) {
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
