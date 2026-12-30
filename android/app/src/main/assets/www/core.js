// Shared plumbing: the native bridge, the agent API, small DOM and time helpers. No HTML is ever built from data.

export const API = '/agent/api';
// The app's proxy forwards a request to the computer only with this header (see MainActivity.fromPanel).
export const PANEL_HEADERS = { 'X-PhoneBox-Panel': '1' };

// window.Android is in every frame, so each call carries the key that only the panel's own page receives.
const NATIVE = ['battery', 'buzz', 'haptic', 'is24Hour', 'connectionSettings', 'setBrightness', 'setHomeScreen', 'setCallScreen',
  'setOrientation', 'setPinned', 'setVolumeKeys', 'setStandby', 'setHostLocked', 'version', 'canListen', 'listen',
  'stopListening', 'cancelListening', 'systemTheme', 'weatherLocation', 'setQuietStream', 'setOnBattery', 'setAttention', 'promptAlerts', 'setPromptAlerts',
  'openCloudSession', 'openGitHubPullRequest'];
export const bridge = typeof window.Android === 'undefined' ? null : Object.fromEntries(NATIVE
  .filter((m) => typeof window.Android[m] === 'function')
  .map((m) => [m, (...args) => window.Android[m](window.__phoneboxKey || '', ...args)]));

/** A bridge call that may be missing (older app, browser): the fallback then. */
export function native(name, fallback, ...args) {
  try { return bridge?.[name] ? bridge[name](...args) : fallback; } catch (_) { return fallback; }
}
export const haptic = () => native('haptic');

export const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem('alfred.' + key); return v === null ? fallback : JSON.parse(v); } catch (_) { return fallback; }
  },
  set(key, value) { try { localStorage.setItem('alfred.' + key, JSON.stringify(value)); } catch (_) {} },
};

export async function api(path, { method = 'GET', timeout = 4000 } = {}) {
  const ctl = new AbortController();
  let timer;
  // rejects the caller too: a body that started arriving can stay pending after the abort
  const deadline = new Promise((_, fail) => { timer = setTimeout(() => { ctl.abort(); fail(new Error('timeout')); }, timeout); });
  try {
    return await Promise.race([deadline, (async () => {
      const r = await fetch(API + path, { method, cache: 'no-store', signal: ctl.signal,
        headers: { ...PANEL_HEADERS, 'X-PhoneBox-Timeout': String(timeout) } });
      const json = (r.headers.get('content-type') || '').includes('json');
      const body = json ? await r.json() : await r.text();
      if (!r.ok) throw Object.assign(new Error((json && (body.error || body.title)) || 'HTTP ' + r.status), { status: r.status, body });
      return body;
    })()]);
  } finally { clearTimeout(timer); }
}

export const query = (params) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
  .map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');

/** h('button.row.on', {onclick, 'aria-label': 'x'}, 'text', child…); strings become text nodes. */
export function h(spec, attrs, ...children) {
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true && !k.startsWith('data-') && !k.startsWith('aria-') ? '' : v);
  }
  if (tag === 'button' && !attrs?.type) el.type = 'button';
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  home: 'M4 11.5 12 5l8 6.5V20h-5v-6H9v6H4z',
  claude: 'M5 20v-7m7 7V4m7 16v-11',
  todo: 'M4 6.5l2 2 3.5-4M4 16.5l2 2 3.5-4M13 7h7M13 17h7',
  control: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  focus: 'M12 8v5l3 2M9 3h6M12 5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
  ask: 'M4 5h16v11H11l-5 4v-4H4z',
  mic: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.500V21',
  close: 'M6 6l12 12M18 6 6 18',
  moon: 'M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500z',
  sliders: 'M4 7h9m4 0h3M4 17h3m4 0h9M15 4.500v5M9 14.500v5',
  prev: 'M18 5 8 12l10 7zM6 5v14',
  next: 'M6 5l10 7-10 7zM18 5v14',
  play: 'M7 5l12 7-12 7z',
  pause: 'M8 5v14M16 5v14',
  mute: 'M4 9h4l5-4v14l-5-4H4zM17 9l4 6m0-6-4 6',
  volume: 'M4 9h4l5-4v14l-5-4H4zM16.500 8.500a5 5 0 0 1 0 7',
  check: 'M5 12.500l4.500 4.500L19 7',
  up: 'M6 14l6-6 6 6',
  down: 'M6 10l6 6 6-6',
  back: 'M14 5l-7 7 7 7',
  send: 'M4 12h15M13 5l7 7-7 7',
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || '');
  svg.append(path);
  return svg;
}

export const pad = (n) => String(n).padStart(2, '0');
export const sameDay = (a, b) => a.toDateString() === b.toDateString();

/** "4 h 12 m", "35 m", "now" until the time given in ms. */
export function until(ms, now = Date.now()) {
  const m = Math.ceil((ms - now) / 60000);
  if (m <= 0) return 'now';
  if (m < 60) return `${m} m`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ${m % 60} m`;
  return `${Math.round(m / 1440)} days`;
}

export function ago(ms, now = Date.now()) {
  const m = Math.floor((now - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} m ago`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} h ago`;
  return `${Math.floor(m / 1440)} days ago`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A to-do's due date for a person: {text, late}. */
export function dueLabel(due, now = new Date()) {
  const [date, time] = due.split('T');
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((day - today) / 86400000);
  let text = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
    : diff > 1 && diff < 7 ? DAYS[day.getDay()] : `${d} ${MONTHS[m - 1].slice(0, 3)}`;
  if (time) text += ' ' + time;
  const late = diff < 0 || (diff === 0 && time !== undefined && time < `${pad(now.getHours())}:${pad(now.getMinutes())}`);
  return { text, late };
}

let toastTimer = null;
export function toast(text, { bad = false, action = null, label = '', ms = 3500 } = {}) {
  const box = document.getElementById('toast');
  box.replaceChildren(h('span', text), ...(action ? [h('button.toast-action', { onclick: () => { box.hidden = true; action(); } }, label)] : []));
  box.classList.toggle('bad', bad);
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, action ? 7000 : ms);
}
