// The look, chosen on the phone. Every choice is a preference kept by the computer and cached on the phone.
import { h, icon, haptic, bridge, native } from './core.js';
import { S, pref, setPref, onChange } from './state.js';
import { loadWeather } from './weather.js';

const SECTIONS = { clock: 'Clock', weather: 'Weather', github: 'Pull requests', accounts: 'Claude accounts', attention: 'Sessions', todos: 'To-do' };

let body = null;
export const customiseOpen = () => !document.getElementById('customise').hidden;
export function closeCustomise() {
  if (!customiseOpen()) return false;
  document.activeElement?.blur?.();
  document.getElementById('customise').hidden = true;
  return true;
}
export function openCustomise() {
  const box = document.getElementById('customise');
  if (!body) {
    body = h('div.custom-body');
    box.replaceChildren(h('div.custom-page', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Customise' },
      h('header', h('h2', 'Customise'), h('button.btn.primary', { onclick: () => closeCustomise() }, 'Done')), body));
  }
  box.hidden = false;
  render();
}

const choose = (key, value) => { haptic(); setPref(key, value); };

function segmented(key, options) {
  return h('div.segmented', { role: 'group' }, options.map(([value, label]) =>
    h('button', { 'data-pref': key, 'data-value': String(value), 'aria-pressed': String(pref(key) === value), onclick: () => choose(key, value) }, label)));
}
const toggle = (key, label) => h('button.switch', { role: 'switch', 'data-pref': key, 'aria-checked': String(!!pref(key)), onclick: () => choose(key, !pref(key)) },
  h('span', label), h('span.knob', { 'aria-hidden': 'true' }));
const row = (label, ...control) => h('div.set-row', h('span.set-label', label), h('div.set-control', control));
const group = (title, ...rows) => h('section.set-group', h('h3', title), h('div.set-rows', rows.filter(Boolean)));

function swatches(key, values) {
  return h('div.swatches', values.map(([value, label]) => h('button.swatch', {
    'data-pref': key, 'data-value': value, 'data-swatch': value, 'aria-label': label, 'aria-pressed': String(pref(key) === value), onclick: () => choose(key, value),
  }, h('span'), h('small', label))));
}

function sections() {
  const on = String(pref('homeSections')).split(',').filter((k) => SECTIONS[k]);
  const all = on.concat(Object.keys(SECTIONS).filter((k) => !on.includes(k)));
  const save = (list) => choose('homeSections', list.join(','));
  const move = (k, by) => {
    const list = [...on], i = list.indexOf(k), j = i + by;
    if (i < 0 || j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    save(list);
  };
  return h('ul.sections', all.map((k) => {
    const shown = on.includes(k), i = on.indexOf(k);
    return h('li', { 'data-section': k },
      h('button.switch', { role: 'switch', 'aria-checked': String(shown), onclick: () => save(shown ? on.filter((x) => x !== k) : [...on, k]) },
        h('span', SECTIONS[k]), h('span.knob', { 'aria-hidden': 'true' })),
      h('button.btn.round', { onclick: () => move(k, -1), disabled: !shown || i === 0, 'aria-label': `Move ${SECTIONS[k]} up` }, icon('up')),
      h('button.btn.round', { onclick: () => move(k, 1), disabled: !shown || i === on.length - 1, 'aria-label': `Move ${SECTIONS[k]} down` }, icon('down')));
  }));
}

function textPref(key, placeholder) {
  const input = h('input', { type: 'text', maxlength: '20', value: pref(key), placeholder, 'data-pref': key, 'aria-label': placeholder,
    onchange: () => setPref(key, input.value.trim()) });
  return input;
}

function timePref(key, label) {
  const input = h('input', { type: 'time', value: pref(key), 'data-pref': key, 'aria-label': label, onchange: () => { if (input.value) setPref(key, input.value); } });
  return input;
}

/** The app's own switch, kept on the phone: prompts while this panel is not in front. Missing in a browser or an older app. */
function promptAlerts() {
  let now = null;
  try { now = JSON.parse(native('promptAlerts', 'null')); } catch (_) {}
  if (!now) return [];
  return [group('Prompts',
    h('button.switch', { role: 'switch', 'data-app': 'promptAlerts', 'aria-checked': String(!!now.on), onclick: () => {
      haptic();
      native('setPromptAlerts', null, !now.on);
      render();
    } }, h('span', 'Notify me when Alfred is not open'), h('span.knob', { 'aria-hidden': 'true' })),
    now.on && !now.allowed ? h('p.hint.warn', 'Notifications are off for Alfred. Allow them in Android’s settings for this app.') : null,
    h('p.hint', 'Claude Code’s prompts come as notifications while another app or a dark screen is in front. Ordinary ones can be allowed or denied there; '
      + 'a high-risk one opens Alfred. Allow needs an unlocked phone. Android shows a small permanent notification for the connection.'),
    now.on ? toggle('noticeFinished', 'Tell me when Claude finishes') : null,
    now.on ? h('p.hint', 'When a turn of a minute or more ends, or an error stops one. Claude’s last words come along only if the computer shows conversations on the phone.') : null,
    now.on ? toggle('noticeHealth', 'Tell me when the computer needs me') : null,
    now.on ? h('p.hint', 'Its disk is almost full, its charger loses power, its battery runs low, or it can’t be reached for ten minutes or more.') : null)];
}
window.onPromptAlerts = () => render();

const faces = [['digital', 'Bold'], ['thin', 'Thin'], ['analog', 'Analog'], ['stacked', 'Stacked']];

function render() {
  if (!customiseOpen()) return;
  // a field being typed in is not replaced
  if (body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && document.activeElement.type !== 'range') return;
  const extra = (S.data?.accounts || []).filter((a) => a.id !== 'claude');
  const assistant = pref('assistantAccount') || S.data?.assistant?.account || 'claude';
  const brightness = h('input.slider', { type: 'range', min: '0.01', max: '0.6', step: '0.01', value: String(pref('aodBrightness')), 'aria-label': 'Always-on brightness',
    onchange: () => setPref('aodBrightness', Number(brightness.value)) });
  const scroll = body.scrollTop;
  body.replaceChildren(
    group('Look',
      row('Theme', segmented('theme', [['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']])),
      row('Accent', swatches('accent', [['vermilion', 'Vermilion'], ['cobalt', 'Cobalt'], ['moss', 'Moss'], ['plum', 'Plum'], ['ochre', 'Ochre'], ['ink', 'Ink']])),
      row('Background', segmented('bg', [['paper', 'Paper'], ['plain', 'Plain'], ['tint', 'Tinted']])),
      row('Density', segmented('density', [['comfortable', 'Roomy'], ['compact', 'Compact']])),
      row('Corners', segmented('radius', [['sharp', 'Sharp'], ['soft', 'Soft'], ['round', 'Round']]))),
    group('Clock',
      row('Face', segmented('clockFace', faces)),
      row('Hours', segmented('hour24', [['auto', 'As phone'], ['24', '24 h'], ['12', '12 h']])),
      toggle('seconds', 'Show seconds')),
    group('Home', sections()),
    group('Always-on display',
      row('Face', segmented('aodFace', faces)),
      row('Size', segmented('aodSize', [['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']])),
      row('Colour', swatches('aodColor', [['white', 'White'], ['warm', 'Warm'], ['green', 'Green'], ['blue', 'Blue'], ['red', 'Red'], ['accent', 'Accent']])),
      row('Brightness', brightness),
      toggle('aodDate', 'Date'), toggle('aodWeather', 'Weather'), toggle('aodUsage', 'Claude usage'), toggle('aodTodo', 'Next to-do'), toggle('aodBattery', 'Battery levels'),
      row('Start when idle', segmented('aodIdleSec', [[0, 'Never'], [60, '1 min'], [300, '5 min'], [900, '15 min']])),
      toggle('aodNight', 'Night schedule'),
      row('From / to', timePref('aodNightStart', 'Night starts'), timePref('aodNightEnd', 'Night ends'))),
    ...promptAlerts(),
    group('On battery',
      row('Screen', segmented('batteryOffMin', [[0, 'Keep clock on'], [5, 'Off after 5 min'], [15, '15 min'], [30, '30 min']])),
      h('p.hint', 'Unplugged, the clock comes after 30 seconds, very dim. At 20% or less the screen may turn off.')),
    group('Accounts and Alfred',
      row('First account', textPref('accountDefaultLabel', 'Company')),
      row('Second account', textPref('accountExtraLabel', extra[0]?.label || 'Personal')),
      row('Alfred runs on', h('div.segmented', (S.data?.accounts || []).map((a) =>
        h('button', { 'aria-pressed': String(assistant === a.id), onclick: () => choose('assistantAccount', a.id) }, a.label))))),
    group('This phone',
      bridge?.connectionSettings ? h('button.btn.quiet', { onclick: () => native('connectionSettings') }, 'Connection settings') : null,
      S.data?.local ? h('a.btn.quiet', { href: '/advanced' }, 'Advanced settings') : h('p.hint', 'Shortcuts and integrations are set up on the computer, under /advanced.')));
  body.scrollTop = scroll;
}

onChange((what) => {
  if (what === 'prefs' || what === 'data') render();
  if (what === 'config') loadWeather(true);
});
