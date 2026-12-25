import * as THREE from 'three';
import { rng } from '../sim/math';
import type { Scenery } from './environment';

/** Facade families. `win` is the glazed part of one bay: left, bottom, right, top (0..1). */
export interface FacadeStyle { bay: number; floor: number; win: [number, number, number, number]; glass: number; lit: number }
export const BAYS = 16;
export const FACADES: FacadeStyle[] = [
  { bay: 1.9, floor: 3.9, win: [0.04, 0.10, 0.96, 0.93], glass: 0.62, lit: 1 },      // curtain wall
  { bay: 3.4, floor: 3.7, win: [0.17, 0.17, 0.83, 0.86], glass: 0.18, lit: 0.8 },    // stone grid
  { bay: 3.0, floor: 3.3, win: [0.27, 0.20, 0.73, 0.82], glass: 0.12, lit: 0.95 },   // brick flats
  { bay: 5.5, floor: 4.5, win: [0.06, 0.52, 0.94, 0.80], glass: 0.12, lit: 0.45 },   // sheds and workshops
];

function wallTexture(style: number) {
  const S = 1024, u = S / BAYS, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d')!, r = rng(90 + style), win = FACADES[style].win;
  g.fillStyle = ['#3c4650', '#a59c8e', '#a9a19a', '#7d8285'][style]; g.fillRect(0, 0, S, S);
  if (style === 2) for (let y = 0; y < S; y += 4) for (let x = (y / 4) % 2 ? -5 : 0; x < S; x += 10) { // brick courses
    const v = 128 + r() * 90; g.fillStyle = `rgba(${v},${v * 0.94},${v * 0.9},.62)`; g.fillRect(x, y, 9, 3);
  }
  if (style === 1) for (let y = 0; y < S; y += 16) for (let x = (y / 16) % 2 ? -16 : 0; x < S; x += 32) { // ashlar
    const v = 130 + r() * 70; g.fillStyle = `rgba(${v},${v * 0.97},${v * 0.9},.5)`; g.fillRect(x, y, 31, 15);
  }
  if (style === 3) for (let x = 0; x < S; x += 6) { g.fillStyle = x % 12 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.2)'; g.fillRect(x, 0, 3, S); } // ribbed metal
  for (let i = 0; i < 6000; i++) { g.fillStyle = `rgba(${r() < 0.6 ? '20,16,12' : '255,250,240'},${r() * 0.05})`; g.fillRect(r() * S, r() * S, 1 + r() * 4, 2 + r() * 16); }
  for (let y = 0; y < BAYS; y++) for (let x = 0; x < BAYS; x++) {
    const X = x * u, Y = y * u, x0 = X + win[0] * u, x1 = X + win[2] * u, y0 = Y + (1 - win[3]) * u, y1 = Y + (1 - win[1]) * u;
    if (style !== 0) {
      const streak = g.createLinearGradient(0, y1, 0, y1 + u * 0.4); streak.addColorStop(0, `rgba(20,16,12,${0.12 + r() * 0.3})`); streak.addColorStop(1, 'rgba(20,16,12,0)');
      g.fillStyle = streak; g.fillRect(x0 + 2, y1, x1 - x0 - 4, u * 0.4);                                       // rain streaks under sills
      g.fillStyle = 'rgba(255,250,240,.5)'; g.fillRect(x0 - 3, y1, x1 - x0 + 6, 3);                            // sill
      g.fillStyle = 'rgba(0,0,0,.42)'; g.fillRect(x0 - 3, y0 - 4, x1 - x0 + 6, 4);                             // lintel shadow
    } else { g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(X, Y, 1.5, u); g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(X, y1, u, u - (y1 - Y)); }
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

/**
 * Walls with working windows. Behind the glass each bay is a room traced in the shader (interior
 * mapping): back wall, ceiling light, floor, blinds and furniture shift with your viewpoint, with
 * no extra geometry. Every room is hashed from its position, so no two buildings repeat.
 */
export function facadeMaterial(style: number, e: Scenery, env: THREE.Texture, rooms: boolean) {
  const f = FACADES[style], map = wallTexture(style);
  const m = new THREE.MeshStandardMaterial({ map, vertexColors: true, roughness: 0.9, envMap: env, envMapIntensity: e.day ? 0.85 : 0.6 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, {
      win: { value: new THREE.Vector4(...f.win) }, room: { value: new THREE.Vector3(f.bay, f.floor, 5) },
      lit: { value: e.windows * f.lit }, wash: { value: e.lamps * 0.8 }, glassy: { value: f.glass }, dayGlow: { value: e.day ? 0.5 : 0 },
    });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vL; varying vec3 vNo; varying float vFlip;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvL = position; vNo = normal; vFlip = modelMatrix[1][1];');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vL; varying vec3 vNo; varying float vFlip;
      uniform vec4 win; uniform vec3 room; uniform float lit, wash, glassy, dayGlow;
      float fh(vec2 p){ vec3 q = fract(vec3(p.xyx)*vec3(0.1031,0.1030,0.0973)); q += dot(q, q.yzx+33.33); return fract((q.x+q.y)*q.z); }
      float glass = 0.0; vec3 inside = vec3(0.0);`)
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec2 c = vMapUv * 16.0, id = floor(c), f = fract(c), w = fwidth(c) + 1e-4;
        vec2 seed = id + floor(vec2(vL.x*0.02 + vNo.x*7.0, vL.z*0.02 + vNo.z*13.0));
        vec2 e0 = smoothstep(win.xy - w*0.5, win.xy + w*0.5, f), e1 = 1.0 - smoothstep(win.zw - w*0.5, win.zw + w*0.5, f);
        glass = e0.x*e0.y*e1.x*e1.y;
        float far = smoothstep(0.35, 0.9, max(w.x,w.y));
        glass = mix(glass, (win.z-win.x)*(win.w-win.y), far);
        float h1 = fh(seed), h2 = fh(seed+17.3), h3 = fh(seed+41.7), wholeFloor = fh(vec2(id.y, floor(seed.x*0.03)+5.0));
        float on = step(h1, lit) + step(wholeFloor, lit*0.28*glassy*1.6)*step(h1,0.85); on = min(on,1.0);
        vec3 lamp = mix(vec3(1.0,0.62,0.30), vec3(1.0,0.84,0.62), h2); lamp = mix(lamp, vec3(0.80,0.92,1.0), step(0.62 - glassy*0.5, h3)*0.85);
        float level = on * (0.28 + 0.5*h2*h2 + 0.12*h3) + 0.012;
        vec3 flatRoom = lamp * 0.42;
        #ifdef ROOMS
          vec3 cam = vec3(cameraPosition.x, cameraPosition.y*vFlip, cameraPosition.z), ray = vL - cam;
          vec3 T = vec3(vNo.z, 0.0, -vNo.x), dir = vec3(dot(ray,T)/room.x, ray.y/room.y, -dot(ray,vNo)/room.z);
          vec3 p = vec3(f, 0.0), inv = 1.0/(dir + sign(dir)*1e-5 + 1e-7);
          vec3 t3 = max(-p*inv, (1.0-p)*inv); float t = min(t3.x, min(t3.y, t3.z)); vec3 q = p + dir*t;
          vec3 paint = mix(vec3(0.80,0.74,0.66), vec3(0.55,0.62,0.66), h3), col;
          if (t == t3.z) {                                                                    // back wall: door, picture, shelves
            col = paint*0.72;
            float door = step(abs(q.x-(0.2+0.6*h1)),0.11)*step(q.y,0.68); col = mix(col, vec3(0.20,0.13,0.09), door);
            float art = step(abs(q.x-fract(h2*7.0)),0.14)*step(abs(q.y-0.60),0.11); col = mix(col, vec3(h1,h2,h3)*0.7, art*(1.0-door));
          } else if (t == t3.y) col = dir.y > 0.0 ? vec3(0.8) + 2.4*step(abs(q.x-0.5),0.22)*step(abs(q.z-0.5),0.18) : vec3(0.24,0.17,0.12);
          else col = paint*0.56;
          float sofa = step(q.y,0.26+0.1*h2)*step(0.55,q.z)*step(abs(q.x-0.45),0.3); col = mix(col, vec3(0.13,0.14,0.17)+0.18*vec3(h2,h3,h1), sofa*0.9);
          col *= mix(1.25, 0.42, q.z) * (0.45+0.65*q.y) * (1.25-abs(q.x-0.5)*0.8);
          flatRoom = mix(col*lamp*lamp, flatRoom, far);
          // blinds or curtains on some windows
          vec2 g = (f-win.xy)/(win.zw-win.xy); float drop = h3 < 0.34 ? h1*1.1 : 0.0;
          float slat = step(1.0-drop, g.y)*(0.72+0.28*step(0.35,fract(g.y*14.0))), drape = step(0.80,h2)*step(0.32,abs(g.x-0.5))*(0.75+0.25*sin(g.x*90.0));
          flatRoom = mix(flatRoom, lamp*vec3(0.62,0.56,0.47)*0.8, clamp(slat+drape,0.0,1.0)*(1.0-far));
          // frame bar and the shaded reveal around the glass
          float bar = smoothstep(0.022,0.012,abs(g.x-0.5)*(win.z-win.x))*(1.0-far); glass *= 1.0-bar*0.92;
          float reveal = smoothstep(0.0,0.07,min(1.0-g.y, g.x)); flatRoom *= mix(0.45,1.0,reveal);
        #endif
        inside = flatRoom * (level*1.5 + dayGlow*0.16);
        diffuseColor.rgb = mix(diffuseColor.rgb*0.92, mix(vec3(0.018,0.026,0.034), vColor.rgb*vec3(0.34,0.46,0.56), glassy), glass);
      }`)
      // vertex colour is applied after the map; keep the tint on walls only
      .replace('#include <color_fragment>', 'diffuseColor.rgb *= mix(vColor.rgb, vec3(1.0), glass);')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(0.92, 0.07, glass);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = glass * glassy;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += inside * glass + diffuseColor.rgb * (1.0-glass) * vec3(1.0,0.6,0.32) * wash * exp(-abs(vL.y)/11.0);`);
    if (rooms) s.fragmentShader = '#define ROOMS\n' + s.fragmentShader;
  };
  m.customProgramCacheKey = () => `facade${rooms}`;
  m.addEventListener('dispose', () => map.dispose());
  return m;
}
