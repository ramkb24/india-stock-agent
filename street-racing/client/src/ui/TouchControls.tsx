import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { releaseAll, touch } from '../input/controls';
import { clamp } from '../sim/math';
import { useGame } from '../store';

type Held = 'left' | 'right' | 'throttle' | 'brake' | 'handbrake' | 'nitro';

function Hold({ name, label, className, children }: { name: Held; label: string; className: string; children: ReactNode }) {
  const ids = useRef(new Set<number>());
  const change = (e: PointerEvent<HTMLButtonElement>, on: boolean) => {
    e.preventDefault();
    if (on) { ids.current.add(e.pointerId); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* already released */ } }
    else ids.current.delete(e.pointerId);
    touch[name] = ids.current.size > 0;
    e.currentTarget.classList.toggle('on', touch[name]);
  };
  const up = (e: PointerEvent<HTMLButtonElement>) => change(e, false);
  return <button className={`pad ${className}`} aria-label={label} onPointerDown={(e) => change(e, true)} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up}>{children}</button>;
}

function Wheel() {
  const el = useRef<HTMLDivElement>(null), start = useRef<{ id: number; a: number } | null>(null), turn = useRef(0);
  const LOCK = 110;
  const angle = (e: PointerEvent) => { const b = el.current!.getBoundingClientRect(); return (Math.atan2(e.clientY - b.top - b.height / 2, e.clientX - b.left - b.width / 2) * 180) / Math.PI; };
  const apply = (d: number) => { turn.current = clamp(d, -LOCK, LOCK); touch.wheel = turn.current / LOCK; el.current!.style.setProperty('--turn', `${turn.current}deg`); };
  const end = (e: PointerEvent) => { if (start.current?.id === e.pointerId) { start.current = null; el.current!.classList.remove('held'); apply(0); } };
  return (
    <div ref={el} className="wheel" role="slider" aria-label="Steering wheel" aria-valuemin={-100} aria-valuemax={100} aria-valuenow={0}
      onPointerDown={(e) => { if (start.current) return; e.preventDefault(); start.current = { id: e.pointerId, a: angle(e) }; el.current!.classList.add('held'); try { el.current!.setPointerCapture(e.pointerId); } catch { /* released */ } }}
      onPointerMove={(e) => {
        const s = start.current; if (!s || s.id !== e.pointerId) return;
        const a = angle(e); let d = a - s.a; if (d > 180) d -= 360; if (d < -180) d += 360;
        s.a = a; apply(turn.current + d);
      }}
      onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}>
      <svg viewBox="0 0 200 200"><circle cx="100" cy="100" r="84" /><path d="M22 92h52l12 26h28l12-26h52M100 118v62" /><path className="mark" d="M92 16.5a84 84 0 0 1 16 0" /></svg>
    </div>
  );
}

export function TouchControls() {
  const steering = useGame((s) => s.steering);
  useEffect(() => releaseAll, []);
  return (
    <div className="touchpads">
      <div className="steer">
        {steering === 'buttons' && <>
          <Hold name="left" label="Steer left" className="arrow"><svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" /></svg></Hold>
          <Hold name="right" label="Steer right" className="arrow"><svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7" /></svg></Hold>
        </>}
        {steering === 'wheel' && <Wheel />}
        {steering === 'tilt' && <p className="tilt">Tilt to steer</p>}
      </div>
      <div className="pedals">
        <div className="stack">
          <Hold name="nitro" label="Nitro" className="hb nos">Nitro</Hold>
          <Hold name="handbrake" label="Handbrake" className="hb">Hand<br />brake</Hold>
        </div>
        <Hold name="brake" label="Brake and reverse" className="brake">Brake</Hold>
        <Hold name="throttle" label="Accelerate" className="gas">Gas</Hold>
      </div>
    </div>
  );
}
