// Alfred: the desk panel. Boot, navigation, the live stream and what the Android shell calls.
import { api, h, icon, bridge, native, haptic, toast } from './core.js';
import { S, pref, applyLook, onChange, emit, setPref } from './state.js';
import { loadData, loadConfig, loadMedia, runShortcut, setOnline, applyShell } from './data.js';
import { createViews, allSessions, openTodos, clockText } from './views.js';
import { loadApprovals, setApprovalWake, approvalOpen } from './approvals.js';
import { openAssistant, closeAssistant, assistantOpen, setActionRunner, dictate, stopSpeech } from './assistant.js';
import { openCustomise, closeCustomise, customiseOpen } from './customise.js';
import * as aod from './aod.js';
import { loadWeather } from './weather.js';
import { T, running, left, start, tickTimer } from './focus.js';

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

function redraw() {
  views[view].update();
  paintBadges();
  aod.update(new Date());
}

onChange((what) => {
  if (what === 'prefs') applyLook();
  if (what === 'online') paintOffline();
  redraw();
});

// ------------------------------------------------------------------ what Alfred asked the panel to do
setActionRunner((a) => {
  if (a.type === 'open_view') {
    if (a.view === 'aod') { closeAssistant(); aod.enter('manual'); }
    else if (a.view === 'customise') { closeAssistant(); openCustomise(); }
    else { closeAssistant(); go(a.view); }
  } else if (a.type === 'start_focus') { start(a.minutes || Math.round(pref('focusMinutes'))); toast('Focus timer started'); }
  else if (a.type === 'set_look') {
    const value = a.value === 'true' ? true : a.value === 'false' ? false : a.key === 'aodBrightness' ? Number(a.value) : a.value;
    setPref(a.key, value);
  } else if (a.type === 'run_shortcut') runShortcut(a.id).then((ok) => toast(ok ? `Ran ${a.label}` : `${a.label} failed`, { bad: !ok }));
});
setApprovalWake(() => { aod.wake(); closeSheet(); });

// ------------------------------------------------------------------ the computer's state: live stream, else polling
let streamOn = false;
let lastStateAt = 0;
let seq = null;
let fails = 0;
let locked = false;
const streaming = () => streamOn && Date.now() - lastStateAt < 3000;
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
  lastStateAt = Date.now();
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
  if (event === 'open') { streamOn = true; fails = 0; return; }
  if (event === 'close') { streamOn = false; return; }
  let d;
  try { d = JSON.parse(data); } catch (_) { return; }
  if (event === 'state') applyState(d);
  else if (event === 'work') loadData();
  else if (event === 'event') handleEvent(d);
};

let pollTimer = null;
async function poll() {
  clearTimeout(pollTimer);
  if (!idle() && !streaming()) {
    try {
      applyState(await api('/state' + (seq !== null ? '?ev=' + seq : ''), { timeout: 3000 }));
      fails = 0;
    } catch (e) {
      setOnline(false);
      fails++;
    }
  }
  // a restarted agent is back in seconds; after that, less and less often
  pollTimer = setTimeout(poll, fails > 8 ? Math.min(10_000, 1000 * 2 ** (fails - 8)) : 1000);
}

// ------------------------------------------------------------------ the app around the page
window.onAppPause = (paused) => {
  const was = S.paused;
  S.paused = !!paused;
  if (S.paused) stopSpeech();
  else if (was) { aod.touched(); refresh(); poll(); }
};
window.onAndroidBack = () => {
  if (approvalOpen()) return; // a permission request is answered, never dismissed
  if (aod.wake()) return;
  if (closeAssistant() || closeCustomise() || closeSheet()) return;
  if (views[view].back?.()) return;
  go('home');
};
window.onAndroidKey = (key) => {
  if (aod.wake() || approvalOpen() || assistantOpen() || customiseOpen()) return;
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
  for (const name of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(name, () => aod.touched(), { passive: true, capture: true });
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

let beat = 0;
function second() {
  const now = new Date();
  if (tickTimer()) { aod.wake(); go('focus'); toast('Time is up'); }
  // only a permission request keeps the display awake; a sheet left open must not burn in
  const busy = approvalOpen();
  aod.schedule(now, busy);
  if (aod.aodOn()) aod.update(now);
  else {
    views[view].tick?.(now);
    if (running()) paintBadges();
  }
  beat++;
  if (idle()) return;
  if (beat % (aod.aodOn() ? 20 : 4) === 0) loadData();
  if (beat % 5 === 0 && S.online !== false) loadApprovals();
  if (beat % 3 === 0 && view === 'control' && !aod.aodOn()) loadMedia();
  if (beat % 30 === 0) reportBattery();
  if (beat % 60 === 0) { loadConfig(); loadWeather(); redraw(); }
}

// ------------------------------------------------------------------ start
if (new URLSearchParams(location.search).has('preview')) {
  // the old layout editor's preview frame: this panel has no widget layout to preview
  document.body.replaceChildren(h('p.preview-note', 'Alfred has its own layout. This preview only applies to the old widget pages.'));
} else {
  applyLook();
  buildShell();
  gestures();
  go('home');
  applyShell();
  second();
  setInterval(second, 1000);
  refresh();
  poll();
  setTimeout(reportBattery, 5000);
}
window.__pbUp = true;
