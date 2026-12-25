import { useEffect, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import type { PerspectiveCamera } from 'three';
import { Game } from '../render/game';
import type { Simulation } from '../sim/simulation';
import { useGame } from '../store';

export const current: { game: Game | null } = { game: null };

function World({ sim }: { sim: Simulation }) {
  const { gl, scene, camera } = useThree();
  const quality = useGame((s) => s.quality);
  const game = useRef<Game | null>(null);
  useEffect(() => {
    const g = new Game(sim, gl, scene, camera as PerspectiveCamera, quality);
    game.current = current.game = g;
    if (useGame.getState().phase === 'loading') useGame.getState().set({ phase: 'menu' });
    return () => { game.current = current.game = null; g.dispose(); };
  }, [sim, gl, scene, camera, quality]);
  // Priority 1: the game renders the frame itself.
  useFrame((_, dt) => game.current?.frame(dt), 1);
  return null;
}

export function GameCanvas({ sim }: { sim: Simulation }) {
  const lost = () => useGame.getState().set({ phase: 'error', error: 'The graphics context was lost, usually because the device ran low on memory. Reload to carry on; Low graphics uses the least.' });
  return (
    <Canvas className="stage" dpr={1} gl={{ antialias: true, powerPreference: 'high-performance', stencil: false }}
      onCreated={({ gl }) => gl.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost(); })}>
      <World sim={sim} />
    </Canvas>
  );
}
