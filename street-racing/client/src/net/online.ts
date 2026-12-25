import { TIMES, WEATHERS, type TimeOfDay, type Weather } from '../render/environment';
import { CITIES, type CityId } from '../sim/city';
import type { Q4, V3 } from '../sim/math';
import type { Entrant } from '../sim/race';
import type { Simulation } from '../sim/simulation';
import { useGame } from '../store';
import { online as launchOnline } from '../game/session';

/*
 * Racing friends by code.
 *
 * The transport is the artifact's own live room: everyone holding the code joins the same named
 * room and shares one small object describing themselves. There is no server that knows the rules,
 * so each device drives its own car and reports it, and the earliest to join hosts. That suits
 * friends; it cannot stop a cheat. `Link` is all the game needs from a transport, so a server that
 * checks laps can replace it without touching the rest.
 */
type Data = Record<string, unknown>;
interface Peer { id: string; me: boolean; data: Data }
interface Link { peers(): Peer[]; send(patch: Data): void; leave(): void; connected(): boolean }

interface RoomPeer { peer: string; sameTab: boolean; kind: string; presence: Data }
interface NamedRoom {
  presence(p: Data): Promise<void>; peers(): readonly RoomPeer[]; connected(): boolean; leave(): Promise<void>;
  onPeers(f: () => void, e?: (x: { code: string }) => void): () => void; onConnection(f: (on: boolean) => void): () => void;
}
interface RoomApi { join(name: string): Promise<NamedRoom> }

export const MAX_SEATS = 4;
export interface Config { city: CityId; time: TimeOfDay; weather: Weather; circuit: number; laps: number }
export interface Seat { id: string; name: string; me: boolean; host: boolean; ready: boolean }
export interface LobbyState { code: string; status: 'connecting' | 'open' | 'full' | 'failed'; error: string; seats: Seat[]; config: Config; linked: boolean; racing: boolean }

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const cleanName = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, '').trim().slice(0, 14) : '') || 'Driver';
export function cleanConfig(v: unknown): Config | null {
  const c = v as Config | null;
  if (!c || !Object.hasOwn(CITIES, String(c.city)) || !TIMES.some(([t]) => t === c.time) || !WEATHERS.some(([t]) => t === c.weather)) return null;
  if (!num(c.circuit) || !CITIES[c.city].circuits[c.circuit] || !num(c.laps) || c.laps < 1 || c.laps > 5 || c.laps % 1) return null;
  return { city: c.city, time: c.time, weather: c.weather, circuit: c.circuit, laps: c.laps };
}
interface Go { id: string; grid: string[]; config: Config }
function cleanGo(v: unknown): Go | null {
  const g = v as Go | null, config = g && cleanConfig(g.config);
  if (!g || !config || typeof g.id !== 'string' || g.id.length > 40 || !Array.isArray(g.grid) || g.grid.length < 2 || g.grid.length > MAX_SEATS || !g.grid.every((x) => typeof x === 'string')) return null;
  return { id: g.id, grid: [...g.grid], config };
}

/** One car's reported state: sender's clock (ms), position, rotation, speed, steer, flags, distance covered. */
interface Snap { t: number; p: V3; q: Q4; speed: number; steer: number; flags: number; d: number }
function cleanSnap(v: unknown): Snap | null {
  if (!Array.isArray(v) || v.length !== 12 || !v.every(num)) return null;
  const [t, x, y, z, a, b, c, w, speed, steer, flags, d] = v as number[], n = Math.hypot(a, b, c, w);
  if (Math.abs(x) > 1500 || Math.abs(z) > 1500 || Math.abs(y) > 60 || n < 0.5 || Math.abs(speed) > 150 || Math.abs(d) > 1e5) return null;
  return { t, p: { x, y, z }, q: { x: a / n, y: b / n, z: c / n, w: w / n }, speed, steer: Math.max(-1, Math.min(1, steer)), flags, d };
}
const DELAY = 110; // ms behind the newest report, so there is nearly always a pair to glide between

/** Smooths a stream of reports into a position for any moment. */
export class Glide {
  private buf: Snap[] = []; private offset = Infinity;
  push(s: Snap, now: number) {
    const last = this.buf[this.buf.length - 1]; if (last && s.t <= last.t) return;
    this.offset = this.offset === Infinity ? now - s.t : Math.min(this.offset + 0.4, now - s.t); // tracks the fastest delivery, drifting up slowly
    this.buf.push(s); if (this.buf.length > 40) this.buf.shift();
  }
  get newest() { return this.buf[this.buf.length - 1] ?? null; }
  at(now: number) {
    if (!this.buf.length) return null;
    const t = now - this.offset - DELAY, B = this.buf; let i = B.length - 1;
    while (i > 0 && B[i].t > t) i--;
    const a = B[i], b = B[i + 1];
    if (!b) { // nothing newer yet: carry on in a straight line for a moment
      const k = Math.min(0.25, Math.max(0, (t - a.t) / 1000)), q = a.q, fx = 2 * (q.x * q.z + q.w * q.y), fz = 1 - 2 * (q.x * q.x + q.y * q.y);
      return { p: { x: a.p.x + fx * a.speed * k, y: a.p.y, z: a.p.z + fz * a.speed * k }, q: a.q, s: a };
    }
    if (Math.hypot(b.p.x - a.p.x, b.p.z - a.p.z) > 25) return { p: b.p, q: b.q, s: b }; // a reset: jump, do not slide across the map
    const k = Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))), dot = a.q.x * b.q.x + a.q.y * b.q.y + a.q.z * b.q.z + a.q.w * b.q.w < 0 ? -1 : 1, m = (x: number, y: number) => x + (y - x) * k;
    const q = { x: m(a.q.x, b.q.x * dot), y: m(a.q.y, b.q.y * dot), z: m(a.q.z, b.q.z * dot), w: m(a.q.w, b.q.w * dot) }, n = Math.hypot(q.x, q.y, q.z, q.w);
    return { p: { x: m(a.p.x, b.p.x), y: m(a.p.y, b.p.y), z: m(a.p.z, b.p.z) }, q: { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n }, s: { ...a, speed: m(a.speed, b.speed), d: m(a.d, b.d) } };
  }
}

class Online {
  private link: Link | null = null; private joined = 0; private go: Go | null = null; private loaded = ''; private goAt = 0;
  private cars = new Map<string, Glide>(); private clock = 0; private sinceSend = 0; private config: Config | null = null; private attempt = 0; private sentFinish = false;

  /** The live room, or null where the page is not being served as an artifact to a signed-in viewer. */
  private api(): Promise<RoomApi | null> {
    const c = (window as unknown as { claude?: { use(n: string): Promise<RoomApi | null> } }).claude;
    return c?.use ? c.use('room').catch(() => null) : Promise.resolve(null);
  }

  async join(code: string, name: string) {
    this.leave();
    const s = useGame.getState(), attempt = ++this.attempt;
    this.config = { city: s.city, time: s.time, weather: s.weather, circuit: s.circuit, laps: s.laps };
    s.set({ name, lobby: { code, status: 'connecting', error: '', seats: [], config: this.config, linked: true, racing: false } });
    const fail = (error: string) => { if (attempt === this.attempt) { this.link?.leave(); this.link = null; this.patch({ status: 'failed', error }); } };
    const api = await this.api();
    if (attempt !== this.attempt) return;
    if (!api) return fail('Rooms need the game open on its Claude page, with both of you signed in and the page shared with your friend.');
    try {
      const room = await api.join(code.toLowerCase());
      if (attempt !== this.attempt) { void room.leave().catch(() => {}); return; }
      this.joined = Date.now(); let cut = 0;
      this.link = {
        peers: () => room.peers().filter((p) => p.kind === 'viewer').map((p) => ({ id: p.peer, me: p.sameTab, data: p.presence })),
        send: (p) => void room.presence(p).catch(() => {}), leave: () => void room.leave().catch(() => {}), connected: () => room.connected(),
      };
      room.onConnection((on) => { clearTimeout(cut); if (on) this.patch({ linked: true }); else cut = window.setTimeout(() => this.patch({ linked: false }), 2000); });
      room.onPeers(() => attempt === this.attempt && this.refresh(), () => fail('The connection to the room ended. Join again with the same code.'));
      this.link.send({ j: this.joined, n: name, r: false, cfg: this.config });
      this.patch({ status: 'open' }); this.refresh();
    } catch (e) {
      const c = (e as { code?: string })?.code;
      fail(c === 'not_permitted' || c === 'not_granted' ? 'This account cannot use rooms on this page. Ask for the page to be shared with you directly.' : 'The room did not answer. Check your connection and try again.');
    }
  }
  private patch(p: Partial<LobbyState>) { const { lobby, set } = useGame.getState(); if (lobby) set({ lobby: { ...lobby, ...p } }); }

  leave() {
    this.attempt++; this.link?.leave(); this.link = null; this.go = null; this.loaded = ''; this.cars.clear();
    if (useGame.getState().lobby) useGame.getState().set({ lobby: null });
  }

  /** Seats in order of arrival. The first is the host; when they go, the next one is. */
  private seats() { return (this.link?.peers() ?? []).filter((p) => num(p.data.j)).sort((a, b) => (a.data.j as number) - (b.data.j as number) || (a.id < b.id ? -1 : 1)); }

  private refresh() {
    if (!this.link) return;
    const all = this.seats(), seats = all.slice(0, MAX_SEATS), me = all.findIndex((p) => p.me), host = seats[0], lobby = useGame.getState().lobby;
    if (!lobby) return;
    if (me >= MAX_SEATS) { this.link.leave(); this.link = null; this.patch({ status: 'full', error: `That room already has ${MAX_SEATS} drivers.` }); return; }
    const config = host?.me ? this.config! : cleanConfig(host?.data.cfg) ?? lobby.config; if (!host?.me) this.config = config;
    const view = seats.map((p) => ({ id: p.id, name: cleanName(p.data.n), me: p.me, host: p === host, ready: p === host || p.data.r === true }));
    // Car reports arrive many times a second; only touch the interface when the lobby itself changed.
    if (JSON.stringify([view, config]) !== JSON.stringify([lobby.seats, lobby.config])) this.patch({ seats: view, config });

    const now = performance.now();
    for (const p of all) if (!p.me) { const s = cleanSnap(p.data.s); if (s && p.data.in === this.go?.id) { let t = this.cars.get(p.id); if (!t) this.cars.set(p.id, (t = new Glide())); t.push(s, now); } }

    const go = cleanGo(host?.data.go);
    if (go && go.id !== this.go?.id && !this.link.peers().some((p) => p.me && p.data.done === go.id)) {
      const mine = seats.find((p) => p.me), slot = mine ? go.grid.indexOf(mine.id) : -1;
      if (slot >= 0) this.begin(go, slot, seats);
    }
  }

  setConfig(p: Partial<Config>) { this.config = cleanConfig({ ...this.config!, ...p }) ?? this.config; this.link?.send({ cfg: this.config }); this.patch({ config: this.config! }); }
  setReady(r: boolean) { this.link?.send({ r }); }

  start() { // host only
    const seats = this.seats().slice(0, MAX_SEATS);
    if (!seats[0]?.me || seats.length < 2 || !seats.slice(1).every((p) => p.data.r === true)) return;
    const go: Go = { id: `${seats[0].id.slice(0, 16)}-${Date.now().toString(36)}`, grid: seats.map((p) => p.id), config: this.config! };
    this.link!.send({ go }); this.refresh();
  }

  private begin(go: Go, slot: number, seats: Peer[]) {
    this.go = go; this.loaded = ''; this.goAt = performance.now(); this.cars.clear(); this.sentFinish = false; this.clock = performance.now();
    this.link!.send({ in: go.id, up: null, green: null, s: null, f: null, r: false });
    this.patch({ racing: true });
    const name = (id: string) => cleanName(seats.find((p) => p.id === id)?.data.n);
    launchOnline({ ...go.config, slot, you: name(go.grid[slot]), field: go.grid.filter((_, i) => i !== slot).map((id) => ({ id, name: name(id), remote: true })) });
  }
  /** Back in the lobby after a race, ready for a rematch. */
  finishRace() { if (this.go) this.link?.send({ done: this.go.id, in: null, s: null, f: null, go: null, up: null, green: null, r: false }); this.patch({ racing: false }); this.go = null; this.cars.clear(); }

  /** Before the physics: hold for everyone, then feed in the other cars. */
  beforeFrame(sim: Simulation, dt: number) {
    const go = this.go, race = sim.race!, now = performance.now();
    if (!go || !this.link) { race.hold = false; for (const o of sim.others) o.entrant.gone = true; return; } // the room is gone: finish alone
    this.clock += dt * 1000; if (Math.abs(now - this.clock) > 200) this.clock = now; else this.clock += (now - this.clock) * 0.1;
    if (this.loaded !== go.id) { this.loaded = go.id; this.goAt = now; this.link.send({ up: go.id }); }
    const peers = this.link.peers(), here = go.grid.map((id) => peers.find((p) => p.id === id)).filter((p): p is Peer => !!p);
    if (race.hold) {
      // The first driver still here gives the green once everyone has the city built, or after 25 seconds regardless.
      if (here[0]?.me && (here.every((p) => p.me || p.data.up === go.id) || now - this.goAt > 25000)) this.link.send({ green: go.id });
      if (here.some((p) => p.data.green === go.id)) race.hold = false;
    }
    for (const o of sim.others) {
      const e = o.entrant, p = peers.find((x) => x.id === e.id);
      if (!p || (p.data.in !== go.id && race.clock > 0)) { if (this.link.connected() && !e.gone && e.time === null && race.clock > 0) e.gone = true; continue; }
      e.gone = false;
      const f = p.data.f; if (e.time === null && num(f) && f > 5 && f < 3600) e.time = f;
      const s = this.cars.get(e.id)?.newest; if (s) e.tracker.adopt(s.d);
    }
    sim.remotePose = (e: Entrant, step) => {
      const at = this.cars.get(e.id)?.at(this.clock); if (!at) return null;
      e.car.puppet(at.s.speed, at.s.steer, at.s.flags, step);
      return at;
    };
  }

  /** After it: report our own car, 20 times a second. */
  afterFrame(sim: Simulation, dt: number) {
    if (!this.link || !this.go) return;
    const race = sim.race; if (!race) return;
    if (race.you.time !== null && !this.sentFinish) { this.sentFinish = true; this.link.send({ f: Math.round(race.you.time * 1000) / 1000 }); }
    if ((this.sinceSend += dt) < 0.05) return;
    this.sinceSend = 0;
    const c = sim.car, p = c.body.translation(), q = c.body.rotation(), r = (v: number, k = 1000) => Math.round(v * k) / k;
    this.link.send({ s: [Math.round(performance.now()), r(p.x), r(p.y), r(p.z), r(q.x, 1e4), r(q.y, 1e4), r(q.z, 1e4), r(q.w, 1e4), r(c.speed, 100), r(c.steerAngle), (c.braking ? 1 : 0) | (c.boosting ? 2 : 0), r(race.you.tracker.distance, 10)] });
  }
}
export const online = new Online();
export const newCode = () => `RACE-${String(1000 + (crypto.getRandomValues(new Uint16Array(1))[0] % 9000))}`;
/** Accepts "race 4821", "4821" or "RACE-4821". */
export const parseCode = (s: string) => { const m = s.toUpperCase().match(/^\s*(?:RACE)?[\s-]*(\d{4})\s*$/); return m ? `RACE-${m[1]}` : null; };
