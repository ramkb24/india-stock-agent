import { useEffect, useMemo, useRef } from 'react';
import { current } from './GameCanvas';
import { useGame } from '../store';

/** The lap from above: circuit, start line, next corner and every car. In free drive it shows the streets. */
export function MiniMap() {
  const quality = useGame((s) => s.quality), setup = useGame((s) => s.setup);
  const you = useRef<SVGGElement>(null), dots = useRef<(SVGCircleElement | null)[]>([]), turn = useRef<SVGCircleElement>(null);
  const map = useMemo(() => {
    const sim = current.game?.sim; if (!sim) return null;
    const xy = (x: number, z: number) => `${(-x).toFixed(0)} ${(-z).toFixed(0)}`, race = sim.race, H = sim.city.ring.half, R = sim.city.ring.radius;
    const streets = sim.city.roads.map((r) => (r.axis === 'x' ? `M${xy(r.from, r.at)}L${xy(r.to, r.at)}` : `M${xy(r.at, r.from)}L${xy(r.at, r.to)}`)).join('');
    if (!race) return { streets, ring: true, H, R, path: '', start: '', box: [-H - 40, -H - 40, 2 * H + 80, 2 * H + 80], others: [] as { id: string }[] };
    const P = race.track.points, xs = P.map((p) => -p.x), ys = P.map((p) => -p.z), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), size = Math.max(x1 - x0, y1 - y0) * 1.16;
    const s = race.track.at(0), c = Math.cos(s.yaw) * size * 0.045, d = Math.sin(s.yaw) * size * 0.045;
    return { streets: '', ring: false, H, R, path: P.filter((_, i) => i % 3 === 0).map((p, i) => `${i ? 'L' : 'M'}${xy(p.x, p.z)}`).join('') + 'Z', start: `M${xy(s.x - c, s.z + d)}L${xy(s.x + c, s.z - d)}`,
      box: [(x0 + x1 - size) / 2, (y0 + y1 - size) / 2, size, size], others: sim.others.map((o) => ({ id: o.entrant.id })) };
  }, [quality, setup]);
  useEffect(() => {
    let id = 0;
    const tick = () => {
      id = requestAnimationFrame(tick);
      const sim = current.game?.sim; if (!sim || !map) return;
      const p = sim.curr.p; you.current?.setAttribute('transform', `translate(${-p.x} ${-p.z}) rotate(${(-sim.car.yaw * 180) / Math.PI})`);
      sim.others.forEach((o, i) => { const e = dots.current[i]; if (!e) return; e.setAttribute('cx', String(-o.curr.p.x)); e.setAttribute('cy', String(-o.curr.p.z)); e.style.display = o.entrant.gone ? 'none' : ''; });
      if (sim.race && turn.current) { const t = sim.race.track.nextTurn(sim.race.you.tracker.s).turn, a = sim.race.track.at((t.s + t.end) / 2); turn.current.setAttribute('cx', String(-a.x)); turn.current.setAttribute('cy', String(-a.z)); }
    };
    tick(); return () => cancelAnimationFrame(id);
  }, [map]);
  if (!map) return null;
  const u = map.box[2] / 100;
  return (
    <svg className="map" viewBox={map.box.join(' ')} role="img" aria-label={map.path ? 'Lap map' : 'City map'}>
      {map.ring && <><path className="street" d={map.streets} strokeWidth={u * 1.3} /><rect className="street" x={-map.H} y={-map.H} width={2 * map.H} height={2 * map.H} rx={map.R} strokeWidth={u * 2.2} /></>}
      {map.path && <><path className="edge" d={map.path} strokeWidth={u * 7} /><path className="lane" d={map.path} strokeWidth={u * 3.6} /><path className="line" d={map.start} strokeWidth={u * 2.4} /><circle ref={turn} className="next" r={u * 4.4} strokeWidth={u * 1.8} /></>}
      {map.others.map((o, i) => <circle key={o.id} ref={(e) => { dots.current[i] = e; }} className="car" r={u * 3} strokeWidth={u * 0.9} />)}
      <g ref={you}><path className="you" d={`M0 ${-u * 6.4}L${u * 4.2} ${u * 4.4}L0 ${u * 2}L${-u * 4.2} ${u * 4.4}Z`} strokeWidth={u * 1.1} /></g>
    </svg>
  );
}
