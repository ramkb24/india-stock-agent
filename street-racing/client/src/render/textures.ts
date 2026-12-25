import * as THREE from 'three';
import { rng } from '../sim/math';

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')!] as const;
}
function texture(c: HTMLCanvasElement, repeat = true, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** Eight shopfronts side by side. */
export function shopTextures() {
  const W = 2048, H = 256;
  const [c, g] = canvas(W, H), [e, h] = canvas(W, H);
  const r = rng(12);
  g.fillStyle = '#15181c'; g.fillRect(0, 0, W, H); h.fillStyle = '#000'; h.fillRect(0, 0, W, H);
  const names = ['NOODLE BAR', 'MERIDIAN', 'LATE CAFE', 'HARBOUR 9', 'TYRE & WHEEL', 'KIOSK', 'ARCADE', 'OPEN 24H'];
  const cols = ['#ff5a36', '#f4f0e6', '#ffb347', '#37c8d8', '#ffd23e', '#f4f0e6', '#ff4f7b', '#5ee08a'];
  names.forEach((name, i) => {
    const x = i * 256, open = i !== 1 && i !== 5;
    const grad = h.createLinearGradient(0, 80, 0, 235);
    grad.addColorStop(0, i % 2 ? '#ffd9a6' : '#ffe9cf'); grad.addColorStop(1, '#6e4a28');
    g.fillStyle = '#0a0d11'; g.fillRect(x + 12, 78, 232, 162);
    if (open) { h.fillStyle = grad; h.globalAlpha = 0.8; h.fillRect(x + 14, 80, 228, 158); h.globalAlpha = 1; }
    h.fillStyle = 'rgba(0,0,0,.6)';
    for (let k = 0; k < 9; k++) { const w = 8 + r() * 26, t = 40 + r() * 70; h.fillRect(x + 18 + r() * 196, 238 - t, w, t); }
    h.fillStyle = g.fillStyle = '#07090c';
    for (const m of [14, 92, 168, 238]) { h.fillRect(x + m, 78, 5, 162); g.fillRect(x + m, 78, 5, 162); }
    for (const q of [g, h]) {
      q.font = '700 42px "Barlow Condensed", "Arial Narrow", sans-serif';
      q.textAlign = 'center'; q.fillStyle = cols[i]; q.fillText(name, x + 128, 56, 220);
    }
  });
  return { map: texture(c), emissiveMap: texture(e) };
}

/** 4x2 atlas of invented brands for rooftop boards and wall screens. */
export function signTexture() {
  const [c, g] = canvas(2048, 1024);
  const ads: [string, string, string, string][] = [
    ['VOLTA', 'fuel for the late shift', '#ff4a17', '#fff4e6'], ['TIDELINE', 'ferries until 3 am', '#0c6e86', '#e8fbff'],
    ['kaido', 'ceramic brakes', '#f2ede2', '#14171a'], ['LUMEN', 'see further', '#ffd23e', '#1b1500'],
    ['ORBIT FM', '98.4', '#c4123f', '#ffe9ee'], ['HALDEN', 'timepieces', '#0f1b2b', '#d9c7a0'],
    ['Pepper Moon', 'open all night', '#127a52', '#f4ffe9'], ['KESTREL GT', 'made for after dark', '#14171a', '#ff5a24'],
  ];
  ads.forEach(([a, b, bg, fg], i) => {
    const x = (i % 4) * 512, y = Math.floor(i / 4) * 512;
    g.fillStyle = bg; g.fillRect(x, y, 512, 512);
    g.save(); g.beginPath(); g.rect(x, y, 512, 512); g.clip();
    g.fillStyle = fg; g.globalAlpha = 0.14;
    if (i % 3 === 0) { g.beginPath(); g.arc(x + 400, y + 120, 210, 0, 7); g.fill(); }
    else if (i % 3 === 1) for (let k = 0; k < 9; k++) g.fillRect(x, y + 330 + k * 22, 512, 9);
    else { g.beginPath(); g.moveTo(x, y + 512); g.lineTo(x + 512, y + 80); g.lineTo(x + 512, y + 512); g.fill(); }
    g.globalAlpha = 1; g.textAlign = 'left';
    g.font = '700 150px "Barlow Condensed", "Arial Narrow", sans-serif'; g.fillText(a, x + 34, y + 270, 444);
    g.font = '500 56px "Barlow Condensed", "Arial Narrow", sans-serif'; g.fillText(b, x + 38, y + 345, 436);
    g.restore();
  });
  return texture(c, false);
}

/** Asphalt: colour in RGB; puddle mask (1 = wet) in the second texture. */
export function asphaltTextures() {
  const S = 1024;
  const [c, g] = canvas(S, S), r = rng(5);
  g.fillStyle = '#34363a'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 60000; i++) {
    const v = 30 + r() * 60;
    g.fillStyle = `rgba(${v},${v},${v + 4},.5)`; g.fillRect(r() * S, r() * S, 1 + r() * 1.6, 1 + r() * 1.6);
  }
  g.strokeStyle = 'rgba(14,15,17,.55)'; g.lineWidth = 2.5; // sealed cracks
  for (let i = 0; i < 9; i++) {
    let x = r() * S, y = r() * S; g.beginPath(); g.moveTo(x, y);
    for (let k = 0; k < 14; k++) { x += (r() - 0.5) * 70; y += (r() - 0.3) * 60; g.lineTo(x, y); }
    g.stroke();
  }
  const M = 256, [m, q] = canvas(M, M);
  q.fillStyle = '#000'; q.fillRect(0, 0, M, M);
  for (let i = 0; i < 70; i++) {
    const x = r() * M, y = r() * M, R = 8 + r() * 34;
    for (const dx of [-M, 0, M]) for (const dy of [-M, 0, M]) {
      const d = q.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, R);
      d.addColorStop(0, 'rgba(255,255,255,.55)'); d.addColorStop(1, 'rgba(255,255,255,0)');
      q.fillStyle = d; q.fillRect(x + dx - R, y + dy - R, R * 2, R * 2);
    }
  }
  return { map: texture(c), wet: texture(m, true, false) };
}

export function glowTexture() {
  const [c, g] = canvas(128, 128);
  const d = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  d.addColorStop(0, 'rgba(255,255,255,1)'); d.addColorStop(0.2, 'rgba(255,255,255,.45)');
  d.addColorStop(0.5, 'rgba(255,255,255,.12)'); d.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = d; g.fillRect(0, 0, 128, 128);
  return texture(c, false);
}

/** Soft contact shadow, roughly car shaped. */
export function shadowTexture() {
  const [c, g] = canvas(64, 128);
  const img = g.createImageData(64, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
    const u = Math.abs(x - 31.5) / 32, v = Math.abs(y - 63.5) / 64;
    const e = (t: number, a: number) => { const k = Math.min(1, Math.max(0, (1 - t) / a)); return k * k * (3 - 2 * k); };
    img.data[(y * 64 + x) * 4 + 3] = 255 * e(u, 0.55) * e(v, 0.32);
  }
  g.putImageData(img, 0, 0);
  return texture(c, false);
}
