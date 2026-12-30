// The phone's battery, told by the app when it changes.
import { native } from './core.js';
import { S, emit } from './state.js';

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
