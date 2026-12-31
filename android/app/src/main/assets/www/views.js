// The five views. Each builds its frame once and then redraws only the parts whose data changed, so a field being typed
// in is never replaced.
import { api, h, icon, dueLabel, until, ago, haptic, API, toast } from './core.js';
import { S, pref, hour12, setPref } from './state.js';
import { todo, runShortcut, media, volume, loadData } from './data.js';
import { createClock, longDate } from './clock.js';
import { freshWeather } from './weather.js';
import { T, left, running, start, pause, reset, minutesFor } from './focus.js';
import { batteries, paintBatteries } from './battery.js';
import { cloudColumn } from './cloud.js';
import { newSession } from './start.js';

/** The agent's quota error for a person: a network failure is one short sentence, not the exception's text. */
const quotaNote = (e) => !e ? '' : /timeout|canceled|cancelled|could not connect|name or service|network|connection/i.test(e)
  ? 'Couldn’t reach Claude just now.' : e;
/** "Max · Max 20x" says Max twice: the more exact half is enough. */
const planName = (plan) => { const [a, b] = (plan || '').split(' · '); return b?.startsWith(a) ? b : plan || ''; };

const drawn = new WeakMap();
/** Replaces an element's children only when what they are made from changed. */
export function fill(el, signature, make) {
  const s = JSON.stringify(signature);
  if (drawn.get(el) === s) return;
  drawn.set(el, s);
  el.replaceChildren(...[make()].flat(Infinity).filter(Boolean));
}

export const todos = () => S.data?.todos || [];
export const openTodos = () => todos().filter((t) => !t.done)
  .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.createdAt - b.createdAt);
export const accounts = () => S.data?.accounts || [];

export const level = (p) => (p >= 90 ? 'critical' : p >= 75 ? 'warning' : 'normal');
export const fiveHour = (a) => a.limits.find((l) => l.windowSec === 18000) || null;
export const weekly = (a) => a.limits.find((l) => l.windowSec === 604800 && l.label === 'Weekly')
  || a.limits.find((l) => l.windowSec === 604800) || null;
const limitName = (l) => (l.windowSec === 18000 ? '5-hour' : l.label);

export function meter(percent) {
  const p = Math.max(0, Math.min(100, percent));
  return h('span.meter', { 'data-level': level(p), role: 'img', 'aria-label': `${Math.round(p)} percent used` },
    h('span', { style: `width:${p}%` }));
}

export const statusWord = (s) => (s.status === 'waiting' ? 'Needs you' : s.status === 'busy' ? 'Working'
  : s.status === 'shell' ? 'In shell' : 'Idle');
export const sessionName = (s) => s.title || (s.name && s.name !== s.project ? s.name : '') || s.project || s.tool;
const rank = { waiting: 0, busy: 1, shell: 2, idle: 3 };
const byStatus = (a, b) => (rank[a.status] ?? 4) - (rank[b.status] ?? 4) || b.since - a.since;

/** Sessions of every account, the ones waiting for you first. */
export function allSessions() {
  return accounts().flatMap((a) => a.sessions.map((s) => ({ ...s, account: a.label })))
    .concat((S.data?.other || []).map((s) => ({ ...s, account: s.tool }))).sort(byStatus);
}

/** A Claude Code session opens its screen; other agents' sessions have none. */
function sessionRow(s, showAccount, open) {
  const cells = [h('span.dot', { 'aria-hidden': 'true' }),
    h('span.session-main',
      h('span.session-title', sessionName(s)),
      h('span.session-sub', [showAccount ? s.account : null, s.title || showAccount ? s.project : null,
        s.status === 'waiting' && s.waitingFor ? s.waitingFor : s.status === 'busy' ? s.activity : null].filter(Boolean).join(' · '))),
    h('span.session-state', statusWord(s), h('small', s.since ? ago(s.since).replace(' ago', '') : ''))];
  return h('li.session', { 'data-status': s.status }, s.tool === 'claude' ? h('button.session-open', { onclick: () => open(s) }, cells) : cells);
}

export function githubLine() {
  const g = S.data?.github;
  if (!g) return null;
  if (g.error && !g.reviewRequests?.length && !g.myPrs?.length) return { error: true, parts: ['GitHub: ' + g.error] };
  const failing = g.myPrs.filter((p) => ['FAILURE', 'ERROR'].includes(p.ci)).length;
  return { failing, review: g.reviewRequests.length, mine: g.myPrs.length, parts: [] };
}

export function todoRow(t, { editable = false, onEdit = null } = {}) {
  const due = t.due && !t.done ? dueLabel(t.due) : null;
  return h('li.todo', { 'data-done': t.done, 'data-id': t.id },
    h('button.check', { role: 'checkbox', 'aria-checked': String(t.done), 'aria-label': (t.done ? 'Reopen ' : 'Complete ') + t.text,
      onclick: () => todo('toggle', { id: t.id }) }, icon('check')),
    editable ? h('button.todo-text', { onclick: () => onEdit(t) }, t.text) : h('span.todo-text', t.text),
    due ? h('span.due', { 'data-late': due.late }, due.text) : null);
}

// ------------------------------------------------------------------ Home
function homeView(go, actions) {
  const clock = createClock();
  const date = h('p.date'), weather = h('p.weather'), github = h('button.github', { onclick: () => toggleGitHub(true) });
  const acc = h('section.home-block.home-accounts', { 'aria-label': 'Claude accounts' });
  const attention = h('section.home-block.home-attention', { 'aria-label': 'Sessions' });
  const next = h('section.home-block.home-todos', { 'aria-label': 'To-do' });
  const pairing = h('div.pairing');
  const lead = h('div.home-lead'), rest = h('div.home-rest');
  const levels = h('p.home-batteries', { hidden: true });
  const tools = h('div.home-tools',
    h('button.tool', { onclick: () => actions.sleep(), 'aria-label': 'Always-on display' }, icon('moon')),
    h('button.tool', { onclick: () => actions.customise(), 'aria-label': 'Customise' }, icon('sliders')),
    levels);
  const el = h('div.view.view-home', lead, rest, tools);
  const heroClock = h('div.hero-clock', clock.el, date);
  const parts = { clock: heroClock, weather, github, accounts: acc, attention, todos: next };
  const leadKeys = ['clock', 'weather', 'github'];

  function toggleGitHub() {
    const g = S.data?.github;
    if (!g) return;
    actions.openSheet('Pull requests', h('div.pr-lists', [['Waiting for your review', g.reviewRequests], ['Yours', g.myPrs]].map(([title, list]) =>
      h('section', h('h3', title), list.length ? h('ul', list.map((p) => h('li.pr',
        h('span.pr-title', p.title),
        h('span.pr-sub', `${p.repo} #${p.number}`, p.ci ? h('span.ci', { 'data-ci': p.ci },
          p.ci === 'SUCCESS' ? 'checks passed' : p.ci === 'PENDING' || p.ci === 'EXPECTED' ? 'checks running' : 'checks failing') : null))))
        : h('p.empty', 'None'))))); 
  }

  let order = '';
  function arrange() {
    const chosen = String(pref('homeSections')).split(',').filter((k) => parts[k]);
    const signature = chosen.join() + (S.data?.pendingUsb?.length ? 'p' : '');
    if (signature === order) return;
    order = signature;
    lead.replaceChildren(...chosen.filter((k) => leadKeys.includes(k)).map((k) => parts[k]));
    rest.replaceChildren(...(S.data?.pendingUsb?.length ? [pairing] : []), ...chosen.filter((k) => !leadKeys.includes(k)).map((k) => parts[k]));
    // the column whose section comes first stands on the left
    el.classList.toggle('flip', chosen.length > 0 && !leadKeys.includes(chosen[0]));
    el.classList.toggle('no-lead', lead.childElementCount === 0);
    el.classList.toggle('no-rest', rest.childElementCount === 0);
  }

  return {
    el,
    tick(now) {
      clock.update(now, { face: pref('clockFace'), twelve: hour12(), seconds: pref('seconds') });
      date.textContent = longDate(now);
    },
    update() {
      arrange();
      paintBatteries(levels, batteries());
      const w = freshWeather();
      fill(weather, w, () => w ? [h('strong', `${w.temp}°`), h('span', w.text),
        h('small', `${w.city ? w.city + ' · ' : ''}${w.high}° / ${w.low}°${w.rain >= 30 ? ` · ${w.rain}% rain` : ''}`)] : h('small', 'No weather yet'));
      const g = githubLine();
      github.hidden = !g;
      fill(github, g, () => !g ? [] : g.error ? h('span', g.parts[0]) : [
        h('span', { 'data-hot': g.review > 0 }, h('strong', String(g.review)), ' to review'),
        h('span', h('strong', String(g.mine)), ' open'),
        h('span', { 'data-bad': g.failing > 0 }, h('strong', String(g.failing)), ' failing')]);

      const list = accounts();
      fill(acc, [list.map((a) => [a.label, a.limits, a.error, a.stale])], () => list.length ? list.map((a) => h('button.account-line',
        { onclick: () => go('claude'), 'aria-label': `${a.label} account` },
        h('span.account-name', a.label),
        [['5 h', fiveHour(a)], ['Week', weekly(a)]].map(([name, l]) => h('span.gauge', h('span.gauge-name', name), meter(l?.percent ?? 0),
          h('span.gauge-value', { 'data-level': l ? level(l.percent) : null }, l ? `${Math.round(l.percent)}%` : '—'))),
        a.error && !a.limits.length ? h('span.account-note', quotaNote(a.error)) : null))
        : h('p.empty', 'Claude accounts appear once the computer answers.'));

      const live = allSessions();
      const needs = live.filter((s) => s.status === 'waiting'), working = live.filter((s) => s.status === 'busy');
      const show = (needs.length ? needs : working).slice(0, 2);
      fill(attention, [needs.length, working.length, live.length, show.map((s) => [s.id, sessionName(s), s.status, s.waitingFor, s.account, s.activity])], () => [
        h('button.block-title', { onclick: () => go('claude') },
          needs.length ? h('span.hot', `${needs.length} ${needs.length === 1 ? 'session needs' : 'sessions need'} you`)
            : h('span', working.length ? `${working.length} working` : live.length ? 'All sessions idle' : 'No sessions running')),
        show.length ? h('ul.sessions', show.map((s) => sessionRow(s, true, actions.openSession))) : null]);

      const open = openTodos();
      // as many lines as fit under what else is showing, without scrolling
      const lines = Math.max(1, 3 - Math.max(0, show.length - 1) - (S.online === false ? 1 : 0));
      fill(next, [open.slice(0, lines), open.length], () => [
        h('button.block-title', { onclick: () => go('todo') }, open.length ? `To-do · ${open.length} open` : 'Nothing to do'),
        h('ul.todos', open.slice(0, lines).map((t) => todoRow(t)))]);

      const usb = S.data?.pendingUsb || [];
      fill(pairing, usb, () => usb.map((serial) => h('div.pair',
        h('span', h('strong', 'A phone is waiting on USB'), h('small', serial)),
        h('button.btn.primary', { onclick: async () => {
          try { await api('/settings/usb-trust?serial=' + encodeURIComponent(serial), { method: 'POST' }); toast('Phone trusted'); loadData(); }
          catch (e) { toast(e.message || 'Could not trust it', { bad: true }); }
        } }, 'Trust'))));
    },
  };
}

// ------------------------------------------------------------------ Claude
function claudeView(actions) {
  const el = h('div.view.view-claude');
  return {
    el,
    update() {
      const list = accounts(), other = S.data?.other || [];
      // reset countdowns move once a minute
      fill(el, [list, other, S.cloud, Math.floor(Date.now() / 60000)], () => {
        if (!list.length) return h('p.empty', 'Claude accounts appear once the computer answers.');
        const columns = list.map((a) => {
          const main = [fiveHour(a), weekly(a)].filter(Boolean);
          const more = a.limits.filter((l) => !main.includes(l));
          return h('section.account', { 'aria-label': a.label },
            h('header', h('h2', a.label), h('span.plan', planName(a.plan)),
              h('button.btn.quiet', { onclick: () => newSession(a, actions), 'aria-label': `New session on ${a.label}` }, 'New')),
            main.length ? h('div.limits', main.map((l) => h('div.limit',
              h('span.limit-name', limitName(l)),
              h('span.limit-value', { 'data-level': level(l.percent) }, String(Math.round(l.percent)), h('small', '%')),
              meter(l.percent),
              h('span.limit-reset', l.resetsAt ? `resets in ${until(l.resetsAt)}` : 'not started'))))
              : h('p.account-note', quotaNote(a.error) || 'No usage reading yet'),
            more.length ? h('ul.more-limits', more.map((l) => h('li', h('span', l.label), meter(l.percent), h('span', `${Math.round(l.percent)}%`)))) : null,
            a.limits.length && (a.error || a.stale) ? h('p.account-note', a.updatedAt ? `${a.error ? quotaNote(a.error) + ' ' : ''}Last read ${ago(a.updatedAt)}.` : quotaNote(a.error)) : null,
            a.sessions.length ? h('ul.sessions', [...a.sessions].sort(byStatus).map((s) => sessionRow({ ...s, account: a.label }, false, actions.openSession)))
              : h('p.empty', 'No sessions running'));
        });
        if (other.length) columns.push(h('section.account.account-other', h('header', h('h2', 'Other agents')),
          h('ul.sessions', [...other].sort(byStatus).map((s) => sessionRow({ ...s, account: s.tool }, true)))));
        columns.push(cloudColumn(actions.openSheet));
        return columns;
      });
    },
  };
}

// ------------------------------------------------------------------ To-do
function todoView(go, actions) {
  const input = h('input', { type: 'text', maxlength: '500', placeholder: 'Add a to-do', 'aria-label': 'New to-do', enterkeyhint: 'done' });
  const form = h('form.add', { onsubmit: async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (text && await todo('add', { text })) input.value = '';
  } }, input, h('button.btn.primary', { type: 'submit' }, 'Add'),
  h('button.btn.round', { onclick: () => actions.dictate(input), 'aria-label': 'Speak a to-do' }, icon('mic')));
  const list = h('ul.todos.todo-list'), foot = h('div.todo-foot');
  const el = h('div.view.view-todo', form, list, foot);
  let editing = null, showDone = false;

  function editor(t) {
    const text = h('input', { type: 'text', maxlength: '500', value: t.text, 'aria-label': 'To-do text' });
    const date = h('input', { type: 'date', value: (t.due || '').slice(0, 10), 'aria-label': 'Due date' });
    const close = () => { editing = null; drawn.delete(list); view.update(); };
    return h('li.todo.editing', h('form', { onsubmit: async (e) => {
      e.preventDefault();
      if (text.value.trim() && text.value !== t.text) await todo('rename', { id: t.id, text: text.value });
      if (date.value !== (t.due || '').slice(0, 10)) await todo('due', { id: t.id, due: date.value });
      close();
    } }, text, date, h('button.btn.primary', { type: 'submit' }, 'Save'),
    h('button.btn.deny', { onclick: async () => {
      editing = null;
      if (await todo('remove', { id: t.id })) toast('Removed', { action: () => todo('undo'), label: 'Undo' });
      close();
    } }, 'Remove'),
    h('button.btn.round', { onclick: close, 'aria-label': 'Cancel' }, icon('close'))));
  }

  const view = {
    el,
    back() { if (!editing) return false; editing = null; drawn.delete(list); view.update(); return true; },
    update() {
      const open = openTodos(), done = todos().filter((t) => t.done).sort((a, b) => b.doneAt - a.doneAt);
      // the list is not redrawn under a field being edited unless that line is gone
      if (editing && list.querySelector('.editing') && todos().some((t) => t.id === editing)) return;
      editing = null;
      const onEdit = (t) => { editing = t.id; drawn.delete(list); fill(list, ['edit', t.id], () => rows(open, done, onEdit)); };
      fill(list, [open, showDone ? done : done.length, new Date().toDateString()], () => rows(open, done, onEdit));
      fill(foot, [done.length, showDone, !!S.data?.canUndo], () => [
        done.length ? h('button.btn.quiet', { onclick: () => { showDone = !showDone; view.update(); } }, showDone ? 'Hide done' : `Show ${done.length} done`) : null,
        done.length ? h('button.btn.quiet', { onclick: async () => {
          if (await todo('clear-done')) toast('Cleared', { action: () => todo('undo'), label: 'Undo' });
        } }, 'Clear done') : null,
        S.data?.canUndo ? h('button.btn.quiet', { onclick: () => todo('undo') }, 'Undo remove') : null]);
    },
  };
  function rows(open, done, onEdit) {
    const shown = showDone ? open.concat(done) : open;
    if (!shown.length) return h('li.empty', 'Nothing to do. Add a line above, or ask Alfred.');
    return shown.map((t) => (t.id === editing ? editor(t) : todoRow(t, { editable: true, onEdit })));
  }
  return view;
}

// ------------------------------------------------------------------ Control
function keyFace(s, lit) {
  const art = h('span.key-art', s.icon || (s.label || s.id).slice(0, 1).toUpperCase());
  if (s.iconRev !== null && s.iconRev !== undefined) {
    const img = h('img', { alt: '', src: `${API}/shortcuts/icon?id=${encodeURIComponent(s.id)}&v=${encodeURIComponent(s.iconRev)}${s.iconUpload ? '&upload=true' : ''}` });
    img.addEventListener('load', () => art.replaceChildren(img));
  }
  return [art, h('span.key-label', s.label || s.id), lit ? h('span.key-on', 'On') : null];
}

function controlView() {
  const keys = h('div.keys');
  const art = h('div.art'), title = h('p.track'), artist = h('p.artist');
  const play = h('button.btn.round.big', { onclick: () => media('playpause'), 'aria-label': 'Play or pause' });
  const slider = h('input.slider', { type: 'range', min: '0', max: '100', step: '1', 'aria-label': 'Volume' });
  const value = h('span.volume-value');
  const mute = h('button.btn.round', { onclick: () => { haptic(); volume({ op: 'mute' }); } });
  let sliding = false, sendAt = 0;
  slider.addEventListener('input', () => {
    sliding = true;
    value.textContent = slider.value;
    if (Date.now() - sendAt > 150) { sendAt = Date.now(); volume({ level: slider.value }); }
  });
  slider.addEventListener('change', () => { sliding = false; volume({ level: slider.value }); });
  const el = h('div.view.view-control',
    h('section.keys-wrap', { 'aria-label': 'Shortcuts' }, keys),
    h('section.player', { 'aria-label': 'Media' },
      h('div.now', art, h('div.now-text', title, artist)),
      h('div.transport',
        h('button.btn.round', { onclick: () => media('prev'), 'aria-label': 'Previous' }, icon('prev')), play,
        h('button.btn.round', { onclick: () => media('next'), 'aria-label': 'Next' }, icon('next'))),
      h('div.volume', mute, slider, value)));
  let folder = null;

  const view = {
    el,
    back() { if (!folder) return false; folder = null; view.update(); return true; },
    update() {
      const all = S.config?.shortcuts || [];
      const inFolder = new Set(all.flatMap((s) => s.folder || []));
      const open = folder && all.find((s) => s.id === folder);
      const shown = open ? open.folder.map((id) => all.find((s) => s.id === id)).filter(Boolean) : all.filter((s) => !inFolder.has(s.id));
      fill(keys, [folder, shown, shown.map((s) => [S.toggles[s.id], S.cycles[s.id]])], () => [
        open ? h('button.key.key-back', { onclick: () => view.back() }, h('span.key-art', icon('back')), h('span.key-label', 'Back')) : null,
        shown.length ? shown.map((s) => {
          const face = (s.cycle && all.find((k) => k.id === S.cycles[s.id])) || s;
          const button = h('button.key', { 'data-on': s.toggle && S.toggles[s.id] ? true : null, style: `--key:${s.color || 'currentColor'}` },
            keyFace(face, s.toggle && S.toggles[s.id]));
          let timer = null, held = false;
          button.addEventListener('pointerdown', () => {
            held = false;
            if (s.hold) timer = setTimeout(() => { held = true; runShortcut(s.id, true); }, 600);
          });
          for (const end of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(end, () => clearTimeout(timer));
          button.addEventListener('click', () => {
            if (held) return;
            if (s.folder) { folder = s.id; view.update(); return; }
            runShortcut(s.id).then((ok) => { if (ok) { button.classList.add('ran'); setTimeout(() => button.classList.remove('ran'), 700); } });
          });
          return button;
        }) : h('p.empty', 'No shortcuts yet. Add them on the computer, in Advanced settings.')]);

      const m = S.media;
      title.textContent = m?.title || 'Nothing playing';
      artist.textContent = m?.artist || m?.app || '';
      fill(art, [m?.artId ?? null], () => m?.artId ? h('img', { alt: '', src: `${API}/art?id=${encodeURIComponent(m.artId)}` }) : null);
      fill(play, [!!m?.playing], () => icon(m?.playing ? 'pause' : 'play'));
      const a = S.volume;
      if (a && !sliding) { slider.value = a.volume ?? 0; value.textContent = a.volume ?? ''; }
      slider.disabled = mute.disabled = !a || a.canControl === false;
      fill(mute, [!!a?.muted], () => icon(a?.muted ? 'mute' : 'volume'));
      mute.setAttribute('aria-label', a?.muted ? 'Unmute' : 'Mute');
      mute.setAttribute('aria-pressed', String(!!a?.muted));
    },
  };
  return view;
}

// ------------------------------------------------------------------ Focus timer
export const clockText = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function focusView() {
  const time = h('div.focus-time', { role: 'timer' });
  const bar = h('span');
  const note = h('p.focus-note');
  const main = h('button.btn.primary.big', { onclick: () => { haptic(); running() ? pause() : start(); } });
  const modes = h('div.segmented'), presets = h('div.presets');
  const el = h('div.view.view-focus', h('div.focus-main', modes, time, h('span.focus-bar', bar), note),
    h('div.focus-side', main, h('button.btn.quiet.big', { onclick: () => { haptic(); reset(); } }, 'Reset'), presets));
  return {
    el,
    tick() { this.update(); },
    update() {
      const ms = left();
      time.textContent = clockText(ms);
      const total = T.total ?? minutesFor(T.mode) * 60_000;
      bar.style.width = `${100 - (ms / total) * 100}%`;
      fill(main, [running(), T.left !== null], () => (running() ? 'Pause' : T.left !== null ? 'Resume' : 'Start'));
      note.textContent = T.done && !running() ? (T.mode === 'break' ? 'Focus block done. Take the break.' : 'Break over. Back to it.') : '';
      fill(modes, [T.mode], () => [['focus', 'Focus'], ['break', 'Break']].map(([m, label]) =>
        h('button', { 'aria-pressed': String(T.mode === m), onclick: () => { haptic(); reset(m); } }, label)));
      const key = T.mode === 'break' ? 'breakMinutes' : 'focusMinutes';
      fill(presets, [T.mode, pref(key)], () => (T.mode === 'break' ? [5, 10, 15] : [15, 25, 50]).map((n) =>
        h('button', { 'aria-pressed': String(pref(key) === n), onclick: () => { haptic(); setPref(key, n); reset(); } }, `${n} min`)));
    },
  };
}

export function createViews(go, actions) {
  return { home: homeView(go, actions), claude: claudeView(actions), todo: todoView(go, actions), control: controlView(), focus: focusView() };
}
