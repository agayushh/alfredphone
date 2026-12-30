// The two batteries: the phone's, told by the app when it changes, and the computer's, from GET /api/alfred.
import { h, native } from './core.js';
import { S, emit } from './state.js';

/** The computer's reading is shown only this long after it came. */
const LAPTOP_KEEPS_MS = 150_000;

/** {level, plugged, charging}, as the app's battery() and onAndroidPower give it. */
export function takePhonePower(json) {
  let b;
  try { b = JSON.parse(json); } catch (_) { return; }
  const next = typeof b?.level === 'number' && b.level >= 0
    ? { level: b.level, plugged: !!b.plugged, charging: !!b.charging } : null;
  if (JSON.stringify(next) === JSON.stringify(S.phone)) return;
  S.phone = next;
  emit('power');
}

export const readPhonePower = () => takePhonePower(native('battery', ''));

/** Unplugged, as far as the app says; a panel outside the app counts as plugged in. */
export const onBattery = () => !!S.phone && !S.phone.plugged;

/** The readings that can be shown now: a missing or old one is left out. */
export function batteries(now = Date.now()) {
  const list = [];
  if (S.phone) list.push({ label: 'Phone', percent: S.phone.level, mark: S.phone.charging ? 'charging' : S.phone.plugged ? 'plugged' : '' });
  const pc = S.data?.battery;
  if (pc && S.online !== false && now - S.batteryAt < LAPTOP_KEEPS_MS)
    list.push({ label: 'Laptop', percent: pc.percent, mark: pc.status === 'charging' ? 'charging' : pc.status === 'plugged' ? 'plugged' : '' });
  return list;
}

const MARKS = { charging: 'M13 2 4 14h7l-1 8 9-12h-7z', plugged: 'M9 2v5h2V2zm4 0v5h2V2zM6 8v4a6 6 0 0 0 5 5.900V22h2v-4.100A6 6 0 0 0 18 12V8z' };
function mark(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'mark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', kind === 'charging' ? 'charging' : 'plugged in');
  svg.dataset.mark = kind;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', MARKS[kind]);
  svg.append(path);
  return svg;
}

/** Fills an element with the readings, only when they changed. */
export function paintBatteries(el, list) {
  const signature = JSON.stringify(list);
  if (el.dataset.sig === signature) return;
  el.dataset.sig = signature;
  el.hidden = !list.length;
  el.replaceChildren(...list.map((b) => h('span.battery', { 'data-battery': b.label.toLowerCase() },
    h('span', b.label), h('strong', `${b.percent}%`), b.mark ? mark(b.mark) : null)));
}
