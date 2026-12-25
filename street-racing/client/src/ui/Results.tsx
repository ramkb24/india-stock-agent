import { useEffect, useState } from 'react';
import { TOUR, nextRound, quit, race as again, standings, tourRound } from '../game/session';
import { online } from '../net/online';
import { clockText } from '../render/game';
import { POINTS } from '../sim/race';
import { useGame } from '../store';
import { current } from './GameCanvas';

export function Results() {
  const { setup, tour, lobby } = useGame(), [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 400); return () => clearInterval(t); }, []); // others are still coming home
  const race = current.game?.sim.race;
  if (!race || !setup) return null;
  const rows = race.results(), me = rows.find((r) => r.you)!, last = tour && tour.round === TOUR.length - 1, table = tour ? standings(race, tour.points) : null, champion = last && table![0];
  const title = champion ? (champion.you ? 'Champion' : `${champion.name} takes the title`) : me.place === 1 ? 'You win' : `${['', '1st', '2nd', '3rd', '4th', '5th', '6th'][me.place]} place`;
  const lobbyBack = () => { online.finishRace(); quit('friends'); };
  return (
    <div className="menu paused results">
      <h2 className="big">{title}</h2>
      <div className="tables scrolls">
        <table><thead><tr><th /><th>Driver</th><th>Time</th><th>Best lap</th>{tour && <th>Points</th>}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id} className={r.you ? 'me' : ''}><td>{r.place}</td><td>{r.name}</td><td>{r.time !== null ? clockText(r.time) : r.gone ? 'Left' : 'Racing'}</td><td>{r.best ? clockText(r.best) : ''}</td>{tour && <td>+{POINTS[r.place - 1]}</td>}</tr>)}</tbody></table>
        {table && <table><thead><tr><th /><th>After round {tour!.round + 1}</th><th>Total</th></tr></thead><tbody>{table.map((r, i) => <tr key={r.id} className={r.you ? 'me' : ''}><td>{i + 1}</td><td>{r.name}</td><td>{r.total}</td></tr>)}</tbody></table>}
      </div>
      <nav className="row">
        {setup.mode === 'single' && <button className="go small" autoFocus onClick={again}>Race again</button>}
        {tour && !last && <button className="go small" autoFocus onClick={() => nextRound(race)}>Next: {TOUR[tour.round + 1].city === 'palmera' ? 'Palmera' : 'Norrholm'}</button>}
        {last && <button className="go small" autoFocus onClick={() => tourRound(0)}>New tournament</button>}
        {setup.mode === 'online' && <button className="go small" autoFocus onClick={lobbyBack}>{lobby ? 'Rematch' : 'Back to rooms'}</button>}
        <button onClick={() => { if (setup.mode === 'online') online.leave(); quit(); }}>Main menu</button>
      </nav>
    </div>
  );
}
