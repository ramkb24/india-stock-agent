import { create } from 'zustand';
import { detectQuality, type QualityName } from './render/quality';

export type Phase = 'loading' | 'menu' | 'driving' | 'paused' | 'error';
export type Steering = 'buttons' | 'wheel' | 'tilt';
export type CameraMode = 'chase' | 'close' | 'bonnet';
export const CAMERAS: CameraMode[] = ['chase', 'close', 'bonnet'];

export interface Settings {
  quality: QualityName; steering: Steering; sensitivity: number; units: 'km/h' | 'mph'; paint: string; livery: boolean; volume: number; showFps: boolean;
}
interface State extends Settings {
  phase: Phase; error: string; camera: CameraMode; touch: boolean;
  set(p: Partial<State>): void;
}
const KEY = 'apex-nocturne.settings';
const saved = (): Partial<Settings> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };

export const useGame = create<State>((set) => ({
  phase: 'loading', error: '', camera: 'chase',
  touch: matchMedia('(pointer: coarse)').matches,
  quality: detectQuality(), steering: 'buttons', sensitivity: 1, units: 'km/h', paint: '#23272d', livery: true, volume: 0.8, showFps: false,
  ...saved(),
  set: (p) => set(p),
}));
useGame.subscribe(({ quality, steering, sensitivity, units, paint, livery, volume, showFps }) => {
  try { localStorage.setItem(KEY, JSON.stringify({ quality, steering, sensitivity, units, paint, livery, volume, showFps })); } catch { /* storage blocked: settings last for this visit */ }
});
