import { useState } from 'react';
import { enableTilt } from '../input/controls';
import type { QualityName } from '../render/quality';
import { useGame, type Steering } from '../store';
import { current } from './GameCanvas';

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

function Settings({ back }: { back(): void }) {
  const s = useGame();
  const [note, setNote] = useState('');
  const steer = async (v: Steering) => {
    setNote('');
    if (v !== 'tilt') return s.set({ steering: v });
    if (await enableTilt()) s.set({ steering: 'tilt' });
    else setNote('No motion data from this device, or access was declined. Steering is unchanged.');
  };
  return (
    <section className="sheet scrolls">
      <h2>Settings</h2>
      <fieldset><legend><label htmlFor="vol">Sound volume</label></legend>
        <div className="slide"><input id="vol" type="range" min="0" max="1" step="0.05" value={s.volume} onChange={(e) => s.set({ volume: +e.target.value })} /><output>{Math.round(s.volume * 100)}%</output></div></fieldset>
      <Choice<QualityName> label="Graphics" value={s.quality} options={[['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]} onChange={(quality) => s.set({ quality })} />
      <fieldset><legend>Paint</legend><div className="paints">{PAINTS.map(([c, n]) => <button key={c} aria-label={n} aria-pressed={c === s.paint} style={{ background: c }} onClick={() => s.set({ paint: c })} />)}</div></fieldset>
      <Choice label="Livery" value={s.livery ? 'on' : 'off'} options={[['on', 'Shards'], ['off', 'Plain']]} onChange={(v) => s.set({ livery: v === 'on' })} />
      <Choice<Steering> label="Touch steering" value={s.steering} options={[['buttons', 'Buttons'], ['wheel', 'Wheel'], ['tilt', 'Tilt']]} onChange={steer} note={note} />
      <fieldset><legend><label htmlFor="sens">Touch steering sensitivity</label></legend>
        <div className="slide"><input id="sens" type="range" min="0.5" max="1.5" step="0.05" value={s.sensitivity} onChange={(e) => s.set({ sensitivity: +e.target.value })} /><output>{Math.round(s.sensitivity * 100)}%</output></div></fieldset>
      <Choice label="Speed" value={s.units} options={[['km/h', 'km/h'], ['mph', 'mph']]} onChange={(units) => s.set({ units })} />
      <Choice label="Frame rate counter" value={s.showFps ? 'on' : 'off'} options={[['off', 'Off'], ['on', 'On']]} onChange={(v) => s.set({ showFps: v === 'on' })} />
      <button className="go small" onClick={back}>Done</button>
    </section>
  );
}

const KEYS = [['W or ↑', 'Accelerate'], ['S or ↓', 'Brake, then reverse'], ['A D or ← →', 'Steer'], ['Space', 'Handbrake'], ['Shift', 'Nitro'], ['C', 'Change camera'], ['R', 'Reset to the road'], ['Esc', 'Pause']];
function Controls({ back }: { back(): void }) {
  return (
    <section className="sheet scrolls">
      <h2>Controls</h2>
      <dl>{KEYS.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p>To drift, turn in with a tap of the handbrake and keep the throttle down. Steer into the bend for more angle, away for less, and lift off to finish. Link slides to raise the multiplier; hitting something loses the chain. Drifting and speed refill the nitro.</p>
      <p>On iPhone and iPad, steer with your left thumb and work the pedals with your right. Choose buttons, a wheel or tilt in Settings.</p>
      <p>Game controllers work too: triggers for the pedals, A or Cross for the handbrake, B or Circle for nitro.</p>
      <button className="go small" onClick={back}>Done</button>
    </section>
  );
}

export function Menu() {
  const { phase, set } = useGame();
  const [page, setPage] = useState<'root' | 'settings' | 'controls'>('root');
  const paused = phase === 'paused';
  const full = document.fullscreenEnabled && !document.fullscreenElement;
  if (page === 'settings') return <div className="menu"><Settings back={() => setPage('root')} /></div>;
  if (page === 'controls') return <div className="menu"><Controls back={() => setPage('root')} /></div>;
  return (
    <div className={paused ? 'menu paused' : 'menu'}>
      {paused ? <h2 className="big">Paused</h2> : <h1>Apex<br />Nocturne</h1>}
      <nav>
        <button className="go" autoFocus onClick={() => set({ phase: 'driving' })}>{paused ? 'Resume' : 'Drive the city'}</button>
        <button onClick={() => setPage('settings')}>Settings</button>
        <button onClick={() => setPage('controls')}>Controls</button>
        {full && <button onClick={() => document.documentElement.requestFullscreen().catch(() => {})}>Full screen</button>}
        {paused && <button onClick={() => { current.game?.toStart(); set({ phase: 'menu' }); }}>Main menu</button>}
      </nav>
    </div>
  );
}
