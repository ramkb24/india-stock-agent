import * as THREE from 'three';

export const FOG = '#1a2740';

function skyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 d; void main(){ d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    // abs(y): the lower half mirrors the upper, for the see-through wet road
    fragmentShader: `varying vec3 d;
      float h(vec3 p){ return fract(sin(dot(p, vec3(127.1,311.7,74.7)))*43758.5453); }
      void main(){
        vec3 n = normalize(d); float y = abs(n.y);
        float west = pow(max(0.0, dot(normalize(vec3(n.x,0.0,n.z)+1e-5), normalize(vec3(-0.5,0.0,0.85)))), 2.0);
        vec3 c = mix(vec3(0.030,0.062,0.130), vec3(0.006,0.012,0.032), smoothstep(0.0,0.6,y));
        c += vec3(0.62,0.20,0.075) * exp(-y*9.0) * (0.10 + 0.85*west);
        c += vec3(0.10,0.05,0.11) * exp(-y*3.2) * (0.25 + 0.75*west);
        vec3 g = floor(n*190.0);
        float s = step(0.9982, h(g)) * smoothstep(0.12,0.5,y);
        c += s * vec3(0.55,0.62,0.75) * h(g+3.0);
        float m = dot(n, normalize(vec3(0.55,0.42,0.6)));
        c += vec3(0.95,0.93,0.85)*smoothstep(0.99955,0.99968,m) + vec3(0.10,0.12,0.16)*pow(max(m,0.0),220.0);
        gl_FragColor = vec4(c,1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

export function buildSky() {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), skyMaterial());
  mesh.renderOrder = -10; mesh.frustumCulled = false;
  mesh.onBeforeRender = (_r, _s, cam) => { mesh.position.setFromMatrixPosition(cam.matrixWorld); mesh.scale.setScalar(500); mesh.updateMatrixWorld(); mesh.modelViewMatrix.multiplyMatrices(cam.matrixWorldInverse, mesh.matrixWorld); };
  return mesh;
}

/** Studio-like night street captured once as the reflection environment. */
export function buildEnvironment(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene(), sky = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), skyMaterial());
  scene.add(sky);
  const g = new THREE.BoxGeometry(1, 1, 1);
  const mats: THREE.Material[] = [];
  const panel = (c: string, k: number, x: number, y: number, z: number, w: number, h: number, d: number) => {
    const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(k) }); mats.push(m);
    const b = new THREE.Mesh(g, m); b.position.set(x, y, z); b.scale.set(w, h, d); scene.add(b);
  };
  panel('#1c1d20', 1, 0, -6, 0, 100, 0.1, 100);
  for (const s of [-1, 1]) {
    for (let i = -3; i <= 3; i++) {
      panel('#ffb066', 9, s * 9, 9, i * 9, 2.6, 0.2, 0.9);
      panel(i % 2 ? '#22384f' : '#4a3a2e', 0.6, s * 19, 3 + (i & 1) * 3, i * 8, 2, 16, 6);
      panel('#ffdca8', 1.1, s * 17.8, -2.5, i * 8, 0.2, 2.5, 5);
    }
  }
  panel('#bcd4ff', 1.6, 0, 26, 0, 7, 0.2, 26);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(scene, 0.015);
  pm.dispose(); g.dispose(); mats.forEach((m) => m.dispose()); sky.geometry.dispose(); (sky.material as THREE.Material).dispose();
  return rt;
}
