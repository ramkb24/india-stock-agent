import { useEffect, useRef } from 'react';
import { announce, telemetry } from '../render/game';
import { nextCamera, togglePause, actions } from '../input/controls';
import { useGame } from '../store';

const R = 86, SWEEP = 250, ARC = (Math.PI * R * SWEEP) / 180;
const polar = (r: number, f: number) => { const a = ((-215 + f * SWEEP) * Math.PI) / 180; return [100 + Math.cos(a) * r, 100 + Math.sin(a) * r]; };
const arc = (r: number, a: number, b: number) => {
  const [x0, y0] = polar(r, a), [x1, y1] = polar(r, b);
  return `M${x0} ${y0}A${r} ${r} 0 ${(b - a) * SWEEP > 180 ? 1 : 0} 1 ${x1} ${y1}`;
};
const MAX = 9000, NR = 98, NARC = (Math.PI * NR * SWEEP) / 180;

export function Hud() {
  const { units, showFps, touch } = useGame();
  const speed = useRef<HTMLSpanElement>(null), gear = useRef<HTMLSpanElement>(null), rev = useRef<SVGPathElement>(null);
  const tank = useRef<SVGPathElement>(null), drift = useRef<HTMLDivElement>(null), pts = useRef<HTMLSpanElement>(null), mult = useRef<HTMLSpanElement>(null), bar = useRef<HTMLElement>(null), call = useRef<HTMLParagraphElement>(null), total = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null), fps = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0, seen = announce.id;
    const tick = () => {
      id = requestAnimationFrame(tick);
      const t = telemetry;
      if (speed.current) speed.current.textContent = String(Math.round(t.speed * (units === 'mph' ? 2.23694 : 3.6)));
      if (gear.current) gear.current.textContent = t.gear < 0 ? 'R' : t.speed < 0.3 && t.rpm < 1100 ? 'N' : String(t.gear);
      rev.current?.setAttribute('stroke-dasharray', `${(ARC * Math.min(1, t.rpm / MAX)).toFixed(1)} 999`);
      box.current?.classList.toggle('hot', t.rpm > t.redline * 0.9);
      tank.current?.setAttribute('stroke-dasharray', `${(NARC * t.nitro).toFixed(1)} 999`);
      box.current?.classList.toggle('boost', t.boosting);
      const d = t.drift, show = d.points > 40;
      drift.current?.classList.toggle('show', show);
      if (show && pts.current && mult.current && bar.current) {
        pts.current.textContent = Math.round(d.points).toLocaleString('en'); mult.current.textContent = `x${d.multiplier}`;
        bar.current.style.transform = `scaleX(${d.window.toFixed(3)})`;
      }
      if (total.current) total.current.textContent = d.total ? `Drift ${d.total.toLocaleString('en')}` : '';
      if (seen !== announce.id && call.current) {
        seen = announce.id; call.current.textContent = announce.text; call.current.className = 'call';
        void call.current.offsetWidth; call.current.className = announce.good ? 'call go-up' : 'call go-up bad';
      }
      if (fps.current) fps.current.textContent = `${t.fps || '–'} fps, ${t.scale.toFixed(2)}x`;
    };
    tick();
    return () => cancelAnimationFrame(id);
  }, [units]);
  return (
    <div className={touch ? 'hud touch' : 'hud'}>
      <div className="tools">
        <button onClick={togglePause} aria-label="Pause"><svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14" /></svg></button>
        <button onClick={nextCamera} aria-label="Change camera"><svg viewBox="0 0 24 24"><path d="M3 8h4l2-3h6l2 3h4v11H3z" /><circle cx="12" cy="13" r="3.6" /></svg></button>
        <button onClick={() => actions.reset()} aria-label="Reset car to road"><svg viewBox="0 0 24 24"><path d="M5 12a7 7 0 1 0 2.3-5.2M5 4v4h4" /></svg></button>
      </div>
      {showFps && <span className="fps" ref={fps} />}
      <div className="drift" ref={drift}><span ref={pts} /><span className="x" ref={mult} /><i><b ref={bar} /></i></div>
      <p className="call" ref={call} role="status" />
      <span className="total" ref={total} />
      <div className="cluster" ref={box}>
        <svg viewBox="0 0 200 200" aria-hidden>
          <path className="tank" d={arc(NR, 0, 1)} /><path className="nitro" ref={tank} d={arc(NR, 0, 1)} />
          <path className="track" d={arc(R, 0, 1)} />
          <path className="red" d={arc(R, telemetry.redline / MAX, 1)} />
          <path className="rev" ref={rev} d={arc(R, 0, 1)} strokeDasharray="0 999" />
          {Array.from({ length: 10 }, (_, i) => { const [x0, y0] = polar(75, i / 9), [x1, y1] = polar(69, i / 9), [tx, ty] = polar(59, i / 9); return <g key={i}><path className="tick" d={`M${x0} ${y0}L${x1} ${y1}`} /><text x={tx} y={ty + 4}>{i}</text></g>; })}
        </svg>
        <span className="speed" ref={speed}>0</span>
        <span className="unit">{units}</span>
        <span className="gear" ref={gear}>N</span>
      </div>
    </div>
  );
}
