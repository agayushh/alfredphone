// Alfred: the assistant, by text or voice. The computer answers and changes the to-do list itself; changes to the panel
// that it accepted are carried out here, once, by the panel that asked.
import { api, query, h, icon, bridge, native, haptic, toast, store } from './core.js';
import { S, pref, setPref, onChange } from './state.js';
import { loadData, unreachable } from './data.js';

let els = null;
let run = () => {};
let session = 0; // the speech recognizer's session id
let speechTarget = null;
let asked = store.get('asked', null); // the question whose answer's actions this panel still has to carry out
let poller = null;

export const setActionRunner = (fn) => { run = fn; };
export const assistantOpen = () => !!els && !els.box.hidden;

const assistantState = () => S.data?.assistant || { busy: false, available: true, account: '' };
const canListen = () => !!bridge?.listen && native('canListen', false);

const SUGGESTIONS = ['What needs me right now?', 'How much of my limits is left?', 'What is on my to-do list?', 'Start a focus timer'];

const ERRORS = { '6': 'I didn’t catch that.', '7': 'I didn’t catch that.', '9': 'The app needs the microphone permission.',
  permission: 'The app needs the microphone permission.', 'permission-blocked': 'Allow the microphone in Android’s app settings.',
  unavailable: 'This phone has no speech recognizer.', '1': 'Speech needs a connection.', '2': 'Speech needs a connection.' };

function build() {
  if (els) return els;
  const box = document.getElementById('alfred');
  const input = h('input', { type: 'text', maxlength: '500', placeholder: 'Ask or tell Alfred', 'aria-label': 'Message to Alfred', enterkeyhint: 'send' });
  const send = h('button.btn.round.primary', { type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const mic = h('button.btn.round.mic', { onclick: () => toggleMic(), 'aria-label': 'Speak' }, icon('mic'));
  const log = h('ol.chat', { 'aria-live': 'polite' });
  const status = h('p.chat-status', { role: 'status' });
  const account = h('button.chat-account', { onclick: () => cycleAccount() });
  const form = h('form.chat-form', { onsubmit: (e) => { e.preventDefault(); ask(input.value); } }, mic, input, send);
  box.replaceChildren(
    h('div.scrim', { onclick: () => closeAssistant() }),
    h('aside.drawer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Alfred' },
      h('header', h('h2', 'Alfred'), account, h('button.btn.round', { onclick: () => closeAssistant(), 'aria-label': 'Close' }, icon('close'))),
      log, status, form));
  els = { box, input, send, mic, log, status, account };
  return els;
}

export function openAssistant({ listen = false } = {}) {
  const e = build();
  e.box.hidden = false;
  e.mic.hidden = !canListen();
  render();
  loadData();
  if (listen && canListen()) toggleMic();
}

export function closeAssistant() {
  if (!assistantOpen()) return false;
  stopSpeech();
  els.input.blur();
  els.box.hidden = true;
  return true;
}

function cycleAccount() {
  const ids = (S.data?.accounts || []).map((a) => a.id);
  if (ids.length < 2) return;
  const next = ids[(ids.indexOf(pref('assistantAccount') || assistantState().account) + 1) % ids.length];
  haptic();
  setPref('assistantAccount', next);
}

function accountLabel() {
  const id = pref('assistantAccount') || assistantState().account;
  return (S.data?.accounts || []).find((a) => a.id === id)?.label || '';
}

function bubble(m) {
  return h('li.msg', { 'data-from': m.role, 'data-error': m.error },
    h('p', m.text),
    m.changes?.length && !m.error ? h('ul.changes', m.changes.map((c) => h('li', c))) : null);
}

let drawn = '';
function render() {
  if (!els || els.box.hidden) return;
  const a = assistantState(), chat = S.data?.chat || [];
  const label = accountLabel();
  els.account.textContent = label ? `on ${label}` : '';
  els.account.hidden = !label;
  els.send.disabled = a.busy;
  const offline = S.online === false;
  els.status.textContent = session ? 'Listening…' : offline ? 'The computer is not reachable.' : a.busy ? 'Thinking…'
    : a.available === false ? 'The Claude CLI was not found on the computer.' : '';
  const signature = JSON.stringify(chat.map((m) => m.id));
  if (signature === drawn) return;
  drawn = signature;
  els.log.replaceChildren(...(chat.length ? chat.map(bubble) : [h('li.chat-empty',
    h('p', 'Ask about your sessions and limits, or tell me what to put on your list.'),
    h('div.suggestions', SUGGESTIONS.map((s) => h('button.btn.quiet', { onclick: () => ask(s) }, s))))]));
  els.log.scrollTop = els.log.scrollHeight;
}

export async function ask(text) {
  const question = String(text || '').trim();
  if (!question) return;
  const e = build();
  haptic();
  try {
    const r = await api('/alfred/ask?' + query({ text: question }), { method: 'POST' });
    asked = r.id;
    store.set('asked', asked);
    e.input.value = '';
    watch();
    await loadData();
  } catch (error) {
    e.input.value = question;
    toast(unreachable(error) ? 'The computer is not reachable' : error.message, { bad: true });
  }
}

function watch() {
  clearInterval(poller);
  let tries = 0;
  poller = setInterval(async () => {
    await loadData();
    if (!asked || ++tries > 60) clearInterval(poller);
  }, 800);
}

// carry out the accepted actions of the answer to our own question, once
function carryOut() {
  if (!asked) return;
  const answer = (S.data?.chat || []).find((m) => m.replyTo === asked && m.role === 'alfred');
  if (!answer) return;
  asked = null;
  store.set('asked', null);
  for (const action of answer.actions || []) run(action);
}

function toggleMic() {
  const e = build();
  if (session) { native('stopListening', null, session); return; }
  dictate(e.input, (text) => ask(text));
}

/** One recognition into a field; onFinal gets the words. */
export function dictate(field, onFinal) {
  if (!canListen()) { toast('Speech is not available here', { bad: true }); return; }
  stopSpeech();
  session = native('listen', 0, '', false) || 0;
  if (!session) return;
  haptic();
  speechTarget = { field, onFinal };
  build().mic.classList.add('on');
  field.value = '';
  render();
  toast('Listening…', { ms: 2000 });
}

export function stopSpeech() {
  if (session) native('cancelListening', null, session);
  ended();
}

function ended() {
  session = 0;
  speechTarget = null;
  els?.mic.classList.remove('on');
  render();
}

window.onAndroidSpeech = (kind, text, id) => {
  if (!session || id !== session || !speechTarget) return;
  const { field, onFinal } = speechTarget;
  if (kind === 'partial') field.value = text;
  else if (kind === 'final') {
    ended();
    field.value = text;
    if (text.trim()) onFinal?.(text); else toast('I didn’t catch that.');
  } else if (kind === 'error') {
    ended();
    if (text !== 'cancelled') toast(ERRORS[text] || 'I didn’t catch that.', { bad: true });
  }
};

onChange((what) => {
  if (what === 'data') carryOut();
  if (what === 'data' || what === 'prefs' || what === 'online') render();
});
