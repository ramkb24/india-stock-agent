import type { Setup } from './game/session';
import type { LobbyState } from './net/online';
import { TIMES, WEATHERS, type TimeOfDay, type Weather } from './render/environment';
import { CITIES, type CityId } from './sim/city';
import type { Difficulty } from './sim/driver';
import { create } from 'zustand';
import { detectQuality, type QualityName } from './render/quality';

export type Phase = 'loading' | 'menu' | 'driving' | 'paused' | 'results' | 'error';
export type Steering = 'buttons' | 'wheel' | 'tilt';
export type CameraMode = 'chase' | 'close' | 'bonnet';
export const CAMERAS: CameraMode[] = ['chase', 'close', 'bonnet'];

export interface Settings {
  quality: QualityName; steering: Steering; sensitivity: number; units: 'km/h' | 'mph'; paint: string; livery: boolean; volume: number; showFps: boolean;
  music: number; voice: 'off' | 'race' | 'all'; vibrate: boolean; arrows: boolean; name: string; help: 'easy' | 'off'; glow: string;
  city: CityId; time: TimeOfDay; weather: Weather; circuit: number; laps: number; difficulty: Difficulty;
}
export type Page = 'root' | 'race' | 'tour' | 'free' | 'friends' | 'settings' | 'controls';
interface State extends Settings {
  phase: Phase; error: string; camera: CameraMode; touch: boolean;
  page: Page; setup: Setup | null; launch: number; after: 'menu' | 'driving';
  tour: { round: number; points: Record<string, number> } | null; lobby: LobbyState | null;
  set(p: Partial<State>): void;
}
const KEY = 'apex-nocturne.settings';
const saved = (): Partial<Settings> => { try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; } };

/** Saved choices can be from an older version of the game: drop any that no longer exist. */
function clean(s: Partial<Settings>) {
  if (s.city && !CITIES[s.city]) delete s.city;
  if (s.time && !TIMES.some(([t]) => t === s.time)) delete s.time;
  if (s.weather && !WEATHERS.some(([t]) => t === s.weather)) delete s.weather;
  if (s.circuit && !CITIES[s.city ?? 'harbour'].circuits[s.circuit]) delete s.circuit;
  return s;
}

export const useGame = create<State>((set) => ({
  phase: 'loading', error: '', camera: 'chase',
  touch: matchMedia('(pointer: coarse)').matches,
  quality: detectQuality(), steering: 'buttons', sensitivity: 1, units: 'km/h', paint: '#23272d', livery: true, volume: 0.8, showFps: false,
  music: 0.6, voice: 'all', vibrate: true, arrows: true, name: '', help: 'easy', glow: '#1f6bff',
  city: 'harbour', time: 'collision', weather: 'clear', circuit: 0, laps: 2, difficulty: 'pro',
  page: 'root', setup: null, launch: 0, after: 'menu', tour: null, lobby: null,
  ...clean(saved()),
  set: (p) => set(p),
}));
const KEEP = ['quality', 'steering', 'sensitivity', 'units', 'paint', 'livery', 'volume', 'showFps', 'music', 'voice', 'vibrate', 'arrows', 'name', 'help', 'glow', 'city', 'time', 'weather', 'circuit', 'laps', 'difficulty'] as const;
useGame.subscribe((s) => {
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(KEEP.map((k) => [k, s[k]])))); } catch { /* storage blocked: settings last for this visit */ }
});
