import { useGame } from '../store';

/** What this device can shake, if anything. Safari has no vibration call and iPads have no motor, so there it is a paired controller or nothing. */
type Rumble = { playEffect?(type: string, o: object): Promise<unknown> };
const pad = () => { for (const p of navigator.getGamepads?.() ?? []) { const v = (p as unknown as { vibrationActuator?: Rumble } | null)?.vibrationActuator; if (v?.playEffect) return v; } return null; };
export const canBuzz = () => ({ device: typeof navigator.vibrate === 'function' && matchMedia('(pointer: coarse)').matches, pad: !!pad() });

let until = 0;
export function buzz(ms: number, strength: number) {
  const now = performance.now();
  if (!useGame.getState().vibrate || (now < until && strength < 0.5)) return;
  until = now + ms;
  try {
    pad()?.playEffect!('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: Math.min(1, strength * 1.2) })?.catch(() => {});
    if (canBuzz().device) navigator.vibrate(Math.round(ms * (0.4 + strength * 0.6)));
  } catch { /* no rumble on this device */ }
}
