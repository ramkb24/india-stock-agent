import { rng } from '../sim/math';
import type { CityId } from '../sim/city';

/**
 * Original soundtrack, composed here as data and rendered once per city to two loops that stay in
 * step: rhythm (drums, bass) and harmony (pads, arpeggio, lead). Mixing the pair gives a calm menu
 * version and a full race version. After rendering it costs two playing buffers and nothing else.
 */
interface Song { bpm: number; root: number; chords: [number, number[]][]; bass: string; kick: string; lead: number[][]; seed: number }
const MIN = [0, 3, 7, 10], MAJ = [0, 4, 7, 11], SUS = [0, 5, 7, 12];
const SONGS: Record<CityId, Song> = {
  harbour: { bpm: 124, root: 45, chords: [[0, MIN], [-4, MAJ], [3, MAJ], [-2, SUS]], bass: 'x.xx.xx.x.xx.xxx', kick: 'x...x...x...x...', lead: [[0, 3, 12], [3, 3, 15], [6, 4, 10], [12, 4, 7], [16, 3, 8], [19, 3, 12], [22, 6, 10], [28, 4, 3]], seed: 5 },
  palmera: { bpm: 114, root: 43, chords: [[0, MIN], [5, MIN], [-2, MAJ], [3, MAJ]], bass: 'x..x..x.x..x.xx.', kick: 'x...x...x...x.x.', lead: [[2, 2, 7], [4, 4, 10], [8, 2, 12], [10, 6, 14], [18, 2, 12], [20, 4, 10], [24, 8, 7]], seed: 11 },
  norrholm: { bpm: 136, root: 42, chords: [[0, MIN], [3, MAJ], [-4, MAJ], [-5, SUS]], bass: 'xxx.xxx.xxx.xxxx', kick: 'x..x..x...x.x...', lead: [[0, 6, 15], [6, 6, 14], [12, 4, 10], [16, 6, 12], [22, 6, 10], [28, 4, 7]], seed: 23 },
};
const hz = (n: number) => 440 * 2 ** ((n - 69) / 12), BARS = 32, RATE = 32000;

type Offline = OfflineAudioContext;
function noise(ctx: Offline) { const b = ctx.createBuffer(1, RATE, RATE), d = b.getChannelData(0), r = rng(9); for (let i = 0; i < RATE; i++) d[i] = r() * 2 - 1; return b; }
function pump(g: GainNode, beat: number, beats: number, floor: number) { for (let i = 0; i < beats; i++) { g.gain.setValueAtTime(floor, i * beat); g.gain.linearRampToValueAtTime(1, (i + 0.62) * beat); } }

/** Four bars at a time: a long render slows down with every note it holds, and pieces simply add up. */
const PIECE = 4;
async function render(song: Song, part: 'rhythm' | 'harmony', from: number) {
  const beat = 60 / song.bpm, six = beat / 4, bar = beat * 4, len = PIECE * bar, tail = 2.5, ch = part === 'rhythm' ? 1 : 2;
  const ctx = new OfflineAudioContext(ch, Math.ceil((len + tail) * RATE), RATE), out = ctx.createGain(); out.connect(ctx.destination);
  const r = rng(song.seed);
  const osc = (type: OscillatorType, f: number, t: number, d: number, to: AudioNode, cents = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = cents; o.connect(to); o.start(t); o.stop(t + d); return o; };
  const env = (t: number, a: number, d: number, peak: number, to: AudioNode) => { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + a); g.gain.exponentialRampToValueAtTime(0.0001, t + d); g.connect(to); return g; };
  const low = (f: number, q: number, to: AudioNode) => { const b = ctx.createBiquadFilter(); b.type = 'lowpass'; b.frequency.value = f; b.Q.value = q; b.connect(to); return b; };

  if (part === 'rhythm') {
    const N = noise(ctx), bassBus = ctx.createGain(); pump(bassBus, beat, PIECE * 4 + 6, 0.3); bassBus.connect(out);
    const hit = (t: number, type: BiquadFilterType, f: number, d: number, g: number, q = 0.7) => { const s = ctx.createBufferSource(), b = ctx.createBiquadFilter(); s.buffer = N; b.type = type; b.frequency.value = f; b.Q.value = q; s.connect(b).connect(env(t, 0.001, d, g, out)); s.start(t, r() * 0.5, d + 0.02); };
    for (let b = from; b < from + PIECE; b++) {
      const [step] = song.chords[b % 4], full = b >= 8, fill = b % 8 === 7;
      for (let i = 0; i < 16; i++) {
        const t = (b - from) * bar + i * six;
        if (song.kick[i] === 'x' && !(fill && i > 11)) { const o = osc('sine', 150, t, 0.3, env(t, 0.002, 0.28, 0.95, out)); o.frequency.setValueAtTime(165, t); o.frequency.exponentialRampToValueAtTime(46, t + 0.09); hit(t, 'highpass', 3000, 0.012, 0.25); }
        if (i === 4 || i === 12 || (fill && i > 12)) { hit(t, 'bandpass', 1900, 0.17, 0.85, 0.6); hit(t + 0.011, 'highpass', 5200, 0.12, 0.25); osc('triangle', 196, t, 0.12, env(t, 0.001, 0.11, 0.35, out)); }
        if (full || i % 2 === 0) hit(t, 'highpass', 8600, i % 4 === 2 ? 0.13 : 0.035, (i % 4 === 2 ? 0.2 : 0.11) * (0.8 + r() * 0.4));
        if (song.bass[i] === 'x') {
          const n = song.root - 12 + step + (i === 14 && b % 2 ? 7 : i % 8 === 6 ? 12 : 0), g = env(t, 0.004, six * 1.7, 0.4, bassBus), f = low(300, 5, g);
          f.frequency.setValueAtTime(full ? 1500 : 800, t); f.frequency.exponentialRampToValueAtTime(170, t + six * 1.4);
          osc('sawtooth', hz(n), t, six * 1.8, f); osc('square', hz(n), t, six * 1.8, f, 7); osc('sine', hz(n), t, six * 1.8, g);
        }
      }
      if (b % 16 === 0) hit((b - from) * bar, 'highpass', 5000, 1.7, 0.35);
    }
  } else {
    const side = ctx.createGain(); pump(side, beat, PIECE * 4 + 6, 0.45); side.connect(out);
    const echo = ctx.createDelay(1), back = ctx.createGain(), wet = ctx.createGain(), pan = ctx.createStereoPanner(); echo.delayTime.value = six * 3; back.gain.value = 0.38; wet.gain.value = 0.34; pan.pan.value = 0.55;
    echo.connect(back).connect(echo); echo.connect(wet).connect(pan).connect(out);
    const place = (p: number, to: AudioNode) => { const s = ctx.createStereoPanner(); s.pan.value = p; s.connect(to); return s; };
    const L = place(-0.6, side), R = place(0.6, side), arpBus = place(-0.25, side), leadBus = place(0.1, out); arpBus.connect(echo); leadBus.connect(echo);
    for (let b = from; b < from + PIECE; b++) {
      const [step, chord] = song.chords[b % 4], t0 = (b - from) * bar, lift = b >= 16;
      chord.forEach((iv, k) => { // pad
        const n = song.root + 12 + step + iv;
        for (const [bus, c] of [[L, -9], [R, 9]] as const) { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t0); g.gain.linearRampToValueAtTime(0.05, t0 + bar * 0.25); g.gain.setValueAtTime(0.05, t0 + bar * 0.85); g.gain.linearRampToValueAtTime(0.0001, t0 + bar * 1.12); const f = low(lift ? 1900 : 1150, 0.6, g); g.connect(bus); osc('sawtooth', hz(n), t0, bar * 1.13, f, c + k); }
      });
      for (let i = 0; i < 16; i++) if (b >= 4 && !(b % 8 === 7 && i > 11)) { // arpeggio
        const up = [0, 1, 2, 3, 2, 1, 3, 2][i % 8], n = song.root + 24 + step + chord[up] + (i % 16 > 11 ? 12 : 0), t = t0 + i * six, g = env(t, 0.003, six * (lift ? 1.9 : 1.3), 0.1, arpBus);
        osc('square', hz(n), t, six * 2, low(1200 + 1600 * (b % 8) / 7, 3, g));
      }
    }
    // lead: a two-bar phrase over the second half, answered an octave up
    for (let b = Math.max(16, from); b < from + PIECE; b += 2) for (const [at, d, n] of song.lead) {
      const t = (b - from) * bar + at * six, k = song.root + 24 + n + (b % 8 === 6 && at > 15 ? 12 : 0), g = env(t, 0.02, d * six * 1.15, 0.12, leadBus), f = low(2600, 1.2, g);
      const a = osc('sawtooth', hz(k), t, d * six * 1.2, f, -6), c = osc('sawtooth', hz(k), t, d * six * 1.2, f, 6);
      const vib = ctx.createOscillator(), amt = ctx.createGain(); vib.frequency.value = 5.4; amt.gain.value = 9; vib.connect(amt); amt.connect(a.detune); amt.connect(c.detune); vib.start(t); vib.stop(t + d * six * 1.2);
    }
  }
  return ctx.startRendering();
}

async function stem(song: Song, part: 'rhythm' | 'harmony', go: () => boolean) {
  const bar = 240 / song.bpm, n = Math.round(BARS * bar * RATE), ch = part === 'rhythm' ? 1 : 2, loop = new AudioBuffer({ numberOfChannels: ch, length: n, sampleRate: RATE });
  for (let from = 0; from < BARS && go(); from += PIECE) {
    const raw = await render(song, part, from), at = Math.round(from * bar * RATE);
    for (let c = 0; c < ch; c++) { const a = raw.getChannelData(c), d = loop.getChannelData(c); for (let i = 0; i < a.length; i++) d[(at + i) % n] += a[i]; } // the last tail wraps, so the loop has no seam
  }
  let peak = 0.001;
  for (let c = 0; c < ch; c++) for (const v of loop.getChannelData(c)) peak = Math.max(peak, Math.abs(v));
  for (let c = 0; c < ch; c++) { const d = loop.getChannelData(c); for (let i = 0; i < n; i++) d[i] *= 0.85 / peak; }
  return loop;
}

export class Music {
  private out: GainNode; private tone: BiquadFilterNode; private rhythm: GainNode; private harmony: GainNode;
  private playing: AudioBufferSourceNode[] = []; private wanted: CityId | null = null; private volume = 0.6; private ducked = false; private timer = 0;
  song: CityId | null = null;
  constructor(private ctx: AudioContext, to: AudioNode) {
    this.out = ctx.createGain(); this.tone = ctx.createBiquadFilter(); this.tone.type = 'lowpass'; this.tone.frequency.value = 6000; this.rhythm = ctx.createGain(); this.harmony = ctx.createGain();
    this.rhythm.gain.value = 0; this.harmony.gain.value = 0; this.rhythm.connect(this.tone); this.harmony.connect(this.tone); 
    // Small speakers have no bass to speak of: lean on the part of the music they can play
    const lo = ctx.createBiquadFilter(), hi = ctx.createBiquadFilter(); lo.type = 'lowshelf'; lo.frequency.value = 190; lo.gain.value = -5; hi.type = 'highshelf'; hi.frequency.value = 1300; hi.gain.value = 7;
    this.tone.connect(lo).connect(hi).connect(this.out).connect(to);
  }
  async play(city: CityId) {
    if (this.wanted === city) return;
    this.wanted = city;
    const go = () => this.wanted === city, [a, b] = await Promise.all([stem(SONGS[city], 'rhythm', go), stem(SONGS[city], 'harmony', go)]);
    if (this.wanted !== city) return; // the city changed while this was rendering
    const t = this.ctx.currentTime + 0.08;
    this.playing.forEach((s) => s.stop(t));
    this.playing = [[a, this.rhythm], [b, this.harmony]].map(([buf, to]) => { const s = this.ctx.createBufferSource(); s.buffer = buf as AudioBuffer; s.loop = true; s.connect(to as GainNode); s.start(t); return s; });
    this.song = city;
  }
  mix(mode: 'menu' | 'driving' | 'paused', hot = false) {
    const t = this.ctx.currentTime, set = (p: AudioParam, v: number, k = 0.5) => p.setTargetAtTime(v, t, k);
    set(this.rhythm.gain, mode === 'menu' ? 0.45 : 1.05); set(this.harmony.gain, mode === 'menu' ? 1.1 : hot ? 1.5 : 1.15);
    set(this.tone.frequency, mode === 'paused' ? 420 : mode === 'menu' ? 5200 : 15000, 0.2);
  }
  setVolume(v: number) { this.volume = v; this.level(0.05); }
  /** Dips under speech and crashes so both stay clear. */
  duck(on: boolean, secs = 3) { clearTimeout(this.timer); this.ducked = on; this.level(on ? 0.05 : 0.35); if (on) this.timer = window.setTimeout(() => this.duck(false), secs * 1000); }
  private level(k: number) { this.out.gain.setTargetAtTime(this.volume ** 2 * (this.ducked ? 0.42 : 1), this.ctx.currentTime, k); }
}
