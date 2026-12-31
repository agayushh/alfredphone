// Alfred: the desk panel. Boot, navigation, the live stream and what the Android shell calls.
import { api, h, icon, bridge, native, haptic, toast } from './core.js';
import { S, pref, applyLook, onChange, emit, setPref } from './state.js';
import { loadData, loadConfig, loadMedia, runShortcut, setOnline, applyShell } from './data.js';
import { createViews, allSessions, openTodos, clockText, sessionName } from './views.js';
import { loadApprovals, setApprovalWake, approvalOpen } from './approvals.js';
import { openAssistant, closeAssistant, assistantOpen, setActionRunner, dictate, stopSpeech } from './assistant.js';
import { openSession, openStarted, closeSession, sessionOpen, loadSession } from './session.js';
import { openCustomise, closeCustomise, customiseOpen } from './customise.js';
import * as aod from './aod.js';
import { loadWeather } from './weather.js';
import { loadCloud } from './cloud.js';
import { T, running, left, start, tickTimer } from './focus.js';
import { takePhonePower, readPhonePower, onBattery } from './battery.js';

const VIEWS = [['home', 'Home'], ['claude', 'Claude'], ['todo', 'To-do'], ['control', 'Control'], ['focus', 'Focus']];
let view = 'home';
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ a plain window for lists (pull requests)
function closeSheet() {
  const box = $('sheet');
  if (box.hidden) return false;
  box.hidden = true;
  box.replaceChildren();
  return true;
}
function openSheet(title, content) {
  const box = $('sheet');
  box.replaceChildren(h('div.scrim', { onclick: closeSheet }), h('div.sheet-page', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('header', h('h2', title), h('button.btn.round', { onclick: closeSheet, 'aria-label': 'Close' }, icon('close'))), content));
  box.hidden = false;
}

const actions = {
  sleep: () => { haptic(); aod.enter('manual'); },
  customise: () => { haptic(); openCustomise(); },
  openSheet,
  closeSheet,
  openStarted,
  openSession: (s) => { haptic(); openSession(s, sessionName(s)); },
  dictate: (input) => dictate(input, null),
};
const views = createViews(go, actions);

function go(name) {
  if (!views[name]) return;
  if (name !== view) document.activeElement?.blur?.();
  view = name;
  for (const [key] of VIEWS) {
    views[key].el.hidden = key !== name;
    $('nav-' + key).setAttribute('aria-current', key === name ? 'page' : 'false');
  }
  views[name].update();
  if (name === 'control') { loadMedia(); loadConfig(); }
  if (name === 'claude') loadCloud();
}

function step(by) {
  const i = VIEWS.findIndex(([k]) => k === view);
  const next = VIEWS[i + by];
  if (next) { haptic(); go(next[0]); }
}

function buildShell() {
  const rail = $('rail');
  rail.append(...VIEWS.map(([key, label]) => h('button.nav', { id: 'nav-' + key, onclick: () => { haptic(); go(key); } },
    icon(key), h('span', label), h('b.badge', { hidden: true }))),
  h('button.nav.ask', { id: 'nav-ask', onclick: () => { haptic(); openAssistant(); } }, icon('ask'), h('span', 'Alfred')));
  $('views').append(...VIEWS.map(([key]) => views[key].el));
}

function badge(key, text) {
  const b = $('nav-' + key).querySelector('.badge');
  b.hidden = !text;
  b.textContent = text || '';
}

function paintBadges() {
  const waiting = S.online === false ? 0 : allSessions().filter((s) => s.status === 'waiting').length;
  badge('claude', waiting ? String(waiting) : '');
  badge('todo', openTodos().length ? String(openTodos().length) : '');
  badge('focus', running() ? clockText(left()).split(':')[0] + 'm' : '');
}

function paintOffline() {
  const box = $('offline');
  box.hidden = S.online !== false;
  if (box.hidden) return;
  box.replaceChildren(h('span', 'Computer not reachable. Showing what was last known.'),
    bridge?.connectionSettings ? h('button', { onclick: () => native('connectionSettings') }, 'Connection') : '');
}

// what the always-on display hides is redrawn when it goes
function redraw() {
  if (aod.aodOn()) { aod.update(new Date()); return; }
  views[view].update();
  paintBadges();
}

onChange((what) => {
  if (what === 'prefs') { applyLook(); tellOnBattery(); }
  if (what === 'online') paintOffline();
  if (what === 'timer') soon();
  redraw();
});

const tellOnBattery = () => native('setOnBattery', null, Number(pref('batteryOffMin')) || 0);
window.onAndroidPower = (json) => {
  const was = onBattery(), level = S.phone?.level, plugged = S.phone?.plugged;
  takePhonePower(json);
  if (S.phone && (S.phone.level !== level || S.phone.plugged !== plugged)) reportBattery();
  if (was !== onBattery()) soon();
};

// ------------------------------------------------------------------ what Alfred asked the panel to do
setActionRunner((a) => {
  if (a.type === 'open_view') {
    if (a.view === 'aod') { closeAssistant(); aod.enter('manual'); }
    else if (a.view === 'customise') { closeAssistant(); openCustomise(); }
    else { closeAssistant(); closeSession(); go(a.view); }
  } else if (a.type === 'start_focus') { start(a.minutes || Math.round(pref('focusMinutes'))); toast('Focus timer started'); }
  else if (a.type === 'set_look') {
    const value = a.value === 'true' ? true : a.value === 'false' ? false : a.key === 'aodBrightness' ? Number(a.value) : a.value;
    setPref(a.key, value);
  } else if (a.type === 'run_shortcut') runShortcut(a.id).then((ok) => toast(ok ? `Ran ${a.label}` : `${a.label} failed`, { bad: !ok }));
});
setApprovalWake(() => { aod.wake(); closeSheet(); });

// ------------------------------------------------------------------ the computer's state: live stream, else polling
let streamOn = false;
let streamedAt = 0;
let quiet = false; // the app asked the agent for a stream that only brings events and a beat
let seq = null;
let fails = 0;
let locked = false;
// a quiet stream sends a state every 10 s
const freshMs = () => (quiet ? 25_000 : 3000);
const streaming = () => streamOn && Date.now() - streamedAt < freshMs();
const idle = () => S.paused || document.hidden;

function handleEvent(e) {
  if (typeof e?.seq === 'number') {
    if (seq !== null && e.seq <= seq) return;
    seq = e.seq;
  }
  if (e.kind === 'approval' || e.kind === 'approval-done') loadApprovals();
  else if (e.kind === 'refresh') { loadConfig(); loadData(); loadWeather(true); }
  else if (e.kind === 'reload') location.reload();
  else if (e.kind === 'notify' && e.data?.title) { aod.wake(); toast([e.data.title, e.data.body].filter(Boolean).join(': '), { ms: 6000 }); }
}

function applyState(s) {
  setOnline(true);
  // the computer restarted: it counts events from 0 again
  if (seq !== null && s.evSeq !== undefined && s.evSeq < seq) seq = null;
  for (const e of s.events || []) handleEvent(e);
  if (seq === null && s.evSeq !== undefined) seq = s.evSeq;
  const keys = JSON.stringify([S.toggles, S.cycles]), sound = JSON.stringify([S.media, S.volume]);
  S.toggles = s.toggles || {};
  S.cycles = s.cycles || {};
  if (s.media !== undefined) S.media = s.media;
  if (s.audio) S.volume = s.audio;
  if (keys !== JSON.stringify([S.toggles, S.cycles])) emit('keys');
  else if (sound !== JSON.stringify([S.media, S.volume])) emit('media');
  if (s.cfgVersion !== undefined && S.configVersion !== undefined && s.cfgVersion !== S.configVersion) loadConfig();
  if ((s.sessionLocked === true) !== locked) { locked = s.sessionLocked === true; native('setHostLocked', null, locked); }
}

window.onAgentStream = (event, data) => {
  if (event === 'open') {
    streamOn = true;
    streamedAt = Date.now();
    fails = 0;
    if (aod.aodOn()) loadApprovals(); // one may have come while no stream was open
    return;
  }
  if (event === 'close') { streamOn = false; pollSoon(); return; }
  let d;
  try { d = JSON.parse(data); } catch (_) { return; }
  if (event === 'state') { streamedAt = Date.now(); applyState(d); }
  // the always-on display shows no more than the minute's reading has
  else if (event === 'work') { if (!aod.aodOn()) loadData(); }
  else if (event === 'event') handleEvent(d);
};

let pollTimer = null;
let polling = false;
async function poll() {
  clearTimeout(pollTimer);
  if (polling || idle()) return; // coming back starts it again
  polling = true;
  if (!streaming()) {
    // with the stream down a permission request is only found by asking
    if (aod.aodOn() && S.online !== false) loadApprovals();
    try {
      applyState(await api('/state' + (seq !== null ? '?ev=' + seq : ''), { timeout: 3000 }));
      fails = 0;
    } catch (e) {
      setOnline(false);
      fails++;
    }
  }
  polling = false;
  // a restarted agent is back in seconds; after that, less and less often. A live stream: look again when it could be stale
  const again = fails > 8 ? Math.min(10_000, 1000 * 2 ** (fails - 8)) : 1000;
  const wait = streaming() ? Math.max(500, streamedAt + freshMs() - Date.now() + 100)
    : aod.aodOn() ? Math.max(5000, again) : again;
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, wait);
}
function pollSoon() {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(poll, 300);
}

// ------------------------------------------------------------------ the app around the page
window.onAppPause = (paused) => {
  const was = S.paused;
  S.paused = !!paused;
  if (S.paused) { stopSpeech(); soon(); }
  else if (was) { aod.touched(); readPhonePower(); refresh(); soon(); poll(); }
};
document.addEventListener('visibilitychange', () => { soon(); poll(); });
window.onAndroidBack = () => {
  if (approvalOpen()) return; // a permission request is answered, never dismissed
  if (aod.wake()) return;
  if (closeAssistant() || closeCustomise() || closeSheet() || closeSession()) return;
  if (views[view].back?.()) return;
  go('home');
};
window.onAndroidKey = (key) => {
  if (aod.wake() || approvalOpen() || assistantOpen() || customiseOpen() || sessionOpen()) return;
  step(key === 'next' ? 1 : -1);
};
window.onAndroidTheme = () => { applyLook(); };
window.onWeatherLocation = () => loadWeather(true);
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', applyLook);

function gestures() {
  const main = $('main');
  let from = null;
  main.addEventListener('touchstart', (e) => {
    from = e.touches.length === 1 && !e.target.closest('input, .keys, .ap-detail') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, at: Date.now() } : null;
  }, { passive: true });
  main.addEventListener('touchend', (e) => {
    if (!from) return;
    const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
    if (Math.abs(dx) > 80 && Math.abs(dx) > 2 * Math.abs(dy) && Date.now() - from.at < 700) step(dx < 0 ? 1 : -1);
    from = null;
  }, { passive: true });
  for (const name of ['pointerdown', 'keydown', 'wheel', 'input']) window.addEventListener(name, () => aod.touched(), { passive: true, capture: true });
}

// ------------------------------------------------------------------ periodic work
function refresh() {
  loadData();
  loadConfig();
  loadApprovals();
  loadWeather();
}

function reportBattery() {
  if (!bridge?.battery || S.online === false) return;
  try {
    const b = JSON.parse(native('battery', '{}'));
    const usb = b.usb ? ['connected', 'configured', 'adb'].filter((k) => b.usb[k]).join(',') || 'none' : '';
    if (b.level >= 0) api(`/phone/battery?level=${b.level}&plugged=${!!b.plugged}&temp=${b.temp || 0}&source=${b.source || ''}&usb=${usb}&viewWidth=${window.innerWidth}&viewHeight=${window.innerHeight}`, { method: 'POST' }).catch(() => {});
  } catch (_) {}
}

// One timer: every second while the panel is being used, else only when something it shows can change.
let tickTimeout = null;
function soon() {
  clearTimeout(tickTimeout);
  tickTimeout = setTimeout(tick, 0);
}

function nextTick() {
  // ms until the focus timer's end
  const end = running() ? left() : Infinity;
  if (idle()) return end; // nobody sees the panel: only the timer's end matters
  if (!aod.aodOn()) return 1000;
  const minute = 60_000 - (Date.now() % 60_000);
  // the minutes left change on the timer's own minute
  return Math.min(minute, end, running() ? (end + 1000) % 60_000 || 60_000 : minute) + 20;
}

const asked = {};
/** True, and noted, when this was last done at least so long ago. */
function due(what, everyMs) {
  const now = Date.now();
  asked[what] ??= now;
  if (now - asked[what] < everyMs - 500) return false;
  asked[what] = now;
  return true;
}

function fetchDue() {
  const dark = aod.aodOn();
  if (due('data', dark ? 55_000 : 4000)) loadData();
  if (due('approvals', dark ? 55_000 : 5000) && S.online !== false) loadApprovals();
  // the chat is read only while its screen is in sight
  if (sessionOpen() && !dark && due('session', 2500)) loadSession();
  if (view === 'control' && !dark && due('media', 3000)) loadMedia();
  if (view === 'claude' && !dark && due('cloud', 60_000)) loadCloud();
  if (due('report', dark ? 300_000 : 30_000)) reportBattery();
  if (due('config', dark ? 600_000 : 60_000)) loadConfig();
  if (due('weather', dark ? 900_000 : 60_000)) loadWeather();
  if (due('redraw', dark ? 55_000 : 60_000)) { readPhonePower(); redraw(); }
}

let attention = false;
/** The app keeps the screen on, also on a low battery, while a request waits or the focus timer runs. */
function tellAttention() {
  const want = approvalOpen() || running();
  if (want === attention) return;
  attention = want;
  native('setAttention', null, want);
}

function tick() {
  clearTimeout(tickTimeout);
  const now = new Date();
  if (tickTimer()) { aod.wake(); go('focus'); toast('Time is up'); }
  if (!idle()) {
    // only a permission request keeps the display awake; a sheet left open must not burn in
    aod.schedule(now, approvalOpen());
    if (aod.aodOn()) aod.update(now);
    else {
      views[view].tick?.(now);
      if (running()) paintBadges();
    }
    fetchDue();
  }
  tellAttention();
  const wait = nextTick();
  clearTimeout(tickTimeout);
  if (Number.isFinite(wait)) tickTimeout = setTimeout(tick, wait);
}

aod.onAodChange((on) => {
  const want = on && !!bridge?.setQuietStream;
  if (want !== quiet) {
    quiet = want;
    native('setQuietStream', null, quiet);
  }
  if (!on) redraw();
  soon();
  pollSoon();
});

// ------------------------------------------------------------------ start
if (new URLSearchParams(location.search).has('preview')) {
  // the old layout editor's preview frame: this panel has no widget layout to preview
  document.body.replaceChildren(h('p.preview-note', 'Alfred has its own layout. This preview only applies to the old widget pages.'));
} else {
  applyLook();
  buildShell();
  gestures();
  // a page that was reloaded leaves nothing of the last one set in the app
  native('setQuietStream', null, false);
  native('setAttention', null, false);
  readPhonePower();
  go('home');
  applyShell();
  tellOnBattery();
  tick();
  refresh();
  poll();
  setTimeout(reportBattery, 5000);
}
window.__pbUp = true;
