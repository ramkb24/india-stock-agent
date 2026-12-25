import { clamp } from '../sim/math';
import type { CityId } from '../sim/city';
import type { Vehicle } from '../sim/vehicle';
import { Music } from './music';

/**
 * All sound is synthesised: no samples, no licences, nothing to download.
 *
 * The engine is a set of loops rendered once at start-up. Each holds several engine cycles of
 * cylinder firings ringing through exhaust resonances, recorded at a reference rpm; playback
 * rate tracks the real rpm and neighbouring loops crossfade so pitch-shifting stays small.
 */
const REFS = [1400, 2600, 4200, 6200];
const CYL = 8, CYCLES = 14;

function engineLoop(ctx: BaseAudioContext, rpm: number, load: boolean) {
  const sr = ctx.sampleRate, cycle = 120 / rpm, n = Math.round(cycle * CYCLES * sr);
  const buf = ctx.createBuffer(1, n, sr), d = buf.getChannelData(0);
  const fire = (cycle * sr) / CYL;
  // Uneven cylinders give the burble; cross-plane style alternation keeps it from droning.
  const gain = [1, 0.72, 0.9, 0.62, 1.05, 0.7, 0.84, 0.66], late = [0, 0.05, -0.03, 0.06, 0.01, -0.04, 0.04, -0.02];
  const modes = load ? [[92, 30, 0.8], [185, 36, 0.8], [410, 50, 0.75], [930, 90, 0.65], [1650, 160, 0.5], [2700, 280, 0.34]] : [[88, 30, 0.8], [170, 42, 0.6], [390, 80, 0.4], [860, 150, 0.26], [1700, 260, 0.1]];
  // One firing rings the same way each time, so render it once; only its noise and level vary.
  const len = Math.min(n, Math.round(fire * 5)), ring = new Float32Array(len);
  for (const [f, decay, g] of modes) for (let i = 0; i < len; i++) ring[i] += g * Math.sin((2 * Math.PI * f * i) / sr) * Math.exp((-decay * i) / sr);
  const hiss = Math.min(len, Math.round(sr * 0.03));
  for (let k = 0; k < CYL * CYCLES; k++) {
    const c = k % CYL, start = Math.round((k + late[c]) * fire) + n, amp = gain[c] * (0.9 + Math.random() * 0.2);
    for (let i = 0; i < len; i++) d[(start + i) % n] += ring[i] * amp * Math.min(1, i / 10);
    let e = (load ? 1.1 : 0.3) * amp; const fall = Math.exp(-150 / sr);
    for (let i = 0; i < hiss; i++) { d[(start + i) % n] += (Math.random() * 2 - 1) * e * Math.min(1, i / 10); e *= fall; }
  }
  let mean = 0; for (let i = 0; i < n; i++) mean += d[i] / n;
  for (let i = 0; i < n; i++) d[i] -= mean;
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(d[i]));
  for (let i = 0; i < n; i++) d[i] = (d[i] / peak) * 0.9;
  return buf;
}

function noiseLoop(ctx: BaseAudioContext, seconds: number) {
  const n = Math.round(ctx.sampleRate * seconds), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0), f = Math.round(n * 0.1);
  for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
  for (let i = 0; i < f; i++) { const t = i / f; d[n - f + i] = d[n - f + i] * Math.sqrt(1 - t) + d[i] * Math.sqrt(t); } // seamless join is inaudible on noise
  return b;
}

interface Voice { on: AudioBufferSourceNode; off: AudioBufferSourceNode; gOn: GainNode; gOff: GainNode; ref: number }

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode; private sfx!: GainNode; private voices: Voice[] = []; private noise!: AudioBuffer;
  private tone!: BiquadFilterNode;
  private g: Record<string, GainNode> = {}; private f: Record<string, BiquadFilterNode> = {};
  private turboOsc!: OscillatorNode;
  private boost = 0; private shifts = 0; private lastThrottle = 0; private volume = 0.8; private mode: 'menu' | 'driving' | 'paused' = 'menu'; private hidden = false;
  private musicVolume = 0.6; private city: CityId = 'harbour'; private wetRoad = false; private hot = false;
  private rivalSrc!: AudioBufferSourceNode; private rivalGain!: GainNode; private rivalPan!: StereoPannerNode;
  music: Music | null = null;
  private last!: WaveShaperNode;
  readonly plays: Record<string, number> = {};  // one-shot counts, for tests

  /** Browsers only allow sound after a tap, click or key press: call from one. */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      try {
        // Safari: play even when the iPhone's silent switch is on, like other games and video.
        const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
        if (session) session.type = 'playback';
        this.build((this.ctx = new AC({ latencyHint: 'interactive' })));
      } catch { this.ctx = null; return; }
    }
    if (!this.hidden && this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  /** Engine and effects only sound while driving; music carries on underneath menus and pause. */
  setMode(mode: 'menu' | 'driving' | 'paused') {
    this.mode = mode; if (mode === 'menu') this.hot = false;
    if (!this.ctx) return;
    this.sfx.gain.setTargetAtTime(mode === 'driving' ? 1 : 0, this.ctx.currentTime, 0.05); this.music!.mix(mode, this.hot);
  }
  /** Fully silent, and off the processor, while the page is in the background. */
  setHidden(on: boolean) {
    this.hidden = on; if (!this.ctx) return;
    void (on ? this.ctx.suspend() : this.ctx.resume()).catch(() => {});
  }
  setScene(city: CityId, rain: boolean) { this.city = city; this.wetRoad = rain; if (this.ctx) { void this.music!.play(city).catch(() => {}); this.g.rain.gain.setTargetAtTime(rain ? 0.12 : 0, this.ctx.currentTime, 0.3); } }
  setMusic(v: number) { this.musicVolume = v; this.music?.setVolume(v); }
  duck(on: boolean, secs?: number) { this.music?.duck(on, secs); }
  /** Final lap: bring the whole band up. */
  lift() { this.hot = true; this.music?.mix(this.mode, true); }
  setVolume(v: number) { this.volume = v; if (this.ctx) this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03); }
  get state() { return this.ctx?.state ?? 'none'; }
  tap() { if (!this.ctx) return null; const a = this.ctx.createAnalyser(); a.fftSize = 8192; this.last.connect(a); return a; }

  private build(ctx: AudioContext) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10; limiter.ratio.value = 8; limiter.attack.value = 0.004; limiter.release.value = 0.16;
    this.master = ctx.createGain(); this.master.gain.value = this.volume ** 2;
    const soft = (this.last = ctx.createWaveShaper()), sc = new Float32Array(2049); // rounds off anything the limiter was too slow for
    for (let i = 0; i < 2049; i++) { const x = (i / 1024 - 1) * 2, a = Math.abs(x); sc[i] = Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.28 * Math.tanh((a - 0.7) / 0.28)); }
    soft.curve = sc; const half = ctx.createGain(); half.gain.value = 0.5; // the curve spans -2..2
    this.master.connect(limiter).connect(half).connect(soft).connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.gain.value = this.mode === 'driving' ? 1 : 0; this.sfx.connect(this.master);
    this.music = new Music(ctx, limiter); this.music.setVolume(this.musicVolume); this.music.mix(this.mode);

    const shape = ctx.createWaveShaper(), curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 2.2);
    shape.curve = curve;
    const tone = (this.tone = ctx.createBiquadFilter()); tone.type = 'lowpass'; tone.frequency.value = 1200; tone.Q.value = 0.4;
    const bus = ctx.createGain(); bus.gain.value = 0.55;
    const cut = ctx.createBiquadFilter(); cut.type = 'highpass'; cut.frequency.value = 48; // sub-bass only eats headroom
    shape.connect(cut).connect(tone).connect(bus).connect(this.sfx);
    for (const ref of REFS) {
      const mk = (load: boolean) => {
        const s = ctx.createBufferSource(), g = ctx.createGain(); g.gain.value = 0;
        s.buffer = engineLoop(ctx, ref, load); s.loop = true; s.connect(g).connect(shape); s.start(); return [s, g] as const;
      };
      const [on, gOn] = mk(true), [off, gOff] = mk(false);
      this.voices.push({ on, off, gOn, gOff, ref });
    }

    this.noise = noiseLoop(ctx, 2.3);
    const bed = (name: string, type: BiquadFilterType, freq: number, q: number, rate = 1) => {
      const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
      s.buffer = this.noise; s.loop = true; s.playbackRate.value = rate; f.type = type; f.frequency.value = freq; f.Q.value = q; g.gain.value = 0;
      s.connect(f).connect(g).connect(this.sfx); s.start(0, Math.random() * 2); this.g[name] = g; this.f[name] = f;
    };
    bed('squeal1', 'bandpass', 960, 26); bed('squeal2', 'bandpass', 1430, 32, 0.93); bed('scrub', 'bandpass', 620, 0.8, 0.8);
    bed('wind', 'bandpass', 500, 0.5, 0.7); bed('road', 'lowpass', 180, 0.6, 0.6); bed('nitro', 'highpass', 1700, 0.5); bed('nitroLow', 'lowpass', 240, 2.5, 0.8);
    bed('turbo', 'bandpass', 5200, 5); bed('city', 'lowpass', 130, 0.4, 0.45);
    this.g.city.gain.value = 0.16; bed('rain', 'highpass', 2600, 0.4, 0.9);
    const rs = (this.rivalSrc = ctx.createBufferSource()); rs.buffer = engineLoop(ctx, 4200, true); rs.loop = true;
    this.rivalGain = ctx.createGain(); this.rivalGain.gain.value = 0; this.rivalPan = ctx.createStereoPanner();
    const rf = ctx.createBiquadFilter(); rf.type = 'lowpass'; rf.frequency.value = 3200;
    rs.connect(rf).connect(this.rivalGain).connect(this.rivalPan).connect(this.sfx); rs.start();
    this.setScene(this.city, this.wetRoad);
    this.turboOsc = ctx.createOscillator(); this.turboOsc.type = 'sine'; this.g.whistle = ctx.createGain(); this.g.whistle.gain.value = 0;
    this.turboOsc.connect(this.g.whistle).connect(this.sfx); this.turboOsc.start();
  }

  private burst(name: string, type: BiquadFilterType, from: number, to: number, secs: number, level: number, q = 0.8) {
    const ctx = this.ctx!, t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    this.plays[name] = (this.plays[name] ?? 0) + 1;
    s.buffer = this.noise; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + secs);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    s.connect(f).connect(g).connect(this.sfx); s.start(t, Math.random() * 1.5, secs + 0.05);
    s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
  }
  private thump(freq: number, secs: number, level: number) {
    const ctx = this.ctx!, t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * 0.35, t + secs);
    g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    o.connect(g).connect(this.sfx); o.start(t); o.stop(t + secs); o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  crash(v: number) {
    if (!this.live) return;
    const k = clamp(v / 14, 0.15, 1); this.music?.duck(true, 0.35 + k * 0.6);
    this.thump(120, 0.16 + k * 0.2, k); this.burst('crash', 'lowpass', 3800 * k + 700, 180, 0.18 + k * 0.4, k * 1.1);
    if (k > 0.35) this.burst('debris', 'bandpass', 5200, 2400, 0.55, k * 0.35, 3);
    if (k > 0.25) this.metal(k);
  }
  /** Bodywork: a clang of unrelated partials, no two alike. */
  private metal(k: number) {
    const ctx = this.ctx!, t = ctx.currentTime, base = 260 + Math.random() * 160; this.plays.metal = (this.plays.metal ?? 0) + 1;
    for (const [m, g, d] of [[1, 0.17, 0.34], [1.73, 0.14, 0.27], [2.81, 0.11, 0.2], [4.17, 0.08, 0.15], [6.3, 0.05, 0.1]]) {
      const o = ctx.createOscillator(), a = ctx.createGain(); o.type = 'square'; o.frequency.setValueAtTime(base * m * 1.06, t); o.frequency.exponentialRampToValueAtTime(base * m, t + 0.04);
      a.gain.setValueAtTime(g * k, t); a.gain.exponentialRampToValueAtTime(0.0001, t + d * (0.6 + k)); o.connect(a).connect(this.sfx); o.start(t); o.stop(t + d * (0.6 + k)); o.onended = () => { o.disconnect(); a.disconnect(); };
    }
  }
  beep(f: number, secs: number) { if (this.live) { this.plays.beep = (this.plays.beep ?? 0) + 1; this.chime(f, 0, secs, 0.3); } }
  /** The closest other car: its engine passes from side to side as it does on the road. */
  rival(car: Vehicle | null, distance: number, pan: number) {
    if (!this.live) return;
    const now = this.ctx!.currentTime, k = car ? clamp(1 - distance / 55, 0, 1) ** 2 : 0;
    this.rivalGain.gain.setTargetAtTime(k * 0.4 * (0.4 + 0.6 * (car?.throttle ?? 0)), now, 0.06);
    if (car) { this.rivalSrc.playbackRate.setTargetAtTime(clamp(car.rpm / 4200, 0.35, 2), now, 0.04); this.rivalPan.pan.setTargetAtTime(pan * 0.8, now, 0.06); }
  }
  bank() { if (this.live) { this.chime(660, 0); this.chime(990, 0.07); } }
  private chime(f: number, d: number, secs = 0.35, level = 0.13) {
    const ctx = this.ctx!, t = ctx.currentTime + d, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    o.connect(g).connect(this.sfx); o.start(t); o.stop(t + secs + 0.05);
  }
  private get live() { return !!this.ctx && this.mode === 'driving' && this.ctx.state === 'running'; }

  update(car: Vehicle, dt: number) {
    if (!this.live) { this.shifts = car.shifts; return; }
    const now = this.ctx!.currentTime, set = (p: AudioParam, v: number, tc = 0.03) => p.setTargetAtTime(v, now, tc);
    const v = Math.abs(car.speed), rev = clamp(car.rpm / car.spec.redline, 0, 1), load = car.throttle;

    // Flare the note with wheelspin, and flutter against the limiter
    const slipRev = clamp(Math.max(...car.wheels.slice(2).map((w) => w.slide)) / 12, 0, 1) * load * 0.12;
    const rpm = car.rpm * (1 + slipRev);
    const pos = Math.log(clamp(rpm, REFS[0], REFS[REFS.length - 1]));
    this.voices.forEach((o, i) => {
      const lo = i ? Math.log(REFS[i - 1]) : -Infinity, me = Math.log(o.ref), hi = i < REFS.length - 1 ? Math.log(REFS[i + 1]) : Infinity;
      const w = pos <= me ? (lo === -Infinity ? 1 : clamp((pos - lo) / (me - lo), 0, 1)) : hi === Infinity ? 1 : clamp((hi - pos) / (hi - me), 0, 1);
      const e = Math.sin((w * Math.PI) / 2), rate = rpm / o.ref;
      set(o.on.playbackRate, rate, 0.02); set(o.off.playbackRate, rate, 0.02);
      set(o.gOn.gain, e * (0.12 + 0.88 * load) * (0.55 + 0.45 * rev), 0.04); set(o.gOff.gain, e * (1 - load) * 0.62, 0.05);
    });
    set(this.tone.frequency, 900 + 1500 * rev + load * (1700 + 5200 * rev) + (car.boosting ? 1200 : 0), 0.05);

    // Turbo spools with load and revs, and dumps when the throttle shuts or the gear changes
    this.boost += ((load > 0.4 ? rev * load : 0) - this.boost) * clamp(dt * (load > 0.4 ? 2.4 : 6), 0, 1);
    const shifted = car.shifts !== this.shifts;
    if ((shifted && load > 0.5) || (this.lastThrottle > 0.5 && load < 0.2)) if (this.boost > 0.42) { this.burst('blowoff', 'bandpass', 4200, 1300, 0.3, this.boost * 0.34, 1.6); this.boost *= 0.35; }
    if (shifted) { this.thump(95, 0.07, 0.3); if (load > 0.7 && rev > 0.6) this.burst('pop', 'lowpass', 1500, 300, 0.13, 0.5); }
    this.shifts = car.shifts; this.lastThrottle = load;
    set(this.g.turbo.gain, this.boost ** 2 * 0.09); set(this.g.whistle.gain, this.boost ** 3 * 0.018);
    set(this.turboOsc.frequency, 2600 + this.boost * 6400, 0.06);

    // Tyres: sliding speed sets the squeal, and each pair wanders in pitch
    const slide = Math.max(...car.wheels.map((w) => (w.grounded ? w.slide : 0))), k = clamp((slide - 1.2) / 9, 0, 1);
    set(this.g.squeal1.gain, k * 2.6, 0.05); set(this.g.squeal2.gain, k * k * 2.1, 0.05); set(this.g.scrub.gain, k * 0.3, 0.05);
    set(this.f.squeal1.frequency, 860 + k * 190 + Math.sin(now * 7.3) * 45, 0.04); set(this.f.squeal2.frequency, 1300 + k * 260 + Math.sin(now * 5.1 + 1) * 70, 0.04);
    const w = clamp(v / 80, 0, 1);
    set(this.g.wind.gain, w * w * 0.5, 0.1); set(this.f.wind.frequency, 350 + w * 900, 0.1); set(this.g.road.gain, clamp(v / 40, 0, 1) * 0.42, 0.1);
    set(this.g.nitro.gain, car.boosting ? 0.2 : 0, car.boosting ? 0.03 : 0.09); set(this.g.nitroLow.gain, car.boosting ? 0.95 : 0, 0.06);
  }
}
export const audio = new GameAudio();
