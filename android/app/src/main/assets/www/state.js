// What the panel knows right now, and the look preferences (kept on the computer, cached here for offline starts).
import { api, query, store, native, bridge } from './core.js';

export const DEFAULTS = {
  theme: 'auto', accent: 'vermilion', bg: 'paper', density: 'comfortable', radius: 'soft',
  clockFace: 'digital', hour24: 'auto', seconds: false,
  homeSections: 'clock,weather,github,accounts,attention,todos',
  aodFace: 'digital', aodSize: 'l', aodColor: 'warm', aodBrightness: 0.08,
  aodDate: true, aodWeather: true, aodUsage: true, aodTodo: true, aodBattery: true,
  batteryOffMin: 0,
  aodIdleSec: 300, aodNight: false, aodNightStart: '23:00', aodNightEnd: '07:00',
  accountDefaultLabel: '', accountExtraLabel: '', assistantAccount: '',
  focusMinutes: 25, breakMinutes: 5,
  noticeFinished: true, noticeHealth: true,
};

export const S = {
  data: store.get('data', null), // the last GET /api/alfred
  prefs: store.get('prefs', {}),
  config: store.get('config', null), // GET /api/config: shortcuts, weather place, shell settings
  cloud: null, // GET /api/alfred/cloud: the cloud sessions added by link
  online: null,
  phone: null, // the phone's battery: {level, plugged, charging}
  batteryAt: 0, // when the computer's last came with S.data
  paused: false,
  media: null,
  volume: null,
  toggles: {},
  cycles: {},
  weather: store.get('weather', null),
};

const listeners = new Set();
export const onChange = (fn) => listeners.add(fn);
export function emit(what) { for (const fn of listeners) fn(what); }

export const pref = (key) => S.prefs[key] ?? DEFAULTS[key];

// changes made while the computer could not be reached: sent when it answers again
let pending = store.get('pendingPrefs', {});

async function push(key, value) {
  try {
    await api('/alfred/prefs?' + query({ key, value: String(value) }), { method: 'POST' });
    if (pending[key] === value) delete pending[key];
  } catch (e) {
    if (e.status === 400) delete pending[key];
  }
  store.set('pendingPrefs', pending);
}

export function setPref(key, value) {
  S.prefs = { ...S.prefs, [key]: value };
  pending[key] = value;
  store.set('prefs', S.prefs);
  store.set('pendingPrefs', pending);
  emit('prefs');
  push(key, value);
}

/** The computer's copy of the preferences wins, except for changes it has not had yet. */
export function takePrefs(remote) {
  for (const [k, v] of Object.entries(pending)) push(k, v);
  const next = { ...remote, ...pending };
  if (JSON.stringify(next) === JSON.stringify(S.prefs)) return;
  S.prefs = next;
  store.set('prefs', next);
  emit('prefs');
}

export function hour12() {
  const h = pref('hour24');
  return h === '12' ? true : h === '24' ? false : bridge?.is24Hour ? !native('is24Hour', true) : false;
}

export function applyLook() {
  const root = document.documentElement;
  const theme = pref('theme');
  const system = native('systemTheme', '') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  root.dataset.theme = theme === 'auto' ? system : theme;
  root.dataset.accent = pref('accent');
  root.dataset.bg = pref('bg');
  root.dataset.density = pref('density');
  root.dataset.radius = pref('radius');
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.content = root.dataset.theme === 'light' ? '#f3f0e9' : '#171614';
}
