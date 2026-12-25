import { clamp } from '../sim/math';
import type { Vehicle } from '../sim/vehicle';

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
  private master!: GainNode; private voices: Voice[] = []; private noise!: AudioBuffer;
  private tone!: BiquadFilterNode;
  private g: Record<string, GainNode> = {}; private f: Record<string, BiquadFilterNode> = {};
  private turboOsc!: OscillatorNode;
  private boost = 0; private shifts = 0; private lastThrottle = 0; private volume = 0.8; private active = false;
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
    if (this.active && this.ctx.state !== 'running') void this.ctx.resume().catch(() => {});
  }

  /** Suspends completely in menus, when paused and in the background. */
  setActive(on: boolean) {
    this.active = on;
    if (!this.ctx) return;
    if (on) void this.ctx.resume().catch(() => {}); else if (this.ctx.state === 'running') void this.ctx.suspend().catch(() => {});
  }
  setVolume(v: number) { this.volume = v; if (this.ctx) this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.03); }
  get state() { return this.ctx?.state ?? 'none'; }
  tap() { if (!this.ctx) return null; const a = this.ctx.createAnalyser(); a.fftSize = 8192; this.master.connect(a); return a; }

  private build(ctx: AudioContext) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10; limiter.ratio.value = 8; limiter.attack.value = 0.004; limiter.release.value = 0.16;
    this.master = ctx.createGain(); this.master.gain.value = this.volume ** 2;
    this.master.connect(limiter).connect(ctx.destination);

    const shape = ctx.createWaveShaper(), curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) curve[i] = Math.tanh((i / 511.5 - 1) * 2.2);
    shape.curve = curve;
    const tone = (this.tone = ctx.createBiquadFilter()); tone.type = 'lowpass'; tone.frequency.value = 1200; tone.Q.value = 0.4;
    const bus = ctx.createGain(); bus.gain.value = 0.55;
    const cut = ctx.createBiquadFilter(); cut.type = 'highpass'; cut.frequency.value = 48; // sub-bass only eats headroom
    shape.connect(cut).connect(tone).connect(bus).connect(this.master);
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
      s.connect(f).connect(g).connect(this.master); s.start(0, Math.random() * 2); this.g[name] = g; this.f[name] = f;
    };
    bed('squeal1', 'bandpass', 960, 26); bed('squeal2', 'bandpass', 1430, 32, 0.93); bed('scrub', 'bandpass', 620, 0.8, 0.8);
    bed('wind', 'bandpass', 500, 0.5, 0.7); bed('road', 'lowpass', 180, 0.6, 0.6); bed('nitro', 'highpass', 1700, 0.5); bed('nitroLow', 'lowpass', 240, 2.5, 0.8);
    bed('turbo', 'bandpass', 5200, 5); bed('city', 'lowpass', 130, 0.4, 0.45);
    this.g.city.gain.value = 0.16;
    this.turboOsc = ctx.createOscillator(); this.turboOsc.type = 'sine'; this.g.whistle = ctx.createGain(); this.g.whistle.gain.value = 0;
    this.turboOsc.connect(this.g.whistle).connect(this.master); this.turboOsc.start();
  }

  private burst(name: string, type: BiquadFilterType, from: number, to: number, secs: number, level: number, q = 0.8) {
    const ctx = this.ctx!, t = ctx.currentTime, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    this.plays[name] = (this.plays[name] ?? 0) + 1;
    s.buffer = this.noise; f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + secs);
    g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    s.connect(f).connect(g).connect(this.master); s.start(t, Math.random() * 1.5, secs + 0.05);
    s.onended = () => { s.disconnect(); f.disconnect(); g.disconnect(); };
  }
  private thump(freq: number, secs: number, level: number) {
    const ctx = this.ctx!, t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(freq, t); o.frequency.exponentialRampToValueAtTime(freq * 0.35, t + secs);
    g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.0001, t + secs);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + secs); o.onended = () => { o.disconnect(); g.disconnect(); };
  }

  crash(v: number) {
    if (!this.live) return;
    const k = clamp(v / 14, 0.15, 1);
    this.thump(120, 0.16 + k * 0.2, k); this.burst('crash', 'lowpass', 3800 * k + 700, 180, 0.18 + k * 0.4, k * 1.1);
    if (k > 0.35) this.burst('debris', 'bandpass', 5200, 2400, 0.55, k * 0.35, 3);
  }
  bank() { if (this.live) { this.chime(660, 0); this.chime(990, 0.07); } }
  private chime(f: number, d: number) {
    const ctx = this.ctx!, t = ctx.currentTime + d, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'triangle'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(0.13, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.4);
  }
  private get live() { return !!this.ctx && this.active && this.ctx.state === 'running'; }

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
