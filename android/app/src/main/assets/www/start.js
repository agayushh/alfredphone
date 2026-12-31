// A new Claude Code session on the computer: a folder Claude Code already trusts, and what it should do.
import { api, h, haptic, query, toast } from './core.js';

const REFUSED = {
  off: 'To start sessions from here, turn on “Send instructions from the phone” in Advanced settings on the computer.',
  hook: 'The Claude Code hook isn’t installed for this account, so its questions could not reach you. Install it in Advanced settings on the computer.',
  account: 'This account is not on the computer any more.',
  project: 'That folder is not in the list any more.',
  text: 'Write what Claude should do.',
  trust: 'Claude Code does not trust this folder yet. Open it once on the computer.',
  cli: 'The Claude CLI was not found on the computer.',
  busy: 'A session is being started already.',
  start: 'Claude Code could not start the session.',
};

/** @param actions openSheet, closeSheet and openStarted(session, title) */
export async function newSession(account, actions) {
  haptic();
  const page = h('div.start-page', h('p.empty', { role: 'status' }, 'Loading…'));
  actions.openSheet(`New session · ${account.label}`, page);
  let list;
  try {
    const r = await api('/alfred/start?' + query({ account: account.id }), { timeout: 8000 });
    if (r.error) return page.replaceChildren(h('p.empty', REFUSED[r.error] || REFUSED.start));
    list = r.projects;
  } catch (_) { return page.replaceChildren(h('p.empty', 'The computer is not reachable.')); }
  if (!list.length) return page.replaceChildren(h('p.empty', 'Claude Code trusts no folder on this account yet. Run claude in one on the computer first.'));

  let chosen = list[0], sending = false;
  const go = h('button.btn.primary', { type: 'submit' });
  const text = h('textarea', { rows: '3', maxlength: '2000', placeholder: 'What should Claude do?', 'aria-label': 'Task' });
  const buttons = list.map((p) => h('button', { type: 'button', onclick: () => { haptic(); chosen = p; paint(); }, 'aria-label': [p.name, p.where].filter(Boolean).join(', ') },
    h('strong', p.name), p.where ? h('span', p.where) : null));
  const paint = () => {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(list[i] === chosen)));
    go.textContent = sending ? 'Starting…' : `Start in ${chosen.name}`;
    go.disabled = sending;
  };
  paint();
  page.replaceChildren(h('form', { onsubmit: async (e) => {
    e.preventDefault();
    const task = text.value.trim();
    if (sending) return;
    if (!task) return toast(REFUSED.text, { bad: true });
    const q = query({ account: account.id, project: chosen.id, text: task });
    if (q.length > 14_000) return toast('Too long to send from here. Shorten it.', { bad: true }); // it travels in the address
    const title = chosen.name;
    sending = true;
    haptic();
    paint();
    try {
      const r = await api('/alfred/start?' + q, { method: 'POST', timeout: 35_000 });
      if (!page.isConnected) return toast(`Started in ${title}.`); // closed meanwhile
      actions.closeSheet();
      if (r.session) actions.openStarted({ id: r.session, account: account.label }, title);
      else toast(`Started in ${title}. It shows in the list in a moment.`);
    } catch (err) {
      // what was typed stays. Without an answer it may still have started, so a second try could make two
      toast(REFUSED[err.body?.error] || 'No answer from the computer. Look in the list before you try again.', { bad: true });
    } finally { sending = false; paint(); }
  } }, text, go), h('div.start-projects', { role: 'group', 'aria-label': 'Folder' }, buttons),
  h('p.hint', 'It runs in the background on the computer. What it needs permission for comes to this phone.'));
}
