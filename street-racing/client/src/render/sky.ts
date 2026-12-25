import * as THREE from 'three';
import { rng } from '../sim/math';
import type { Scenery } from './environment';

/** Where the merging galaxies sit: ahead and to the seaward side when free roam begins. */
export const MERGER = new THREE.Vector3(0.42, 0.31, 0.85).normalize();
export const ECLIPSE = new THREE.Vector3(0.36, 0.33, 0.87).normalize();

const NOISE = `
float h3(vec3 p){ p = fract(p * vec3(0.1031,0.1030,0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
float vn(vec3 p){ vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z); }
float fbm(vec3 p){ float a = 0.5, s = 0.0; for(int i=0;i<6;i++){ s += a*vn(p); p = p*2.03 + 7.1; a *= 0.5; } return s; }`;

/** The sky is heavy to compute, so it is painted once into a cube map and costs almost nothing per frame. */
function skyMaterial(e: Scenery) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, defines: { SKY: e.sky, CLOUD: e.weather === 'clear' ? 0 : 1 },
    uniforms: { M: { value: MERGER }, E: { value: ECLIPSE }, S: { value: new THREE.Vector3(...e.sunDir).normalize() } },
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec3 d; uniform vec3 M, E, S; ${NOISE}
      vec3 nightBase(float y){ return mix(vec3(0.020,0.026,0.066), vec3(0.004,0.006,0.020), smoothstep(0.0,0.7,y)); }

      // A tilted spiral seen on the sky plane. p is in units of its radius.
      vec3 spiral(vec2 p, float tilt, float turn, float wind, float seed, vec3 armCol, out float body){
        float c = cos(turn), s = sin(turn); p = mat2(c,-s,s,c) * p; p.y /= tilt;
        float warp = fbm(vec3(p*1.7, seed)) - 0.5; p += warp * 0.34 * length(p);   // gravity has already bent the disc
        float r = length(p), a = atan(p.y, p.x);
        float n = fbm(vec3(p*5.0, seed+3.0)), fine = fbm(vec3(p*15.0, seed+9.0));
        float arm = pow(0.5 + 0.5*cos(2.0*(a - wind*log(r+0.06)) + (n-0.5)*3.4), 2.2);
        float disc = exp(-r*2.7) * smoothstep(1.55,0.6,r);
        float lane = smoothstep(0.50,0.68, fbm(vec3(p*7.0 + 4.0, seed+5.0)) + 0.24*(0.5+0.5*cos(2.0*(a - wind*log(r+0.06)) + 1.3)) );
        body = disc*(0.30+1.5*arm)*(0.45+fine*1.2);
        vec3 col = mix(vec3(1.0,0.80,0.56), armCol, smoothstep(0.08,0.62,r)) * body;
        col += vec3(1.0,0.22,0.42) * smoothstep(0.60,0.78,fine) * arm * disc * 2.4;           // star-forming knots
        col *= 1.0 - 0.72*lane*smoothstep(0.05,0.22,r);
        col = col*0.62 + vec3(1.0,0.80,0.56) * (0.62*exp(-r*r*70.0) + 0.16*exp(-r*r*12.0) + 1.4*exp(-r*r*900.0));
        return col;
      }

      vec3 collision(vec3 n, float y){
        vec3 c = nightBase(y);
        // Milky Way: a broad band across the whole sky, thickest beside its new neighbour
        vec3 pole = normalize(vec3(0.70,0.50,-0.50)); float b = dot(n, pole) + (fbm(n*2.2)-0.5)*0.16;
        float along = max(0.0, dot(n, normalize(M + vec3(-0.35,-0.05,0.0))));
        float cloud = fbm(n*4.5 + 11.0), grit = fbm(n*17.0);
        float band = exp(-b*b*17.0) * (0.35 + 1.5*cloud*cloud*1.6) * (0.55 + 0.9*grit);
        float dust = smoothstep(0.44,0.63, fbm(n*vec3(6.0,7.0,6.0)+3.0) + 0.17*exp(-b*b*190.0));
        vec3 hue = mix(vec3(0.34,0.44,0.95), vec3(1.0,0.66,0.40), smoothstep(0.25,1.0,along));
        hue = mix(hue, vec3(0.80,0.30,0.75), smoothstep(0.52,0.72,fbm(n*3.1+20.0))*0.7);
        c += hue * band * (0.20 + 0.16*pow(along,3.0)) * (1.0-0.80*dust*exp(-b*b*26.0));
        float knots = smoothstep(0.66,0.80,fbm(n*13.0+5.0))*exp(-b*b*22.0);
        c += vec3(1.0,0.18,0.36)*knots*0.55;

        vec3 U = normalize(cross(vec3(0,1,0), M)), V = cross(M, U); float f = dot(n, M);
        if (f > 0.15) {
          vec2 p = vec2(dot(n,U), dot(n,V)) / f; float b1, b2;
          vec3 A = spiral((p - vec2(0.17,0.08))/0.62, 0.36, 0.55, 2.7, 1.0, vec3(0.42,0.60,1.15), b1);          // Andromeda
          vec3 B = spiral((p - vec2(-0.27,-0.06))/0.42, 0.55, -0.75, -2.3, 7.0, vec3(0.62,0.50,1.10), b2);      // the Milky Way's far side
          // Tidal bridge and tails thrown out by the encounter
          float n1 = fbm(vec3(p*6.0,2.0)), n2 = fbm(vec3(p*16.0,4.0));
          float mid = p.x*0.48 - p.y + 0.02 + 0.10*sin(p.x*6.0) + (n1-0.5)*0.12;
          float bridge = exp(-mid*mid*150.0) * smoothstep(0.46,0.05,abs(p.x+0.08));
          float t1 = length(p - vec2(0.02,-0.36)) - 0.66 + (n1-0.5)*0.13, t2 = length(p - vec2(-0.20,0.42)) - 0.62 + (n1-0.5)*0.12;
          float tail = exp(-t1*t1*230.0)*smoothstep(0.0,0.35,p.x)*smoothstep(0.95,0.35,p.x) + exp(-t2*t2*240.0)*smoothstep(-0.05,-0.4,p.x)*smoothstep(-1.0,-0.45,p.x);
          c += A*1.05 + B*1.05;
          c += (vec3(0.45,0.62,1.2)*0.75 + vec3(1.0,0.30,0.55)*smoothstep(0.5,0.72,n2)*2.0) * bridge*(0.03+n2*n2*0.62);
          c += mix(vec3(0.40,0.58,1.1), vec3(0.95,0.45,0.75), n2) * tail * n1 * n2*n2*1.0;
          c += vec3(0.42,0.36,0.75) * 0.05*exp(-dot(p,p)*4.5);                                                     // shared halo
        }
        // teal and rose airglow over the horizon, city light at its foot
        c += vec3(0.05,0.20,0.20)*exp(-y*6.5)*0.55 + vec3(0.42,0.16,0.20)*exp(-y*13.0)*0.55;
        float l = max(c.r, max(c.g,c.b)); c *= (l < 0.4 ? 1.0 : (0.4 + (l-0.4)/(1.0+(l-0.4)*0.9))/l);             // hold colour in the bright cores
        return c * smoothstep(-0.02,0.10,y+0.03);
      }

      vec3 dusk(vec3 n, float y){
        float west = pow(max(0.0, dot(normalize(vec3(n.x,0.0,n.z)+1e-5), normalize(vec3(0.35,0.0,0.94)))), 2.0);
        vec3 c = mix(vec3(0.10,0.13,0.31), vec3(0.014,0.026,0.085), smoothstep(0.0,0.65,y));
        c += vec3(1.25,0.36,0.10)*exp(-y*8.0)*(0.10+0.95*west) + vec3(0.55,0.16,0.36)*exp(-y*3.4)*(0.18+0.75*west);
        float k = fbm(vec3(n.xz/(y+0.16)*0.9, 2.0)), w = smoothstep(0.50,0.74,k)*smoothstep(0.02,0.16,y);
        return mix(c, vec3(0.95,0.33,0.24)*(0.10+0.75*west)*exp(-y*1.4)+vec3(0.05,0.05,0.11), w*0.75);
      }
      vec3 day(vec3 n, float y){
        float m = max(0.0, dot(n,S));
        vec3 c = mix(vec3(0.56,0.74,0.93), vec3(0.085,0.27,0.68), pow(smoothstep(0.0,0.85,y),0.62));
        c += vec3(1.0,0.82,0.55)*(pow(m,9.0)*0.16 + pow(m,90.0)*0.4) + vec3(22.0,19.0,14.0)*smoothstep(0.99975,0.99992,m);
        vec2 q = n.xz/(y+0.12); float k = fbm(vec3(q*0.75, 1.0)) + 0.32*fbm(vec3(q*3.2,5.0)) - 0.16;
        float cover = smoothstep(0.50,0.70,k)*smoothstep(0.015,0.14,y);
        float lit = clamp(0.62 + (fbm(vec3((q+S.xz*0.22)*0.75,1.0)) - k)*-2.0, 0.35, 1.15);
        return mix(c, mix(vec3(0.60,0.68,0.80), vec3(1.25,1.22,1.16), lit), cover*0.93);
      }
      vec3 eclipse(vec3 n, float y){
        vec3 c = mix(vec3(0.13,0.16,0.31), vec3(0.018,0.026,0.075), smoothstep(0.0,0.6,y));
        c += vec3(1.05,0.40,0.12)*exp(-y*10.0) + vec3(0.52,0.22,0.24)*exp(-y*4.0)*0.6;                            // sunset all the way round
        vec3 U = normalize(cross(vec3(0,1,0),E)), V = cross(E,U); float f = dot(n,E);
        if (f > 0.2) {
          vec2 p = vec2(dot(n,U),dot(n,V))/f; float R = 0.062, r = length(p)/R, a = atan(p.y,p.x);
          vec2 q = normalize(p + 1e-6);
          float ray = fbm(vec3(q*2.2, r*0.12)), fil = fbm(vec3(q*9.0, r*0.30+4.0));
          float reach = 0.55 + 1.5*pow(abs(cos(a-0.5)),2.0) + ray*1.3;
          float x = max(r-1.0,0.0), corona = 1.5*exp(-x/0.13) + exp(-x/(0.42*reach)) * (0.35+0.9*fil) + 0.12*exp(-x/2.6);
          float disc = smoothstep(0.985,1.02,r);
          c += vec3(0.92,0.95,1.0)*corona*1.9*disc;
          c += vec3(1.0,0.32,0.30)*exp(-abs(r-1.02)*42.0)*smoothstep(0.50,0.72,fil)*2.6*disc;                       // prominences
          c = mix(c*disc + vec3(0.004,0.005,0.010)*(1.0-disc), c, step(1.05,r));
          c += vec3(6.0,5.4,4.8)*exp(-dot(p-vec2(0.044,0.044),p-vec2(0.044,0.044))*26000.0);                      // diamond ring
          c += vec3(1.0,0.92,0.84)*0.35*exp(-dot(p-vec2(0.044,0.044),p-vec2(0.044,0.044))*900.0);
        }
        return c;
      }
      void main(){
        vec3 n = normalize(d); n.y = abs(n.y); float y = n.y; vec3 c;          // the lower half mirrors the upper, for wet-road reflections
        #if SKY == 0
          c = collision(n,y);
        #elif SKY == 1
          c = dusk(n,y);
        #elif SKY == 2
          c = day(n,y);
        #else
          c = eclipse(n,y);
        #endif
        #if CLOUD
          float k = fbm(vec3(n.xz/(y+0.22)*1.1, 3.0)); float l = dot(c, vec3(0.3,0.5,0.2));
          vec3 grey = SKY == 2 ? mix(vec3(0.42,0.47,0.53), vec3(0.72,0.76,0.80), k) : mix(c, vec3(0.05,0.055,0.085) + l*0.3 + vec3(0.12,0.07,0.05)*exp(-y*4.0), 0.9)*(0.7+0.6*k);
          c = mix(c, grey, (SKY == 2 ? 0.96 : 0.62) * smoothstep(0.22,0.55,k+0.25));
        #endif
        gl_FragColor = vec4(max(c,0.0),1.0);
      }`,
  });
}

export interface Sky { group: THREE.Group; cube: THREE.CubeTexture | THREE.Texture; dispose(): void }

export function buildSky(gl: THREE.WebGLRenderer, scene: THREE.Scene, e: Scenery, size: number, starCount: number): Sky {
  const target = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter });
  const bake = new THREE.Scene(), ball = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 32), skyMaterial(e));
  bake.add(ball);
  const tone = gl.toneMapping; gl.toneMapping = THREE.NoToneMapping;
  new THREE.CubeCamera(0.1, 20, target).update(gl, bake);
  gl.toneMapping = tone; ball.geometry.dispose(); ball.material.dispose();
  scene.background = target.texture;

  // Stars are real points, so they stay pin-sharp at any resolution
  const group = new THREE.Group(), r = rng(77), n = Math.round(starCount * e.stars * (e.weather === 'clear' ? 1 : 0.25));
  let geo: THREE.BufferGeometry | null = null, mat: THREE.ShaderMaterial | null = null;
  if (n) {
    const pos = new Float32Array(n * 6), look = new Float32Array(n * 6 * 4 / 3), hues = ['#9db8ff', '#cfdcff', '#ffffff', '#fff1d6', '#ffd2a1', '#ffab86', '#c9a8ff'].map((c) => new THREE.Color(c));
    const pole = new THREE.Vector3(0.7, 0.5, -0.5).normalize(), v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      do { v.set(r() * 2 - 1, r(), r() * 2 - 1); } while (v.length() > 1 || v.length() < 0.1 || v.y < 0.03 || (e.sky === 0 && r() > 0.32 + 0.9 * Math.exp(-(v.clone().normalize().dot(pole) ** 2) * 14)));
      v.normalize().multiplyScalar(420);
      const c = hues[Math.floor(r() ** 1.2 * hues.length)], mag = r() ** 7, o = i * 2;
      for (const k of [0, 1]) { // each star twice: sky, and its reflection below ground
        pos.set([v.x, k ? -v.y : v.y, v.z], (o + k) * 3); look.set([c.r, c.g, c.b, 0.55 + mag * 3.2], (o + k) * 4);
      }
    }
    geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('look', new THREE.BufferAttribute(look, 4));
    mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { t: { value: 0 }, dpr: { value: 1 } },
      vertexShader: `attribute vec4 look; uniform float t, dpr; varying vec3 c; varying float big;
        void main(){ vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; gl_Position.z *= 0.99999;
          big = look.w; float tw = 0.78 + 0.22*sin(t*(1.5+fract(position.x)*3.0) + position.z); c = look.rgb * tw * min(1.6, 0.35 + look.w*0.32);
          gl_PointSize = max(1.0, look.w * dpr * 1.15); }`,
      fragmentShader: `varying vec3 c; varying float big; void main(){ vec2 q = gl_PointCoord*2.0-1.0; float r = dot(q,q);
          float k = exp(-r*3.5) + step(3.2,big)*0.5*(exp(-abs(q.x)*14.0-abs(q.y)*2.2)+exp(-abs(q.y)*14.0-abs(q.x)*2.2));
          gl_FragColor = vec4(c*k*(1.0-smoothstep(0.8,1.0,max(abs(q.x),abs(q.y)))),1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const stars = new THREE.Points(geo, mat); stars.frustumCulled = false; stars.renderOrder = -9;
    stars.onBeforeRender = (g) => { mat!.uniforms.t.value = performance.now() / 1000; mat!.uniforms.dpr.value = g.getPixelRatio(); };
    group.add(stars);
  }
  return { group, cube: target.texture, dispose() { target.dispose(); geo?.dispose(); mat?.dispose(); scene.background = null; } };
}

/** The surroundings captured once as the reflection map for paint, glass and wet road. */
export function buildEnvironment(renderer: THREE.WebGLRenderer, e: Scenery) {
  const scene = new THREE.Scene(), ball = new THREE.Mesh(new THREE.SphereGeometry(50, 48, 32), skyMaterial(e));
  scene.add(ball);
  const g = new THREE.BoxGeometry(1, 1, 1), mats: THREE.Material[] = [];
  const panel = (c: string, k: number, x: number, y: number, z: number, w: number, h: number, d: number) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k) }); mats.push(m);
    const b = new THREE.Mesh(g, m); b.position.set(x, y, z); b.scale.set(w, h, d); scene.add(b);
  };
  panel(e.snow ? '#dfe6ee' : e.day ? '#6b6a68' : '#1c1d20', e.day ? 0.9 : 1, 0, -6, 0, 100, 0.1, 100);
  for (const s of [-1, 1]) for (let i = -3; i <= 3; i++) {
    if (e.lamps) panel('#ffb066', 9 * e.lamps, s * 9, 9, i * 9, 2.6, 0.2, 0.9);
    panel(i % 2 ? '#22384f' : '#4a3a2e', e.day ? 2.2 : 0.6, s * 21, 1 + (i & 1) * 3, i * 8, 2, 11, 6);
    if (e.lamps) panel('#ffdca8', 1.1 * e.lamps, s * 19.8, -2.5, i * 8, 0.2, 2.5, 5);
  }
  if (!e.day) panel('#bcd4ff', 1.5, 0, 26, 0, 7, 0.2, 26);
  const pm = new THREE.PMREMGenerator(renderer), rt = pm.fromScene(scene, 0.012);
  pm.dispose(); g.dispose(); mats.forEach((m) => m.dispose()); ball.geometry.dispose(); ball.material.dispose();
  return rt;
}

/** Falling rain or snow in a box that wraps around the camera, animated entirely on the GPU. */
export function buildPrecipitation(e: Scenery, count: number) {
  if (e.weather === 'clear') return null;
  const rain = e.weather === 'rain', r = rng(3), n = rain ? count : Math.round(count * 1.3);
  const geo = new THREE.BufferGeometry(), seed = new Float32Array(n * 3).map(() => r());
  geo.setAttribute('position', new THREE.BufferAttribute(seed, 3));
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, defines: rain ? { RAIN: 1 } : {},
    uniforms: { t: { value: 0 }, wind: { value: new THREE.Vector3() }, scale: { value: 500 }, tint: { value: new THREE.Color(e.day ? '#ffffff' : '#c3cee6') } },
    vertexShader: `uniform float t, scale; uniform vec3 wind; varying float k; varying vec2 lean;
      void main(){ vec3 box = vec3(44.0,20.0,44.0), s = position;
        #ifdef RAIN
          vec3 v = vec3(1.0,-26.0,0.5);
        #else
          vec3 v = vec3(0.7+sin(s.x*40.0+t)*0.9,-2.1-s.y,0.4+cos(s.z*40.0+t*0.8)*0.9);
        #endif
        vec3 w = mod(s*box + v*t - cameraPosition, box) - box*0.5; vec4 p = viewMatrix * vec4(cameraPosition + w, 1.0); float d = max(-p.z, 0.3);
        vec4 q = projectionMatrix * p; gl_Position = q;
        vec3 rel = mat3(viewMatrix) * (v - wind); lean = normalize(vec2(rel.x, -rel.y) - vec2(p.x,-p.y)/d*rel.z*-1.0 + 1e-4);
        k = smoothstep(22.0,8.0,length(w)) * smoothstep(0.6,2.5,d);
        #ifdef RAIN
          gl_PointSize = min(scale*0.75/d, 90.0);
        #else
          gl_PointSize = min(scale*(0.035+0.035*fract(s.x*91.0))*(1.0+length(wind)*0.02)/d, 26.0);
        #endif
      }`,
    fragmentShader: `uniform vec3 tint; varying float k; varying vec2 lean; void main(){ vec2 q = gl_PointCoord*2.0-1.0; float a;
        #ifdef RAIN
          float along = dot(q,lean), off = dot(q,vec2(-lean.y,lean.x)); a = smoothstep(0.045,0.0,abs(off))*smoothstep(1.0,0.2,abs(along))*0.42;
        #else
          a = smoothstep(1.0,0.15,length(q))*0.85;
        #endif
        if (a*k < 0.01) discard; gl_FragColor = vec4(tint, a*k);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const points = new THREE.Points(geo, mat); points.frustumCulled = false; points.renderOrder = 9;
  return {
    points,
    update(dt: number, vx: number, vz: number, pixels: number, fov: number) { mat.uniforms.t.value += dt; mat.uniforms.wind.value.set(vx, 0, vz); mat.uniforms.scale.value = pixels / (2 * Math.tan((fov * Math.PI) / 360)); },
    dispose() { geo.dispose(); mat.dispose(); },
  };
}
