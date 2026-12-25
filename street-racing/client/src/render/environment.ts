/** Time of day and weather, as plain numbers every renderer reads. */
export type TimeOfDay = 'collision' | 'dusk' | 'day' | 'eclipse';
export type Weather = 'clear' | 'rain' | 'snow';
export const TIMES: [TimeOfDay, string][] = [['collision', 'Galaxies'], ['dusk', 'Dusk'], ['day', 'Day'], ['eclipse', 'Eclipse']];
export const WEATHERS: [Weather, string][] = [['clear', 'Clear'], ['rain', 'Rain'], ['snow', 'Snow']];

export interface Mood {
  sky: number;                 // shader branch
  fog: string; fogDensity: number; exposure: number;
  sun: string; sunPower: number; sunDir: [number, number, number]; wideShadow: boolean;
  hemiSky: string; hemiGround: string; hemi: number;
  lamps: number;               // street lights, shopfronts, beams: 0 off .. 1 full
  windows: number;             // share of rooms with lights on
  stars: number; env: number;
}
const MOODS: Record<TimeOfDay, Mood> = {
  collision: { sky: 0, fog: '#141a33', fogDensity: 0.0017, exposure: 1.18, sun: '#a9b4ff', sunPower: 0.95, sunDir: [0.42, 0.62, 0.66], wideShadow: false, hemiSky: '#7a86d8', hemiGround: '#5e4a48', hemi: 2.1, lamps: 1, windows: 0.36, stars: 1, env: 1 },
  dusk: { sky: 1, fog: '#2a2a48', fogDensity: 0.002, exposure: 1.15, sun: '#ffb48a', sunPower: 0.9, sunDir: [-0.4, 0.5, 0.75], wideShadow: false, hemiSky: '#7f8cc8', hemiGround: '#6b4c34', hemi: 2.0, lamps: 1, windows: 0.4, stars: 0.35, env: 1 },
  day: { sky: 2, fog: '#b3cbe0', fogDensity: 0.00105, exposure: 0.92, sun: '#fff1da', sunPower: 4.1, sunDir: [0.48, 0.66, -0.42], wideShadow: true, hemiSky: '#bcd8ff', hemiGround: '#8a8072', hemi: 2.0, lamps: 0, windows: 0.05, stars: 0, env: 1 },
  eclipse: { sky: 3, fog: '#3b3a4c', fogDensity: 0.0016, exposure: 1.12, sun: '#cfd8ff', sunPower: 1.0, sunDir: [0.3, 0.5, 0.8], wideShadow: false, hemiSky: '#7c8ab8', hemiGround: '#8a5c42', hemi: 2.0, lamps: 0.85, windows: 0.3, stars: 0.45, env: 1 },
};
export interface Scenery extends Mood { weather: Weather; wet: number; snow: number; grip: number; day: boolean }

export function scenery(time: TimeOfDay, weather: Weather): Scenery {
  const m = { ...MOODS[time] }, day = time === 'day';
  if (weather !== 'clear') {
    m.fogDensity *= weather === 'snow' ? 2.6 : 2;
    if (day) { m.fog = weather === 'snow' ? '#c4ccd6' : '#8d98a3'; m.sunPower *= 0.32; m.hemi *= 1.25; m.lamps = 0.45; m.windows = 0.25; m.wideShadow = false; }
  }
  return { ...m, weather, day, wet: weather === 'rain' ? 1 : weather === 'snow' ? 0.12 : day ? 0 : 0.5, snow: weather === 'snow' ? 1 : 0, grip: weather === 'snow' ? 0.72 : weather === 'rain' ? 0.88 : 1 };
}
