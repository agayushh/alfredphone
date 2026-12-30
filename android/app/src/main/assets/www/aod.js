// The always-on display: true black, low brightness, a clock that moves a little every minute against burn-in.
import { h, native, dueLabel } from './core.js';
import { S, pref, hour12 } from './state.js';
import { createClock, longDate } from './clock.js';
import { freshWeather } from './weather.js';
import { openTodos, accounts, fiveHour, weekly, allSessions, clockText } from './views.js';
import { T, running, left } from './focus.js';
import { batteries, onBattery, paintBatteries } from './battery.js';

// unplugged: the clock comes soon and very dim
const BATTERY_IDLE_SEC = 30;
const BATTERY_BRIGHTNESS = 0.02;

let on = false;
let why = null; // 'manual' | 'idle' | 'night'
let lastTouch = Date.now();
let shifted = null; // the minute the picture last moved
let brightness = null;
let changed = () => {};
export const onAodChange = (fn) => { changed = fn; };
let closedAt = 0;
let clock = null, parts = null;
export const aodOn = () => on;

export function inNight(now, start, end) {
  const t = now.getHours() * 60 + now.getMinutes();
  const at = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const a = at(start), b = at(end);
  return a === b ? false : a < b ? t >= a && t < b : t >= a || t < b;
}

function build() {
  if (parts) return parts;
  const box = document.getElementById('aod');
  clock = createClock();
  const battery = h('p.aod-battery');
  const date = h('p.aod-date'), info = h('p.aod-weather'), usage = h('div.aod-usage'), next = h('p.aod-todo'), alert = h('p.aod-alert');
  const stage = h('div.aod-stage', h('div.aod-main', clock.el, date, info), h('div.aod-side', alert, battery, usage, next));
  box.replaceChildren(stage);
  // the tap that wakes must not also press what is under it
  box.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); wake(); });
  parts = { box, stage, date, info, usage, next, alert, battery };
  return parts;
}

export function enter(reason = 'manual') {
  const p = build();
  on = true;
  why = reason;
  document.activeElement?.blur?.();
  p.box.hidden = false;
  document.body.classList.add('aod-on');
  shifted = null;
  brightness = null;
  update(new Date());
  changed(true);
}

function dim() {
  const chosen = Number(pref('aodBrightness'));
  const want = onBattery() ? Math.min(chosen, BATTERY_BRIGHTNESS) : chosen;
  if (want === brightness) return;
  brightness = want;
  native('setBrightness', null, want);
}

export function wake() {
  lastTouch = Date.now();
  if (!on) return false;
  on = false;
  why = null;
  closedAt = Date.now();
  build().box.hidden = true;
  document.body.classList.remove('aod-on');
  native('setBrightness', null, -1);
  changed(false);
  return true;
}

export const touched = () => { lastTouch = Date.now(); };

export function update(now) {
  if (!on) return;
  const p = build();
  p.box.dataset.size = pref('aodSize');
  p.box.dataset.color = pref('aodColor');
  p.box.dataset.face = pref('aodFace');
  clock.update(now, { face: pref('aodFace'), twelve: hour12(), seconds: false });
  p.date.hidden = !pref('aodDate');
  p.date.textContent = longDate(now);
  const w = freshWeather();
  p.info.hidden = !pref('aodWeather') || !w;
  if (w) p.info.textContent = `${w.temp}°  ${w.text}`;

  const list = pref('aodUsage') ? accounts().filter((a) => a.limits.length) : [];
  const usage = list.map((a) => [a.label, fiveHour(a)?.percent, weekly(a)?.percent]);
  const sig = JSON.stringify(usage);
  if (p.usage.dataset.sig !== sig) {
    p.usage.dataset.sig = sig;
    p.usage.replaceChildren(...usage.map(([label, five, week]) => h('p', h('span', label),
      h('strong', five === undefined ? '—' : `${Math.round(five)}%`), h('small', '5 h'),
      h('strong', week === undefined ? '—' : `${Math.round(week)}%`), h('small', 'week'))));
  }
  paintBatteries(p.battery, pref('aodBattery') ? batteries() : []);
  dim();
  const first = pref('aodTodo') ? openTodos()[0] : null;
  p.next.hidden = !first;
  if (first) p.next.textContent = (first.due ? dueLabel(first.due, now).text + ' · ' : '') + first.text;

  const waiting = S.online === false ? 0 : allSessions().filter((s) => s.status === 'waiting').length;
  const line = running() ? `${T.mode === 'focus' ? 'Focus' : 'Break'} ${clockText(left()).replace(/:\d\d$/, '')} min`
    : S.online === false ? 'Computer not reachable' : waiting ? `${waiting} waiting for you` : '';
  p.alert.textContent = line;
  p.alert.hidden = !line;

  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== shifted) {
    shifted = minute;
    const step = () => Math.round((Math.random() * 2 - 1) * 14);
    p.stage.style.transform = `translate(${step()}px, ${step()}px)`;
  }
}

/** On every tick while the clock is not up, and once a minute while it is: starts after the idle time and on the night schedule, and ends with the night. */
export function schedule(now, busy) {
  const night = pref('aodNight') && inNight(now, pref('aodNightStart'), pref('aodNightEnd'));
  if (on) {
    if (why === 'night' && !night) wake();
    return;
  }
  if (busy) { lastTouch = Date.now(); return; }
  const quiet = Date.now() - lastTouch;
  // in the night window a tap keeps the panel awake for a minute, then the clock comes back
  if (night && quiet > 60_000 && Date.now() - closedAt > 60_000) enter('night');
  else {
    // "Never" stays never, also on battery
    const idle = onBattery() ? Math.min(pref('aodIdleSec'), BATTERY_IDLE_SEC) : pref('aodIdleSec');
    if (idle > 0 && quiet > idle * 1000) enter('idle');
  }
}
