// Cloud sessions the owner added by link. Claude Code gives a local program no way to list them or read their output, so a
// tap opens the session itself on claude.ai/code; what is shown here is only what GitHub says about their work.
import { api, h, ago, bridge, haptic, native, query, toast } from './core.js';
import { S, emit } from './state.js';

export async function loadCloud() {
  try {
    S.cloud = (await api('/alfred/cloud', { timeout: 6000 })).sessions;
    emit('cloud');
  } catch (_) {} // the next look asks again
}

const REFUSED = {
  link: 'That is not a cloud session’s link. It looks like https://claude.ai/code/session_…',
  work: 'That is not a GitHub pull request or branch.',
  full: 'There is room for 20. Remove one first.',
};

async function change(params) {
  haptic();
  try {
    S.cloud = (await api('/alfred/cloud?' + query(params), { method: 'POST' })).sessions;
    emit('cloud');
    setTimeout(loadCloud, 2500); // GitHub is asked in the background
    return true;
  } catch (e) {
    toast(REFUSED[e.body?.error] || (e.status === 400 ? 'That didn’t work' : 'Not saved: the computer is not reachable'), { bad: true });
    return false;
  }
}

const visit = (url) => window.open(url, '_blank', 'noopener');
function openSession(s) {
  haptic();
  if (bridge?.openCloudSession) native('openCloudSession', null, s.id);
  else visit('https://claude.ai/code/' + encodeURIComponent(s.id));
}
function openPull(w) {
  haptic();
  if (bridge?.openGitHubPullRequest) native('openGitHubPullRequest', null, w.repo, w.number);
  else visit(`https://github.com/${w.repo.split('/').map(encodeURIComponent).join('/')}/pull/${Number(w.number)}`);
}

const CHECKS = { SUCCESS: 'checks passed', PENDING: 'checks running', EXPECTED: 'checks running', FAILURE: 'checks failing', ERROR: 'checks failing' };
const STATES = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' };
/** What GitHub says, in a line. It is the state of the work, never of the session. */
export function workText(w) {
  if (!w) return 'Asking GitHub…';
  if (w.state === 'error') return 'GitHub could not be read';
  if (w.state === 'none') return w.branch ? `No branch ${w.branch} yet` : 'No pull request found yet';
  const parts = w.state === 'pushed' ? [`Pushed to ${w.branch}`] : [`${STATES[w.state] || w.state} #${w.number}`];
  if (w.state !== 'merged' && w.state !== 'closed' && CHECKS[w.ci]) parts.push(CHECKS[w.ci]);
  if (w.updated) parts.push(ago(w.updated));
  return parts.join(' · ');
}

function row(s, extra) {
  return h('li.cloud', h('button.session-open', { onclick: () => openSession(s), 'aria-label': `Open ${s.label} on claude.ai` },
    h('span.session-main', h('span.session-title', s.label), h('span.session-sub', { 'data-ci': s.work?.ci || null }, workText(s.work)))),
  s.work?.number ? h('button.btn.quiet', { onclick: () => openPull(s.work), 'aria-label': `Open pull request ${s.work.number}` }, `#${s.work.number}`) : null, extra);
}

export function cloudColumn(openSheet) {
  const list = S.cloud || [];
  return h('section.account.account-cloud', { 'aria-label': 'Cloud sessions' },
    h('header', h('h2', 'Cloud'), h('button.btn.quiet', { onclick: () => { haptic(); manage(openSheet); } }, list.length ? 'Edit' : 'Add')),
    list.length ? h('ul.sessions', list.map((s) => row(s)))
      : h('p.empty', 'Add a cloud session by its link to open it from here and see the pull request it made.'));
}

function manage(openSheet) {
  const field = (label, placeholder, attrs) => h('input', { type: 'text', 'aria-label': label, placeholder, autocomplete: 'off', spellcheck: 'false', ...attrs });
  const link = field('Session link', 'https://claude.ai/code/session_…', { maxlength: '300' });
  const label = field('Name', 'Name', { maxlength: '80' });
  const work = field('Pull request or branch', 'Pull request or branch (optional)', { maxlength: '300' });
  const list = h('ul.sessions.cloud-list');
  const paint = () => list.replaceChildren(...(S.cloud || []).map((s) => row(s, h('button.btn.deny', { 'aria-label': `Remove ${s.label}`, onclick: async () => {
    if (await change({ op: 'remove', id: s.id })) paint();
  } }, 'Remove'))));
  paint();
  openSheet('Cloud sessions', h('div.cloud-page',
    h('form', { onsubmit: async (e) => {
      e.preventDefault();
      if (!link.value.trim()) return;
      if (await change({ op: 'add', link: link.value, label: label.value, work: work.value })) { link.value = label.value = work.value = ''; paint(); }
    } }, link, h('div.cloud-more', label, work, h('button.btn.primary', { type: 'submit' }, 'Add'))),
    h('p.hint', 'Claude Code lets no other program list your cloud sessions or read their results, so add each one by its link. '
      + 'Without a pull request or branch, Alfred looks for a pull request that names the session. Removing one here changes nothing on claude.ai.'),
    list));
}
