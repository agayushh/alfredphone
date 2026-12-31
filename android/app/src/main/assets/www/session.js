// One Claude Code session: its messages and steps in order, what runs now and what commands printed. It asks the computer
// only while it is on screen, and keeps the chat in memory only: closing it forgets everything.
import { api, h, icon, haptic, query, pad, toast } from './core.js';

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

/** One that was started a moment ago: the computer does not list it yet. */
export function openStarted(s, title) {
  openSession(s, title);
  shown.startedAt = Date.now();
  paint();
}

function build() {
  const list = h('ol.talk', { 'aria-label': 'Conversation' });
  const scroll = h('div.talk-scroll', { tabindex: '0', onscroll: () => {
    follow = atEnd();
    els.jump.hidden = follow;
  } }, list);
  const now = h('p.talk-now', { role: 'status' });
  const jump = h('button.btn.talk-jump', { hidden: true, onclick: () => { follow = true; toEnd(); } }, icon('down'), 'Latest');
  const text = h('input', { type: 'text', maxlength: '2000', autocomplete: 'off', enterkeyhint: 'send', placeholder: 'Next instruction', 'aria-label': 'Next instruction' });
  const send = h('button.btn.primary', { type: 'submit' }, 'Queue');
  const form = h('form.talk-form', { onsubmit: (e) => { e.preventDefault(); instruct(); } }, text, send);
  els = { sub: h('p', shown.sub), list, scroll, now, jump, state: h('span.talk-state'), text, send, form, queue: h('ul.talk-queue', { 'aria-label': 'Your instructions' }), hint: h('p.talk-hint') };
  box().replaceChildren(h('div.talk-page', { role: 'dialog', 'aria-modal': 'true', 'aria-label': shown.title },
    h('header', h('button.btn.round', { onclick: () => { haptic(); closeSession(); }, 'aria-label': 'Back' }, icon('back')),
      h('div.talk-title', h('h2', shown.title), els.sub), els.state),
    h('div.talk-main', scroll, jump), now, els.queue, form, els.hint));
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

// ------------------------------------------------------------------ an instruction for the end of the turn
const REFUSED = {
  off: 'Sending instructions is off on the computer.',
  hook: 'The Claude Code hook isn’t installed for this account.',
  idle: 'Not sent: the session is idle now.',
  ended: 'Not sent: the session has ended.',
  full: 'Not sent: five instructions are waiting already.',
  trust: 'Not sent: Claude Code does not trust this folder yet. Open it once on the computer.',
  cli: 'Not sent: the Claude CLI was not found on the computer.',
  busy: 'It is being continued already.',
  start: 'Claude Code could not continue this session.',
};

let sending = false;
async function instruct() {
  const text = els.text.value.trim();
  if (!text || sending) return;
  const q = query({ id: shown.id, text });
  // it travels in the address, which has room for this much
  if (q.length > 14_000) { toast('Too long to send from here. Shorten it.', { bad: true }); return; }
  const field = els.text;
  sending = true;
  haptic();
  try {
    // an idle session is started again on the computer, which takes a few seconds
    const continues = !!chat?.instructions?.continues;
    if (continues) els.send.textContent = 'Starting…';
    const r = await api('/alfred/instruction?' + q, { method: 'POST', timeout: 35_000 });
    if (field.value.trim() === text) field.value = '';
    if (r?.continued) {
      toast('Continued in the background.');
      if (r.session && els?.text === field) {
        const { title, sub } = shown;
        openStarted({ id: r.session }, title);
        shown.sub = sub;
        els.sub.textContent = sub;
      }
    }
  } catch (e) {
    // what was typed stays in the field
    toast(REFUSED[e.body?.error] || (e.status === 409 ? 'It could not be sent.' : 'Not sent: the computer is not reachable.'), { bad: true });
  } finally {
    sending = false;
    if (els) paintInstructions();
  }
  loadSession();
}

async function takeBack(item) {
  haptic();
  try { await api('/alfred/instruction?' + query({ id: shown.id, cancel: item.id }), { method: 'POST' }); }
  catch (e) { toast(e.status === 409 ? 'Too late: it already went out.' : 'The computer is not reachable.', { bad: true }); }
  loadSession();
}

const clock = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** What became of one: only "Delivered" means Claude Code has it. */
function standing(item, blocked) {
  if (item.state === 'delivered') return `Delivered ${clock(item.doneAt)}`;
  if (item.state === 'expired') return 'Not delivered: it waited 12 hours';
  if (!chat.found) return 'Not delivered: the session ended';
  if (item.state === 'sending') return 'Handing over…';
  return blocked === 'idle' ? 'Only queued: the turn was stopped, so it waits for the end of the next one' : 'Only queued: goes in when this turn ends';
}

function paintInstructions() {
  const { on = false, blocked = null, continues = false, items = [] } = chat?.instructions || {};
  const signature = JSON.stringify([items, blocked, chat?.found]);
  if (els.queue.dataset.of !== signature) {
    els.queue.dataset.of = signature;
    els.queue.replaceChildren(...items.slice(-3).map((item) => h('li', { 'data-state': item.state },
      h('span.talk-text', item.text), h('span.talk-standing', standing(item, blocked)),
      item.state === 'queued' ? h('button.btn.quiet', { onclick: () => takeBack(item), 'aria-label': `Cancel: ${item.text}` }, 'Cancel') : null)));
  }
  els.queue.hidden = !items.length;
  els.form.hidden = !chat?.found || !on || blocked === 'hook';
  els.text.disabled = els.send.disabled = !!blocked && !continues;
  if (!sending) els.send.textContent = continues ? 'Continue' : 'Queue';
  els.hint.textContent = !chat?.found ? ''
    : !on ? 'To send instructions from here, turn on “Send instructions from the phone” in Advanced settings on the computer.'
    : blocked === 'hook' ? 'Nothing can be sent: the Claude Code hook isn’t installed for this account. Install it in Advanced settings on the computer.'
    : continues ? 'This session is idle. Your instruction continues it in the background; if it is open in a terminal, a copy goes on.'
    : blocked === 'idle' ? 'This session is idle. Alfred can only pass something on when a turn ends, so continue it in the terminal.' : '';
  els.hint.hidden = !els.hint.textContent;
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
  // the computer sees a session it has just started a moment later
  if (!chat.found) return Date.now() - (shown.startedAt || 0) < 15_000 ? 'Starting…' : 'This session has ended.';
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

  paintInstructions();
  if (follow) toEnd();
  else if (anchor?.isConnected) els.scroll.scrollTop += anchor.getBoundingClientRect().top - was;
  els.jump.hidden = follow || atEnd();
}
