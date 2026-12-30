// Talking to the computer: the panel's data, the to-do list, shortcuts, media and volume.
import { api, query, store, haptic, toast, native } from './core.js';
import { S, emit, takePrefs } from './state.js';

export const unreachable = (e) => !e.status || e.status >= 500;

export function setOnline(on) {
  if (S.online === on) return;
  S.online = on;
  emit('online');
}

let dataFlight = null;
export function loadData() {
  dataFlight ??= (async () => {
    try {
      const d = await api('/alfred', { timeout: 8000 });
      S.data = d;
      S.batteryAt = Date.now();
      takePrefs(d.prefs || {});
      // session titles and chat stay in memory; the cache for an offline start holds the list and the accounts' limits
      store.set('data', { todos: d.todos, accounts: (d.accounts || []).map((a) => ({ ...a, sessions: [] })), other: [], github: null });
      setOnline(true);
      emit('data');
    } catch (e) {
      // the app's proxy answers 502 while the computer can't be reached
      if (unreachable(e)) setOnline(false);
    } finally { dataFlight = null; }
  })();
  return dataFlight;
}

export async function loadConfig() {
  try {
    const r = await api('/config', { timeout: 6000 });
    const changed = JSON.stringify(S.config) !== JSON.stringify(r.config);
    S.config = r.config;
    S.configVersion = r.version;
    store.set('config', r.config);
    if (changed) { applyShell(); emit('config'); }
  } catch (_) {}
}

/** The settings of the app around the page, as the computer's settings page has them. */
export function applyShell() {
  const d = S.config?.display;
  if (!d) return;
  native('setVolumeKeys', null, d.volumeKeys !== false);
  native('setPinned', null, d.pin === true);
  native('setOrientation', null, ['portrait', 'auto'].includes(d.orientation) ? d.orientation : 'landscape');
  native('setHomeScreen', null, d.homeScreen === true);
  native('setCallScreen', null, d.callScreen === true);
  native('setStandby', null, d.standby || 'off', +(d.standbyGraceSec ?? 30));
}

export async function todo(op, params = {}) {
  haptic();
  try {
    const r = await api('/alfred/todo?' + query({ op, ...params }), { method: 'POST' });
    S.data = { ...(S.data || {}), todos: r.todos, canUndo: r.canUndo };
    emit('data');
    return true;
  } catch (e) {
    toast(S.online === false || unreachable(e) ? 'Not saved: the computer is not reachable' : 'That didn’t work', { bad: true });
    loadData();
    return false;
  }
}

export async function runShortcut(id, hold = false) {
  haptic();
  try {
    await api(`/run/${encodeURIComponent(id)}${hold ? '?hold=true' : ''}`, { method: 'POST', timeout: 8000 });
    return true;
  } catch (e) {
    toast(unreachable(e) ? 'The computer is not reachable' : e.message, { bad: true });
    return false;
  }
}

export async function loadMedia() {
  try {
    const r = await api('/media');
    S.media = r.media ?? null;
    emit('media');
  } catch (_) {}
}

export async function media(action) {
  haptic();
  try {
    const r = await api('/media/' + action, { method: 'POST' });
    if (r.media !== undefined) S.media = r.media;
    emit('media');
  } catch (_) { toast('The player didn’t respond', { bad: true }); }
}

export async function volume(params) {
  try {
    const r = await api('/volume?' + query(params), { method: 'POST' });
    S.volume = { ...(S.volume || {}), ...r };
    emit('media');
  } catch (_) { toast('Volume didn’t change', { bad: true }); }
}
