import { CAMERAS, useGame } from '../store';
import { clamp } from '../sim/math';
import type { DriveInput } from '../sim/vehicle';

/** Merges keyboard, touch, tilt and gamepad into one DriveInput per frame. */
export const touch = { left: false, right: false, wheel: 0, throttle: false, brake: false, handbrake: false, nitro: false };
export const actions = { reset: () => {} };

const keys = new Set<string>();
const DRIVE = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight', 'KeyN'];
const down = (...c: string[]) => c.some((k) => keys.has(k));
let tilt = 0, tiltOn = false;
let padPrev: boolean[] = [];

export const nextCamera = () => { const s = useGame.getState(); s.set({ camera: CAMERAS[(CAMERAS.indexOf(s.camera) + 1) % CAMERAS.length] }); };
export const togglePause = () => { const s = useGame.getState(); if (s.phase === 'driving') s.set({ phase: 'paused' }); else if (s.phase === 'paused') s.set({ phase: 'driving' }); };
export function releaseAll() { keys.clear(); Object.assign(touch, { left: false, right: false, wheel: 0, throttle: false, brake: false, handbrake: false, nitro: false }); }

export function attachControls() {
  const kd = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const s = useGame.getState();
    if (e.code === 'Escape' && !e.repeat) togglePause();
    if (s.phase !== 'driving') return;
    if (DRIVE.includes(e.code)) { keys.add(e.code); e.preventDefault(); }
    if (e.repeat) return;
    if (e.code === 'KeyC') nextCamera();
    if (e.code === 'KeyR') actions.reset();
  };
  const ku = (e: KeyboardEvent) => keys.delete(e.code);
  const hide = () => { releaseAll(); if (document.hidden && useGame.getState().phase === 'driving') useGame.getState().set({ phase: 'paused' }); };
  const firstTouch = (e: PointerEvent) => { if (e.pointerType === 'touch' && !useGame.getState().touch) useGame.getState().set({ touch: true }); };
  // Safari: stop rubber-banding, pinch and double-tap zoom while playing.
  const stop = (e: Event) => { if (!(e.target as Element | null)?.closest?.('.scrolls') && e.cancelable) e.preventDefault(); };
  addEventListener('keydown', kd); addEventListener('keyup', ku);
  addEventListener('blur', releaseAll); document.addEventListener('visibilitychange', hide);
  addEventListener('pointerdown', firstTouch);
  document.addEventListener('touchmove', stop, { passive: false });
  for (const g of ['gesturestart', 'dblclick', 'contextmenu']) document.addEventListener(g, stop, { passive: false });
  return () => {
    removeEventListener('keydown', kd); removeEventListener('keyup', ku);
    removeEventListener('blur', releaseAll); document.removeEventListener('visibilitychange', hide);
    removeEventListener('pointerdown', firstTouch); document.removeEventListener('touchmove', stop);
    for (const g of ['gesturestart', 'dblclick', 'contextmenu']) document.removeEventListener(g, stop);
  };
}

const onTilt = (e: DeviceOrientationEvent) => {
  if (e.beta == null || e.gamma == null) return;
  const a = screen.orientation?.angle ?? Number((window as { orientation?: number }).orientation ?? 0);
  tilt = a === 90 ? e.beta : a === 270 || a === -90 ? -e.beta : e.gamma;
  tiltOn = true;
};
/** Must run from a tap: iOS asks the player for motion access. Resolves false if there is no sensor or no permission. */
export async function enableTilt(): Promise<boolean> {
  const D = window.DeviceOrientationEvent as (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }) | undefined;
  if (!D) return false;
  try { if (D.requestPermission && (await D.requestPermission()) !== 'granted') return false; } catch { return false; }
  tiltOn = false;
  removeEventListener('deviceorientation', onTilt); addEventListener('deviceorientation', onTilt);
  await new Promise((r) => setTimeout(r, 600));
  return tiltOn;
}

const deadzone = (v: number) => (Math.abs(v) < 0.1 ? 0 : (v - Math.sign(v) * 0.1) / 0.9);

export function readInput(): DriveInput {
  const s = useGame.getState();
  let steer = (down('KeyD', 'ArrowRight') ? 1 : 0) - (down('KeyA', 'ArrowLeft') ? 1 : 0);
  let throttle = down('KeyW', 'ArrowUp') || touch.throttle ? 1 : 0;
  let brake = down('KeyS', 'ArrowDown') || touch.brake ? 1 : 0;
  let handbrake = down('Space') || touch.handbrake;
  let nitro = down('ShiftLeft', 'ShiftRight', 'KeyN') || touch.nitro;
  if (s.touch) {
    if (s.steering === 'buttons') steer += ((touch.right ? 1 : 0) - (touch.left ? 1 : 0)) * Math.min(1, 0.85 * s.sensitivity);
    else if (s.steering === 'wheel') steer += touch.wheel * s.sensitivity;
    else if (tiltOn) steer += deadzone(clamp(tilt / 28, -1, 1)) * s.sensitivity;
  }
  const pad = navigator.getGamepads?.().find((p) => p?.connected && p.mapping === 'standard');
  if (pad) {
    const b = (i: number) => pad.buttons[i]?.value ?? 0;
    steer += deadzone(pad.axes[0] ?? 0) + (b(15) - b(14));
    throttle = Math.max(throttle, b(7)); brake = Math.max(brake, b(6));
    handbrake ||= b(0) > 0.5; nitro ||= b(1) > 0.5;
    const now = pad.buttons.map((x) => x.pressed), hit = (i: number) => now[i] && !padPrev[i];
    if (hit(9)) togglePause();
    if (s.phase === 'driving') { if (hit(3)) nextCamera(); if (hit(8)) actions.reset(); }
    padPrev = now;
  }
  return { throttle, brake, steer: clamp(steer, -1, 1), handbrake, nitro };
}
