// Permission prompts of AI coding agents. Ported from the old panel: expiry by the computer's clock, a second tap for a
// high-risk action, the whole command on screen, questions with options or a typed answer, "always", and a queue.
import { api, h, haptic, native, toast } from './core.js';
import { S } from './state.js';

let approvals = [];
let shown = null;
let offset = 0; // the computer's clock minus this one
let busy = false;
const answered = new Set();
const submitting = new Set();
let armed = null; // { button, restore, at, left }
let alwaysLeft = 0;
const now = () => Date.now() + offset;
let onShow = () => {};
export const setApprovalWake = (fn) => { onShow = fn; };
export const approvalOpen = () => !document.getElementById('approval').hidden;

let els = null;
function build() {
  if (els) return els;
  const box = document.getElementById('approval');
  const e = {
    box,
    source: h('span.ap-source'), machine: h('span.ap-machine'), count: h('span.ap-count'),
    where: h('div.ap-where'), tool: h('h2.ap-tool'), desc: h('p.ap-desc'), risk: h('p.ap-risk', { role: 'alert' }),
    detail: h('pre.ap-detail', { tabindex: '0' }), pattern: h('p.ap-pattern'),
    choices: h('div.ap-choices'),
    text: h('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'send', placeholder: 'Type an answer', 'aria-label': 'Your answer' }),
    time: h('span.ap-time'),
    more: h('button.btn.quiet.ap-more', { onclick: () => { e.body.scrollBy({ top: e.body.clientHeight * 0.8 }); } }, 'More below'),
    deny: h('button.btn.deny', { onclick: () => decide('deny') }, 'Deny'),
    always: h('button.btn.quiet', { onclick: () => gate(e.always, 'always') }, 'Always allow'),
    allow: h('button.btn.primary', { onclick: () => gate(e.allow, 'allow') }, 'Allow'),
    skip: h('button.btn.quiet', { onclick: () => decide('skip') }, 'Got it'),
  };
  e.send = h('button.btn.primary', { onclick: () => answerTyped() }, 'Send');
  e.custom = h('form.ap-custom', { onsubmit: (ev) => { ev.preventDefault(); answerTyped(); } }, e.text, e.send);
  e.send.type = 'button';
  e.asks = h('div.ap-asks');
  e.sendAll = h('button.btn.primary', { onclick: () => answerAll() }, 'Send answers');
  e.body = h('div.ap-body', { onscroll: () => overflow() }, e.where, e.tool, e.desc, e.risk, e.detail, e.pattern, e.choices, e.custom, e.asks);
  e.card = h('div.ap-card', { role: 'alertdialog', 'aria-modal': 'true', 'aria-label': 'Permission request' },
    h('header.ap-head', e.source, e.machine, e.count), e.body,
    h('footer.ap-foot', e.time, e.more, e.skip, e.deny, e.always, e.allow, e.sendAll));
  box.replaceChildren(e.card);
  els = e;
  return e;
}

export async function loadApprovals() {
  if (busy) return;
  busy = true;
  try {
    const sent = Date.now();
    const res = await api('/approvals', { timeout: 8000 });
    if (typeof res.now === 'number') offset = res.now - (sent + Date.now()) / 2;
    approvals = (res.items || []).filter((a) => !answered.has(a.id) && !(typeof a.expiresAt === 'number' && a.expiresAt <= now()));
  } catch (_) {
    return; // the next poll or event asks again
  } finally { busy = false; }
  render();
}

function choiceContent(b, o) {
  b.replaceChildren(h('strong', o.label || o.value || ''), o.description ? h('small', o.description) : '');
}

function buttons() { const e = build(); return [e.allow, e.deny, e.always, e.skip, e.send, e.sendAll, ...e.choices.children, ...e.asks.querySelectorAll('button, input')]; }
function lock(on) {
  for (const b of buttons()) b.disabled = on;
  if (!on && alwaysLeft > 0) build().always.disabled = true;
  if (!on) build().sendAll.disabled = !answers();
}

// ------------------------------------------------------------------ several questions in one card, or several choices
let asks = []; // per question: { multi, picks: Set, text: input or null }
const several = (a) => a?.kind === 'question' && Array.isArray(a.questions) && a.questions.length > 0;

function buildAsks(a) {
  asks = [];
  return (several(a) ? a.questions : []).map((q, n) => {
    const ask = { multi: !!q.multi, picks: new Set(), text: null };
    const options = q.options.map((o, i) => {
      const b = h('button.ap-opt', { role: ask.multi ? 'checkbox' : 'radio', 'aria-checked': 'false', onclick: () => {
        haptic();
        if (ask.multi) { if (!ask.picks.delete(i)) ask.picks.add(i); }
        else { ask.picks = new Set([i]); if (ask.text) ask.text.value = ''; }
        paint();
      } });
      choiceContent(b, o);
      return b;
    });
    const paint = () => {
      options.forEach((b, i) => b.setAttribute('aria-checked', String(ask.picks.has(i))));
      build().sendAll.disabled = !answers();
    };
    if (a.custom) ask.text = h('input', { type: 'text', maxlength: '500', autocomplete: 'off', spellcheck: 'false',
      placeholder: ask.multi ? 'Add your own answer' : 'Or type an answer', 'aria-label': `Your own answer to: ${q.question}`, oninput: () => {
        if (!ask.multi && ask.text.value.trim()) ask.picks.clear(); // a single choice takes one or the other
        paint();
      } });
    asks.push(ask);
    return h('section.ap-ask', { role: ask.multi ? 'group' : 'radiogroup', 'aria-labelledby': `ap-ask-${n}` },
      q.header ? h('p.ap-ask-head', q.header) : null, h('h3', { id: `ap-ask-${n}` }, q.question),
      ask.multi ? h('p.ap-ask-note', 'Pick one or more') : null, h('div.ap-choices', options), ask.text);
  });
}

/** What goes back, one entry per question; null while one is still open. */
function answers() {
  const given = asks.map((k) => ({ pick: [...k.picks].sort((x, y) => x - y), text: k.text?.value.trim() || undefined }));
  return given.length && given.every((g) => g.pick.length || g.text) ? given : null;
}

function answerAll() {
  const given = answers();
  if (given) decide('answers', JSON.stringify(given));
}

function disarm() {
  if (!armed) return;
  armed.restore();
  armed.button.classList.remove('armed');
  armed = null;
}

function render() {
  const e = build();
  const a = approvals[0];
  count();
  if (!a) {
    if (shown !== null) { e.desc.textContent = e.detail.textContent = ''; e.choices.replaceChildren(); e.asks.replaceChildren(); asks = []; e.text.value = ''; }
    e.box.hidden = true;
    shown = null;
    disarm();
    return;
  }
  const next = shown !== a.id;
  const asking = a.kind === 'question';
  const options = asking && Array.isArray(a.options) ? a.options : [];
  if (next) {
    shown = a.id;
    disarm();
    e.text.value = '';
    e.choices.replaceChildren(...options.map((o) => {
      const b = h('button.ap-opt');
      choiceContent(b, o);
      b.addEventListener('click', () => gateChoice(b, o));
      return b;
    }));
    e.asks.replaceChildren(...buildAsks(a));
    const wait = /workbuddy/i.test(a.source || '') ? 10 : S.config?.opencode?.alwaysCountdownSec ?? 10;
    alwaysLeft = !asking && a.always ? Math.max(0, Math.min(60, wait)) : 0;
    lock(submitting.has(a.id));
    paintAlways();
  }
  e.source.textContent = a.source || 'AI agent';
  e.machine.textContent = a.machine ? `${a.machine} · remote` : '';
  e.count.textContent = approvals.length > 1 ? `1 of ${approvals.length}` : '';
  e.where.textContent = [a.project || a.session, a.cwd].filter(Boolean).join('  ·  ');
  e.tool.textContent = a.tool;
  e.desc.textContent = a.description || '';
  e.desc.hidden = !a.description;
  e.risk.textContent = a.highRisk ? 'High risk: this can change or delete things. Read all of it.' : '';
  e.risk.hidden = !a.highRisk;
  e.detail.textContent = a.detail || '';
  // the questions below say all of it
  e.detail.hidden = !a.detail || several(a);
  e.asks.hidden = e.sendAll.hidden = !several(a);
  e.pattern.textContent = !asking && a.always && a.alwaysPattern ? `Always allow saves: ${a.alwaysPattern}` : '';
  e.pattern.hidden = !e.pattern.textContent;
  e.choices.hidden = options.length === 0;
  e.custom.hidden = !(asking && a.custom) || several(a);
  e.allow.hidden = e.deny.hidden = asking;
  e.always.hidden = asking || !a.always;
  const reply = asking && !!a.reply;
  e.skip.hidden = !asking || (!reply && !several(a) && (options.length > 0 || !!a.custom));
  e.skip.textContent = several(a) ? 'Answer on the computer' : !reply ? 'Got it' : options.length > 0 ? 'Skip' : 'Done';
  if (!armed) e.allow.textContent = 'Allow';
  e.box.hidden = false;
  e.box.classList.toggle('risky', !!a.highRisk);
  if (next) e.body.scrollTop = 0;
  overflow();
  if (next) {
    onShow();
    native('buzz', null, '0,120,80,120,80,240');
  }
  tick();
}

function overflow() {
  const e = build();
  e.card.classList.toggle('more', e.body.scrollHeight - e.body.clientHeight - e.body.scrollTop > 8);
}

function paintAlways() {
  const e = build();
  e.always.textContent = alwaysLeft > 0 ? `Always allow · ${alwaysLeft}` : 'Always allow';
}

const expired = (a) => typeof a.expiresAt === 'number' && a.expiresAt <= now();

function tick() {
  const a = approvals[0];
  if (!a || !approvalOpen()) return;
  const e = build();
  const left = a.expiresAt - now();
  const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const options = Array.isArray(a.options) && a.options.length > 0;
  e.time.textContent = a.kind === 'question' ? (a.reply || options || several(a) ? '' : 'Answer it on the computer')
    : left > 0 ? `The computer asks too in ${mmss(left)}` : 'Now asking on the computer';
  if (left <= 0 && !e.box.classList.contains('expired')) {
    e.box.classList.add('expired');
    disarm();
    lock(true);
    e.time.textContent = 'Now asking on the computer';
    const id = a.id;
    setTimeout(() => {
      const i = approvals.findIndex((x) => x.id === id && expired(x));
      if (i >= 0) approvals.splice(i, 1);
      e.box.classList.remove('expired');
      render();
    }, 3000);
  } else if (left > 0) e.box.classList.remove('expired');
}

// counts down once a second, only while a request is up
let counting = null;
function count() {
  if (approvals[0]) counting ??= setInterval(second, 1000);
  else { clearInterval(counting); counting = null; }
}
function second() {
  const a = approvals[0];
  if (!a) { count(); return; }
  if (alwaysLeft > 0 && shown === a.id) {
    alwaysLeft--;
    paintAlways();
    if (alwaysLeft === 0 && !expired(a) && !submitting.has(a.id)) build().always.disabled = false;
  }
  if (armed) {
    armed.left--;
    if (armed.left <= 0) disarm();
    else armed.button.textContent = `Tap again to confirm · ${armed.left}`;
  }
  tick();
}

function arm(button, restore) {
  disarm();
  armed = { button, restore, at: Date.now(), left: 5 };
  button.classList.add('armed');
  button.textContent = `Tap again to confirm · 5`;
  haptic();
}

const needsSecondTap = () => S.config?.display?.confirmHighRiskSecondTap !== false;

/** Allow and Always allow: a high-risk request arms on the first tap. Two taps under 400 ms are one accident. */
function gate(button, decision) {
  const a = approvals[0];
  if (!a || submitting.has(a.id)) return;
  if (!(a.highRisk && (a.kind === 'permission' || !a.kind) && needsSecondTap())) { decide(decision); return; }
  if (armed?.button !== button) {
    arm(button, () => { button.textContent = button === build().always ? 'Always allow' : 'Allow'; });
    return;
  }
  if (Date.now() - armed.at >= 400) decide(decision);
}

function gateChoice(button, o) {
  const a = approvals[0];
  if (!a || submitting.has(a.id)) return;
  if (!(a.highRisk && /^approve/.test(o.value || '') && needsSecondTap())) { decide('answer', o.value); return; }
  if (armed?.button !== button) { arm(button, () => choiceContent(button, o)); return; }
  if (Date.now() - armed.at >= 400) decide('answer', o.value);
}

function answerTyped() {
  const v = build().text.value.trim();
  if (v) decide('answer', v);
}

async function decide(decision, value) {
  const a = approvals[0];
  if (!a || submitting.has(a.id) || expired(a)) return;
  haptic();
  submitting.add(a.id);
  lock(true);
  let accepted = false, gone = false;
  try {
    const q = `decision=${decision}` + (value === undefined ? '' : `&value=${encodeURIComponent(value)}`);
    await api(`/approvals/${encodeURIComponent(a.id)}?${q}`, { method: 'POST' });
    accepted = true;
    if (decision === 'allow') toast(`Allowed ${a.tool}`);
    else if (decision === 'always') toast(`Always allowed ${a.tool}`);
    else if (decision === 'deny') toast(`Denied ${a.tool}`);
    else if (decision === 'answer') toast('Answer sent');
    else if (decision === 'answers') toast('Answers sent');
    else if (!a.reply) toast('Still waiting for you on the computer');
  } catch (e) {
    gone = e.status === 404 || e.status === 409;
    toast(gone ? 'That was already answered' : 'Couldn’t reach the computer. Try again.', { bad: true });
  } finally { submitting.delete(a.id); }
  if (accepted || gone) {
    answered.add(a.id);
    if (answered.size > 50) answered.delete(answered.values().next().value);
    approvals = approvals.filter((x) => x.id !== a.id);
    disarm();
    render();
  } else if (approvals[0]?.id === a.id) {
    // the computer never took the answer: the request is still open there, so it stays here
    disarm();
    lock(expired(a));
  }
}
