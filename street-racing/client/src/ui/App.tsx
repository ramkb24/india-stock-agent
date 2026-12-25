import { useEffect, useState } from 'react';
import { attachControls } from '../input/controls';
import { Simulation } from '../sim/simulation';
import { useGame } from '../store';
import { GameCanvas, current } from './GameCanvas';
import { Hud } from './Hud';
import { Menu } from './Menus';
import { TouchControls } from './TouchControls';

export function App() {
  const { phase, error, touch, set } = useGame();
  const [sim, setSim] = useState<Simulation | null>(null);
  useEffect(() => {
    if (!document.createElement('canvas').getContext('webgl2')) { set({ phase: 'error', error: 'This browser has no WebGL 2, which the game needs. Safari 15 or later and current Chrome both have it.' }); return; }
    let live = true;
    // Fonts first: they are drawn into the shopfront and billboard textures.
    Promise.all([Simulation.create(), document.fonts.load('700 40px "Barlow Condensed"').catch(() => null)])
      .then(([s]) => { if (live) { setSim(s); if (import.meta.env.DEV || location.search.includes('debug')) Object.assign(window, { sim: s, store: useGame, current }); } })
      .catch((e) => live && set({ phase: 'error', error: `The game could not start: ${e?.message ?? e}` }));
    const detach = attachControls();
    return () => { live = false; detach(); };
  }, [set]);
  return (
    <>
      {sim && phase !== 'error' && <GameCanvas sim={sim} />}
      {phase === 'loading' && <div className="cover"><h1>Apex<br />Nocturne</h1><p>Building the city</p></div>}
      {phase === 'error' && <div className="cover"><h2>Stopped</h2><p>{error}</p><button className="go small" onClick={() => location.reload()}>Reload</button></div>}
      {(phase === 'menu' || phase === 'paused') && <Menu key={phase} />}
      {phase === 'driving' && <><Hud />{touch && <TouchControls />}{touch && <p className="rotate">Turn your device sideways for a wider view</p>}</>}
    </>
  );
}
