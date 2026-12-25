import { useGame } from '../store';
import { audio } from './audio';

/**
 * Race calls spoken by the device's own voice, so nothing is recorded or downloaded.
 * One line at a time: a more important call interrupts, a lesser one is dropped.
 */
let level = -1, freeAt = 0, primed = false;
const last: Record<string, number> = {};
const synth = () => (typeof speechSynthesis === 'undefined' ? null : speechSynthesis);
const pick = (a: string[]) => a[Math.floor(Math.random() * a.length)];

function voice() {
  const all = synth()!.getVoices().filter((v) => /^en/i.test(v.lang));
  return all.find((v) => /Daniel|Google UK English Male|Samantha|Karen|Aaron/.test(v.name)) ?? all.find((v) => v.localService) ?? all[0] ?? null;
}
export const heard: string[] = []; // recent lines, for tests

function say(text: string, rank: number, key = '', gap = 0) {
  const s = synth(), now = performance.now(), st = useGame.getState();
  if (st.voice === 'off' || !st.volume) return;
  if (key && now - (last[key] ?? -1e9) < gap) return;
  if (now < freeAt && rank <= level) return;
  last[key] = now; heard.push(text); if (heard.length > 40) heard.shift();
  if (!s) return;
  s.cancel();
  const u = new SpeechSynthesisUtterance(text); u.voice = voice(); u.lang = 'en-GB'; u.rate = 1.16; u.pitch = 0.95; u.volume = Math.min(1, st.volume * 1.2);
  level = rank; freeAt = now + 500 + text.length * 62; // some browsers never report the end
  u.onend = u.onerror = () => { if (level === rank) { freeAt = 0; level = -1; } audio.duck(false); };
  audio.duck(true, (freeAt - now) / 1000); s.speak(u);
}
const nth = (n: number) => ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth'][n];

export const commentary = {
  /** iOS only allows speech after it has once been started from a tap. */
  prime() { const s = synth(); if (primed || !s) return; primed = true; const u = new SpeechSynthesisUtterance(' '); u.volume = 0; s.speak(u); },
  stop() { synth()?.cancel(); freeAt = 0; level = -1; },
  intro(city: string, circuit: string, laps: number) { say(`${city}. ${circuit}, ${laps} ${laps === 1 ? 'lap' : 'laps'}.`, 1); },
  count(n: number) { if (n === 3) say('Get ready.', 0); },
  go() { say(pick(['Go go go!', 'And they are away!', 'Green light, go!']), 5); },
  turn(dir: 1 | -1, tight: boolean) { if (useGame.getState().voice === 'all') say(`${tight ? '' : 'Long '}${dir > 0 ? 'right' : 'left'}${tight ? ' ahead' : ''}`, 3, 'turn', 900); },
  position(p: number, up: boolean) {
    if (p === 1) say(pick(['You take the lead!', 'Into first place!']), 3, 'pos', 5000);
    else say(up ? pick([`Up to ${nth(p)}.`, `Good move, that is ${nth(p)}.`]) : pick([`Down to ${nth(p)}.`, `They are past you, ${nth(p)} now.`]), 2, 'pos', 7000);
  },
  finalLap(p: number) { say(p === 1 ? 'Final lap, and you lead.' : `Final lap. You are ${nth(p)}.`, 4); },
  finish(p: number, of: number) { say(p === 1 ? pick(['You win! What a drive.', 'First across the line!']) : p <= 3 && of > 3 ? `${nth(p)} place. On the podium.` : `You finish ${nth(p)}.`, 5); },
  crash() { say(pick(['Heavy contact!', 'That is a big hit.', 'Into the wall!']), 2, 'crash', 9000); },
  drift() { say(pick(['Lovely slide.', 'Beautiful angle.', 'Holding it sideways.']), 1, 'drift', 14000); },
  wrongWay() { say('Wrong way. Turn around.', 4, 'wrong', 5000); },
};
