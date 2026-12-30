// One Claude Code session: its messages and steps in order, what runs now and what commands printed. It asks the computer
// only while it is on screen, and keeps the chat in memory only: closing it forgets everything.
import { api, h, icon, haptic, query } from './core.js';
import { S } from './state.js';

let shown = null; // { id, title, sub }
let chat = null; // the last answer, with the items it brought
let error = false;
let flight = false;
let els = null;
const lines = new Map(); // item id -> { el, signature }
const opened = new Set(); // results shown whole
let follow = true;

const box = () => document.getElementById('session');
export const sessionOpen = () => shown !== null;

export function closeSession() {
  if (!shown) return false;
  document.activeElement?.blur?.();
  shown = chat = null;
  lines.clear();
  opened.clear();
  box().hidden = true;
  box().replaceChildren();
  els = null;
  return true;
}

export function openSession(s, title) {
  closeSession();
  shown = { id: s.id, title, sub: [s.account, s.project].filter((x) => x && x !== title).join(' · ') };
  follow = true;
  error = false;
  build();
  box().hidden = false;
  paint();
  loadSession();
}

function build() {
  const list = h('ol.talk', { 'aria-label': 'Conversation' });
  const scroll = h('div.talk-scroll', { tabindex: '0', onscroll: () => {
    follow = atEnd();
    els.jump.hidden = follow;
  } }, list);
  const now = h('p.talk-now', { role: 'status' });
  const jump = h('button.btn.talk-jump', { hidden: true, onclick: () => { follow = true; toEnd(); } }, icon('down'), 'Latest');
  els = { list, scroll, now, jump, state: h('span.talk-state') };
  box().replaceChildren(h('div.talk-page', { role: 'dialog', 'aria-modal': 'true', 'aria-label': shown.title },
    h('header', h('button.btn.round', { onclick: () => { haptic(); closeSession(); }, 'aria-label': 'Back' }, icon('back')),
      h('div.talk-title', h('h2', shown.title), h('p', shown.sub)), els.state),
    h('div.talk-main', scroll, jump), now));
}

const atEnd = () => els.scroll.scrollHeight - els.scroll.clientHeight - els.scroll.scrollTop < 40;
function toEnd() {
  els.scroll.scrollTop = els.scroll.scrollHeight;
  els.jump.hidden = true;
}

export async function loadSession() {
  if (!shown || flight) return;
  flight = true;
  const id = shown.id;
  try {
    const r = await api('/alfred/session?' + query({ id, have: chat?.version }), { timeout: 8000 });
    if (shown?.id !== id) return; // closed, or another one opened meanwhile
    chat = r.unchanged ? { ...r, items: chat.items } : r;
    error = false;
  } catch (_) {
    if (shown?.id !== id) return;
    error = true; // what was read stays on screen
  } finally {
    flight = false;
    if (shown && shown.id !== id) loadSession();
  }
  paint();
}

const STATES = { waiting: 'Needs you', busy: 'Working', shell: 'In shell', idle: 'Idle' };

function result(item) {
  const r = item.result;
  const all = r.output.split('\n');
  const short = all.length > 8 && !opened.has(item.id);
  return h('div.talk-result', { 'data-failed': r.failed },
    r.command ? h('pre.talk-command', r.command) : null,
    r.output ? h('pre', (r.cut || short ? '…\n' : '') + (short ? all.slice(-8) : all).join('\n')) : h('p', 'No output'),
    all.length > 8 ? h('button.btn.quiet', { onclick: () => {
      if (!opened.delete(item.id)) opened.add(item.id);
      paint();
    } }, short ? `Show all ${all.length} lines` : 'Show less') : null);
}

function line(item) {
  if (item.kind !== 'step') return h('li.talk-message', { 'data-from': item.kind === 'user' ? 'you' : 'claude' }, h('p', item.text));
  return h('li.talk-step', { 'data-running': item.running },
    h('p', h('span.dot', { 'aria-hidden': 'true' }), h('strong', item.tool.startsWith('mcp__') ? item.tool.slice(5).replaceAll('__', ' › ') : item.tool),
      item.detail ? h('span', item.detail) : null,
      item.running ? h('em', 'running') : item.result?.failed ? h('em.failed', 'failed') : null),
    item.result ? result(item) : null);
}

/** Why there is nothing to read, in a sentence; null when there is. */
function note() {
  if (error && !chat) return 'The computer is not reachable.';
  if (!chat) return 'Loading…';
  if (!chat.found) return 'This session has ended.';
  if (!chat.enabled) return 'Reading conversations is off. On the computer, turn on “Show the conversation on the phone” in Advanced settings, under Claude Code.';
  return chat.items?.length ? null : 'Nothing to show yet.';
}

function paint() {
  if (!els) return;
  // the line at the top of the screen stays where it is for someone reading further up
  const from = els.scroll.getBoundingClientRect().top;
  const anchor = follow ? null : [...lines.values()].find((l) => l.el.getBoundingClientRect().bottom > from)?.el;
  const was = anchor?.getBoundingClientRect().top;

  const why = note();
  const items = chat?.found && chat.items || [];
  const keep = new Set(items.map((i) => i.id));
  for (const id of lines.keys()) if (!keep.has(id)) lines.delete(id);
  const next = items.map((item) => {
    const signature = JSON.stringify([item, opened.has(item.id)]);
    const old = lines.get(item.id);
    if (old?.signature === signature) return old.el;
    const el = line(item);
    lines.set(item.id, { el, signature });
    return el;
  });
  if (why) next.push(h('li.empty', why));
  // only what changed is touched: a selection or a scrolled result elsewhere survives
  next.forEach((el, i) => { if (els.list.children[i] !== el) els.list.insertBefore(el, els.list.children[i] || null); });
  while (els.list.children.length > next.length) els.list.lastChild.remove();

  const running = items.filter((i) => i.running);
  const live = chat?.found && chat.status !== 'idle';
  const doing = error ? 'Not connected. Showing what was last read.'
    : !live ? '' : chat.status === 'waiting' ? `Waiting for you${chat.waitingFor ? ': ' + chat.waitingFor : ''}`
    : running.length ? 'Running now: ' + running.map((i) => [i.tool, i.detail].filter(Boolean).join(' ')).join(', ')
    : 'Working' + (chat.activity ? ': ' + chat.activity : '');
  els.now.textContent = doing;
  els.now.hidden = !doing;
  els.state.textContent = chat?.found ? STATES[chat.status] || chat.status : '';
  els.state.dataset.status = chat?.found ? chat.status : '';

  if (follow) toEnd();
  else if (anchor?.isConnected) els.scroll.scrollTop += anchor.getBoundingClientRect().top - was;
  els.jump.hidden = follow || atEnd();
}
