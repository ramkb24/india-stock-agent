import { QUALITY } from '../render/quality';
import type { TimeOfDay, Weather } from '../render/environment';
import { CITIES, type CityId } from '../sim/city';
import type { Difficulty } from '../sim/driver';
import { POINTS, RIVALS, type Race } from '../sim/race';
import { useGame, type Page } from '../store';

/** Everything needed to put a race on the road. */
export interface Setup {
  mode: 'single' | 'tour' | 'online';
  city: CityId; time: TimeOfDay; weather: Weather; circuit: number; laps: number; difficulty: Difficulty;
  slot: number; you: string; field: { id: string; name: string; remote?: boolean }[];
}
export interface Round { city: CityId; time: TimeOfDay; weather: Weather; circuit: number }
/** The tournament: one round in each city, each under a different sky. */
export const TOUR: Round[] = [
  { city: 'harbour', time: 'collision', weather: 'clear', circuit: 0 },
  { city: 'palmera', time: 'eclipse', weather: 'clear', circuit: 0 },
  { city: 'norrholm', time: 'dusk', weather: 'snow', circuit: 0 },
];

/** Swap in the right city and sky, then start. The loading cover paints before the heavy work begins. */
function launch(pick: Partial<Round>, setup: Setup | null, after: 'menu' | 'driving') {
  const s = useGame.getState();
  s.set({ phase: 'loading', setup, after });
  setTimeout(() => s.set({ ...pick, launch: useGame.getState().launch + 1 }), 60);
}
const rivals = () => RIVALS.slice(0, QUALITY[useGame.getState().quality].rivals).map((name, i) => ({ id: `r${i}`, name }));

export const freeDrive = () => launch({}, null, 'driving');
export function race() {
  const { city, time, weather, circuit, laps, difficulty } = useGame.getState(), field = rivals();
  launch({}, { mode: 'single', city, time, weather, circuit, laps, difficulty, slot: field.length, you: 'You', field }, 'driving');
}
export function tourRound(round: number) {
  const { laps, difficulty, tour, set } = useGame.getState(), r = TOUR[round], field = rivals();
  if (round === 0) set({ tour: { round: 0, points: {} } }); else set({ tour: { round, points: tour!.points } });
  launch(r, { mode: 'tour', ...r, laps, difficulty, slot: field.length, you: 'You', field }, 'driving');
}
export function online(o: Omit<Setup, 'mode' | 'difficulty'>) {
  launch({ city: o.city, time: o.time, weather: o.weather, circuit: o.circuit }, { mode: 'online', difficulty: 'pro', ...o }, 'driving');
}
export const quit = (page: Page = 'root') => { useGame.getState().set({ page, tour: null }); launch({}, null, 'menu'); };

/** Championship table including the round just run. */
export function standings(race: Race, points: Record<string, number>) {
  return race.results().map((r) => ({ ...r, gained: POINTS[r.place - 1] ?? 0, total: (points[r.id] ?? 0) + (POINTS[r.place - 1] ?? 0) })).sort((a, b) => b.total - a.total);
}
export function nextRound(race: Race) {
  const { tour, set } = useGame.getState();
  set({ tour: { round: tour!.round, points: Object.fromEntries(standings(race, tour!.points).map((r) => [r.id, r.total])) } });
  tourRound(tour!.round + 1);
}
export const cityName = (c: CityId) => CITIES[c].name;
