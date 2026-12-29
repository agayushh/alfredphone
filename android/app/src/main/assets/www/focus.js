// The focus timer. It keeps wall-clock end times, so it goes on through a reload or a paused panel.
import { store, native } from './core.js';
import { pref, emit } from './state.js';

export const T = store.get('timer', { mode: 'focus', endAt: null, left: null, total: null, done: false });
const save = () => { store.set('timer', T); emit('timer'); };

export const minutesFor = (mode) => Math.round(pref(mode === 'break' ? 'breakMinutes' : 'focusMinutes'));
export const running = () => T.endAt !== null;
export function left(now = Date.now()) {
  if (T.endAt !== null) return Math.max(0, T.endAt - now);
  return T.left ?? minutesFor(T.mode) * 60_000;
}

export function start(minutes) {
  if (minutes) { T.mode = 'focus'; T.left = minutes * 60_000; T.total = T.left; }
  const ms = T.left ?? minutesFor(T.mode) * 60_000;
  T.total = T.total ?? ms;
  T.endAt = Date.now() + ms;
  T.left = null;
  T.done = false;
  save();
}

export function pause() { if (T.endAt === null) return; T.left = left(); T.endAt = null; save(); }
export function reset(mode = T.mode) { T.mode = mode; T.endAt = null; T.left = null; T.total = null; T.done = false; save(); }

let audio = null;
function chime() {
  try {
    audio ??= new AudioContext();
    audio.resume?.();
    [0, 0.28, 0.56].forEach((at, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = [660, 880, 990][i];
      g.gain.setValueAtTime(0.0001, audio.currentTime + at);
      g.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 0.7);
      o.connect(g).connect(audio.destination);
      o.start(audio.currentTime + at);
      o.stop(audio.currentTime + at + 0.75);
    });
  } catch (_) {}
}

/** Called every second; true once, when a running timer reaches its end. */
export function tickTimer() {
  if (T.endAt === null || Date.now() < T.endAt) return false;
  T.endAt = null;
  T.left = null;
  T.total = null;
  T.done = true;
  T.mode = T.mode === 'focus' ? 'break' : 'focus';
  save();
  chime();
  native('buzz', null, '0,300,150,300,150,500');
  return true;
}
