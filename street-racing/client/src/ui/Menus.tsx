import { useState, type ReactNode } from 'react';
import { audio } from '../audio/audio';
import { commentary } from '../audio/commentary';
import { TOUR, cityName, freeDrive, quit, race, tourRound } from '../game/session';
import { canBuzz } from '../input/haptics';
import { MAX_SEATS, newCode, online, parseCode, type Config } from '../net/online';
import { TIMES, WEATHERS } from '../render/environment';
import { CITIES, type CityId } from '../sim/city';
import type { Difficulty } from '../sim/driver';
import { enableTilt } from '../input/controls';
import type { QualityName } from '../render/quality';
import { useGame, type Steering } from '../store';

function Choice<T extends string>({ label, value, options, onChange, note }: { label: string; value: T; options: [T, string][]; onChange(v: T): void; note?: string }) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="seg">{options.map(([v, t]) => <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>{t}</button>)}</div>
      {note && <p className="note" role="status">{note}</p>}
    </fieldset>
  );
}

const PAINTS: [string, string][] = [['#23272d', 'Graphite'], ['#8d949b', 'Mercury'], ['#a8100c', 'Ember'], ['#a87408', 'Sodium'], ['#0b4a5e', 'Tideline'], ['#c9cac5', 'Chalk'], ['#0b0c0e', 'Midnight']];

const GLOWS: [string, string][] = [['off', 'No glow'], ['#1f6bff', 'Blue'], ['#8a2bff', 'Violet'], ['#ff2a4d', 'Red'], ['#ff6a14', 'Orange'], ['#12d18e', 'Green']];

function Settings({ back }: { back(): void }) {
  const s = useGame();
  const [note, setNote] = useState(''), buzzes = canBuzz();
  const steer = async (v: Steering) => {
    setNote('');
    if (v !== 'tilt') return s.set({ steering: v });
    if (await enableTilt()) s.set({ steering: 'tilt' });
    else setNote('No motion data from this device, or access was declined. Steering is unchanged.');
  };
  return (
    <section className="sheet scrolls">
      <h2>Settings</h2>
      <Choice label="Driving" value={s.help} options={[['easy', 'Easy'], ['off', 'Full control']]} onChange={(help) => s.set({ help })} note={s.help === 'easy' ? 'Helps you steer round corners and brake in time. One tap of nitro gives a full burst.' : 'No help with steering or braking.'} />
      <fieldset><legend><label htmlFor="vol">Engine and effects</label></legend>
        <div className="slide"><input id="vol" type="range" min="0" max="1" step="0.05" value={s.volume} onChange={(e) => s.set({ volume: +e.target.value })} /><output>{Math.round(s.volume * 100)}%</output></div></fieldset>
      <fieldset><legend><label htmlFor="mus">Music</label></legend>
        <div className="slide"><input id="mus" type="range" min="0" max="1" step="0.05" value={s.music} onChange={(e) => s.set({ music: +e.target.value })} /><output>{Math.round(s.music * 100)}%</output></div></fieldset>
      <Choice label="Commentary" value={s.voice} options={[['off', 'Off'], ['race', 'Race calls'], ['all', 'Race and turns']]} onChange={(voice) => s.set({ voice })} />
      <Choice label="Road arrows" value={s.arrows ? 'on' : 'off'} options={[['on', 'On'], ['off', 'Off']]} onChange={(v) => s.set({ arrows: v === 'on' })} />
      {buzzes.device || buzzes.pad ? <Choice label="Vibration" value={s.vibrate ? 'on' : 'off'} options={[['on', 'On'], ['off', 'Off']]} onChange={(v) => s.set({ vibrate: v === 'on' })} />
        : <p>Vibration needs a phone that supports it in the browser, or a connected controller. Neither is available here.</p>}
      <Choice<QualityName> label="Graphics" value={s.quality} options={[['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} onChange={(quality) => s.set({ quality })} />
      <fieldset><legend>Paint</legend><div className="paints">{PAINTS.map(([c, n]) => <button key={c} aria-label={n} aria-pressed={c === s.paint} style={{ background: c }} onClick={() => s.set({ paint: c })} />)}</div></fieldset>
      <Choice label="Livery" value={s.livery ? 'on' : 'off'} options={[['on', 'Shards'], ['off', 'Plain']]} onChange={(v) => s.set({ livery: v === 'on' })} />
      <fieldset><legend>Underglow</legend><div className="paints">{GLOWS.map(([c, n]) => <button key={c} aria-label={n} aria-pressed={c === s.glow} style={{ background: c === 'off' ? '#0a0e15' : c }} onClick={() => s.set({ glow: c })}>{c === 'off' ? 'Off' : ''}</button>)}</div></fieldset>
      <Choice<Steering> label="Touch steering" value={s.steering} options={[['buttons', 'Buttons'], ['wheel', 'Wheel'], ['tilt', 'Tilt']]} onChange={steer} note={note} />
      <fieldset><legend><label htmlFor="sens">Touch steering sensitivity</label></legend>
        <div className="slide"><input id="sens" type="range" min="0.5" max="1.5" step="0.05" value={s.sensitivity} onChange={(e) => s.set({ sensitivity: +e.target.value })} /><output>{Math.round(s.sensitivity * 100)}%</output></div></fieldset>
      <Choice label="Speed" value={s.units} options={[['km/h', 'km/h'], ['mph', 'mph']]} onChange={(units) => s.set({ units })} />
      <Choice label="Frame rate counter" value={s.showFps ? 'on' : 'off'} options={[['off', 'Off'], ['on', 'On']]} onChange={(v) => s.set({ showFps: v === 'on' })} />
      <button className="go small" onClick={back}>Done</button>
    </section>
  );
}

const KEYS = [['W or ↑', 'Accelerate'], ['S or ↓', 'Brake, then reverse'], ['A D or ← →', 'Steer'], ['Space', 'Handbrake'], ['Shift or N', 'Nitro boost'], ['C', 'Change camera'], ['R', 'Reset to the road'], ['Esc', 'Pause']];
function Controls({ back }: { back(): void }) {
  return (
    <section className="sheet scrolls">
      <h2>Controls</h2>
      <dl>{KEYS.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p>Nitro: press for a big push. In Easy driving one tap gives a full burst. The blue arc round the speedometer is the tank, which refills by itself, faster when you drift.</p>
      <p>To drift, turn in with a tap of the handbrake and keep the throttle down. Steer into the bend for more angle, away for less, and lift off to finish. Link slides to raise the multiplier; hitting something loses the chain. Drifting and speed refill the nitro.</p>
      <p>In a race, the sign at the top says which way the next corner goes and how far off it is. Arrows on the road follow the racing line: teal is flat out, amber is lift, red is brake.</p>
      <p>On iPhone and iPad, steer with your left thumb and work the pedals with your right. Choose buttons, a wheel or tilt in Settings.</p>
      <p>Game controllers work too: triggers for the pedals, A or Cross for the handbrake, B or Circle for nitro.</p>
      <button className="go small" onClick={back}>Done</button>
    </section>
  );
}

/** A circuit's shape, drawn from its street corners. North (+Z) is up and east is right. */
function Shape({ city, circuit }: { city: CityId; circuit: number }) {
  const c = CITIES[city], H = c.ring.half, n = c.circuits[circuit].nodes.map(([x, z]) => [-c.linesX[x], -c.linesZ[z]]), e = c.linesX.length - 1;
  const cut = n.map(([x, y], i) => { // trim each corner, more on the ring
    const [ix, iz] = c.circuits[circuit].nodes[i], r = (ix === 0 || ix === e) && (iz === 0 || iz === e) ? c.ring.radius : 28;
    const to = ([a, b]: number[]) => { const d = Math.hypot(a - x, b - y); return `${x + ((a - x) / d) * r} ${y + ((b - y) / d) * r}`; };
    return [to(n[(i + n.length - 1) % n.length]), `${x} ${y}`, to(n[(i + 1) % n.length])];
  });
  return <svg className="shape" viewBox={`${-H - 50} ${-H - 50} ${2 * H + 100} ${2 * H + 100}`} aria-hidden><path d={cut.map(([a, m, b], i) => `${i ? 'L' : 'M'}${a}Q${m} ${b}`).join('') + 'Z'} /></svg>;
}

type Place = Pick<Config, 'city' | 'time' | 'weather' | 'circuit' | 'laps'>;
const LAPS: [string, string][] = [['1', '1'], ['2', '2'], ['3', '3'], ['5', '5']];
function PlacePicker({ value, onChange, racing }: { value: Place; onChange(p: Partial<Place>): void; racing: boolean }) {
  const c = CITIES[value.city];
  return <>
    <Choice<CityId> label="City" value={value.city} options={(Object.keys(CITIES) as CityId[]).map((k) => [k, CITIES[k].name])} onChange={(city) => onChange({ city, circuit: 0 })} note={c.blurb} />
    {racing && <div className="course"><Choice label="Circuit" value={String(value.circuit)} options={c.circuits.map((x, i) => [String(i), x.name])} onChange={(v) => onChange({ circuit: +v })} /><Shape city={value.city} circuit={value.circuit} /></div>}
    <Choice label="Sky" value={value.time} options={TIMES} onChange={(time) => onChange({ time })} />
    <Choice label="Weather" value={value.weather} options={WEATHERS} onChange={(weather) => onChange({ weather })} note={value.weather === 'snow' ? 'Less grip: brake much earlier.' : value.weather === 'rain' ? 'A little less grip.' : undefined} />
    {racing && <Choice label="Laps" value={String(value.laps)} options={LAPS} onChange={(v) => onChange({ laps: +v })} />}
  </>;
}
const LEVELS: [Difficulty, string][] = [['rookie', 'Rookie'], ['pro', 'Pro'], ['legend', 'Legend']];

function Sheet({ title, go, onGo, back, children, disabled, out = 'Back' }: { title: string; out?: string; go?: string; onGo?(): void; back(): void; children: ReactNode; disabled?: boolean }) {
  return <section className="sheet scrolls"><h2>{title}</h2>{children}<div className="foot">{go && <button className="go small" disabled={disabled} onClick={onGo}>{go}</button>}<button className="plain" onClick={back}>{out}</button></div></section>;
}

function Friends({ back }: { back(): void }) {
  const { lobby, name, set } = useGame();
  const [who, setWho] = useState(name), [code, setCode] = useState(''), [note, setNote] = useState('');
  const leave = () => online.leave();
  if (!lobby || lobby.status !== 'open') {
    const enter = (c: string | null) => { if (!who.trim()) return setNote('Type a driver name first.'); if (!c) return setNote('A code looks like RACE-4821.'); setNote(''); void online.join(c, who.trim().slice(0, 14)); };
    const busy = lobby?.status === 'connecting';
    return (
      <Sheet title="Race friends" back={() => { leave(); back(); }}>
        <p>One of you creates a room and reads out the code. The other types it in. Up to {MAX_SEATS} drivers.</p>
        <label className="field">Driver name<input value={who} maxLength={14} autoComplete="off" onChange={(e) => setWho(e.target.value)} onBlur={() => set({ name: who.trim() })} /></label>
        <button className="go small" disabled={busy} onClick={() => enter(newCode())}>Create a room</button>
        <form className="field" onSubmit={(e) => { e.preventDefault(); enter(parseCode(code)); }}><label htmlFor="code">Room code</label>
          <span className="row"><input id="code" value={code} placeholder="RACE-4821" autoCapitalize="characters" autoComplete="off" onChange={(e) => setCode(e.target.value)} /><button className="join" disabled={busy}>Join</button></span></form>
        <p className="note" role="status">{busy ? `Connecting to ${lobby.code}. This can take a few seconds.` : note || lobby?.error}</p>
      </Sheet>
    );
  }
  const me = lobby.seats.find((s) => s.me), others = lobby.seats.filter((s) => !s.host), host = !!me?.host, all = others.length > 0 && others.every((s) => s.ready), c = lobby.config;
  return (
    <Sheet title={lobby.code} back={leave} out="Leave room" go={host ? 'Start race' : me?.ready ? 'Not ready' : 'Ready'} disabled={host && !all} onGo={() => (host ? online.start() : online.setReady(!me?.ready))}>
      <ul className="seats">{lobby.seats.map((s) => <li key={s.id}><b>{s.name}{s.me ? ' (you)' : ''}</b><span className={s.ready ? 'ok' : ''}>{s.host ? 'Host' : s.ready ? 'Ready' : 'Not ready'}</span></li>)}</ul>
      {!lobby.linked && <p className="note" role="status">Connection lost. Trying to get back in.</p>}
      {host ? <>
        <p role="status">{!others.length ? `Waiting for a friend. Give them the code ${lobby.code}.` : all ? 'Everyone is ready.' : 'Waiting for everyone to be ready.'}</p>
        <PlacePicker value={c} racing onChange={(p) => online.setConfig(p)} />
      </> : <>
        <p>{cityName(c.city)}, {CITIES[c.city].circuits[c.circuit].name}. {c.laps} {c.laps === 1 ? 'lap' : 'laps'}. {TIMES.find(([t]) => t === c.time)![1]}, {WEATHERS.find(([t]) => t === c.weather)![1].toLowerCase()}.</p>
        <p role="status">{me?.ready ? 'Waiting for the host to start.' : 'Tell the host when you are ready.'}</p>
      </>}
    </Sheet>
  );
}

export function Menu() {
  const s = useGame(), { phase, set, page, setup } = s;
  const paused = phase === 'paused', net = setup?.mode === 'online';
  const [sub, setSub] = useState<'settings' | 'controls' | null>(null);
  const at = paused ? sub ?? 'root' : page, go = (p: typeof page) => (paused ? setSub(p === 'settings' || p === 'controls' ? p : null) : set({ page: p })), root = () => go('root');
  const full = document.fullscreenEnabled && !document.fullscreenElement;
  if (at !== 'root') return (
    <div className={paused ? 'menu paused' : 'menu'}>
      {at === 'settings' && <Settings back={root} />}
      {at === 'controls' && <Controls back={root} />}
      {at === 'friends' && <Friends back={root} />}
      {at === 'free' && <Sheet title="Free drive" go="Drive" onGo={freeDrive} back={root}><PlacePicker value={s} racing={false} onChange={set} /></Sheet>}
      {at === 'race' && <Sheet title="Race the computer" go="Start race" onGo={race} back={root}><PlacePicker value={s} racing onChange={set} /><Choice<Difficulty> label="Rivals" value={s.difficulty} options={LEVELS} onChange={(difficulty) => set({ difficulty })} /></Sheet>}
      {at === 'tour' && <Sheet title="Tournament" go="Start round 1" onGo={() => tourRound(0)} back={root}>
        <p>Three cities, one champion. Points for every finish; the most after round three wins.</p>
        <ol className="rounds">{TOUR.map((r) => <li key={r.city}><b>{cityName(r.city)}</b>{CITIES[r.city].circuits[r.circuit].name}, {TIMES.find(([t]) => t === r.time)![1].toLowerCase()}{r.weather !== 'clear' ? `, ${r.weather}` : ''}<Shape city={r.city} circuit={r.circuit} /></li>)}</ol>
        <Choice label="Laps per round" value={String(s.laps)} options={LAPS} onChange={(v) => set({ laps: +v })} />
        <Choice<Difficulty> label="Rivals" value={s.difficulty} options={LEVELS} onChange={(difficulty) => set({ difficulty })} />
      </Sheet>}
    </div>
  );
  const restart = () => (setup?.mode === 'tour' ? tourRound(s.tour!.round) : race());
  const out = () => { audio.setMode('menu'); commentary.stop(); if (net) { online.leave(); } quit(); };
  return (
    <div className={paused ? 'menu paused' : 'menu'}>
      {paused ? <h2 className="big">Paused</h2> : <h1>Apex<br />Nocturne</h1>}
      <nav>
        {paused ? <>
          <button className="go" autoFocus onClick={() => set({ phase: 'driving' })}>Resume</button>
          {setup && !net && <button onClick={restart}>Restart race</button>}
        </> : <>
          <button className="go" autoFocus onClick={() => go('race')}>Race the computer</button>
          <button onClick={() => go('tour')}>Tournament</button>
          <button onClick={() => go('friends')}>Race friends</button>
          <button onClick={() => go('free')}>Free drive</button>
        </>}
        <button onClick={() => go('settings')}>Settings</button>
        <button onClick={() => go('controls')}>Controls</button>
        {full && <button onClick={() => document.documentElement.requestFullscreen().catch(() => {})}>Full screen</button>}
        {paused && <button onClick={out}>{net ? 'Leave race and room' : 'Main menu'}</button>}
      </nav>
      {paused && net && <p className="live">Your friends are still racing.</p>}
    </div>
  );
}
