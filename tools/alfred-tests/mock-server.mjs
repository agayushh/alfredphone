// A stand-in for the computer: serves the panel's files and answers /agent/api with made-up data.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const www = fileURLToPath(new URL('../../android/app/src/main/assets/www', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };

export function freshState(now = Date.now()) {
  const session = (id, title, project, status, minutes, extra = {}) =>
    ({ id, tool: 'claude', name: project, project, status, title, since: now - minutes * 60_000, waitingFor: null, activity: null, model: null, ...extra });
  return {
    offline: false,
    local: false,
    pendingUsb: [],
    writes: [],
    approvals: [],
    decisions: [],
    ran: [],
    asks: [],
    seq: 0,
    battery: { percent: 60, status: 'plugged' },
    hits: [],
    todos: [
      { id: 'a1', text: 'Review the payments migration', done: false, due: new Date(now).toLocaleDateString('sv'), createdAt: now - 5000, doneAt: null },
      { id: 'a2', text: 'Reply to Sam about the release notes', done: false, due: null, createdAt: now - 4000, doneAt: null },
      { id: 'a3', text: 'Book the dentist', done: false, due: null, createdAt: now - 3000, doneAt: null },
      { id: 'a4', text: 'Renew the domain', done: true, due: null, createdAt: now - 2000, doneAt: now - 1000 },
    ],
    removed: [],
    prefs: {},
    accounts: [
      { id: 'claude', label: 'Company', plan: 'Team', error: null, stale: false, updatedAt: now,
        limits: [
          { label: '5-hour session', percent: 42, resetsAt: now + 134 * 60_000, windowSec: 18000, severity: 'normal' },
          { label: 'Weekly', percent: 78, resetsAt: now + 3 * 86400_000, windowSec: 604800, severity: 'normal' },
          { label: 'Weekly · Opus', percent: 31, resetsAt: now + 3 * 86400_000, windowSec: 604800, severity: 'normal' },
        ],
        sessions: [
          session('s1', 'Fix flaky checkout test', 'storefront', 'waiting', 3, { waitingFor: 'permission to run a command' }),
          session('s2', 'Add rate limiting to the public API', 'gateway', 'busy', 12, { activity: 'testing' }),
          session('s3', 'Tidy CI caching', 'infra', 'idle', 95),
        ] },
      { id: 'claude@Personal', label: 'Personal', plan: 'Max', error: null, stale: false, updatedAt: now,
        limits: [
          { label: '5-hour session', percent: 93, resetsAt: now + 41 * 60_000, windowSec: 18000, severity: 'critical' },
          { label: 'Weekly', percent: 22, resetsAt: now + 5 * 86400_000, windowSec: 604800, severity: 'normal' },
        ],
        sessions: [session('p1', 'Sketch the desk panel redesign', 'alfred', 'busy', 2, { activity: 'thinking' })] },
    ],
    github: { user: 'dev', error: null, notifications: 4,
      reviewRequests: [
        { repo: 'acme/storefront', number: 412, title: 'Cache product queries', author: 'sam', ci: 'SUCCESS' },
        { repo: 'acme/gateway', number: 87, title: 'Rotate signing keys without downtime', author: 'kim', ci: 'PENDING' },
      ],
      myPrs: [{ repo: 'acme/infra', number: 55, title: 'Pin the build image', author: 'dev', ci: 'FAILURE' }] },
    chat: [],
    cloud: [],
    start: { projects: {
      claude: [{ id: 'aa', name: 'storefront', where: '~/work' }, { id: 'bb', name: 'gateway', where: '~/work' }, { id: 'cc', name: 'infra', where: '~/work' }],
      'claude@Personal': [{ id: 'dd', name: 'alfred', where: '~/Desktop' }, { id: 'ee', name: 'Home folder', where: '' }] } },
    // the session screen, by session id: what GET /api/alfred/session answers
    talks: {
      s2: { found: true, enabled: true, results: true, status: 'busy', activity: 'testing', waitingFor: null, version: 'v1', instructions: { on: true, blocked: null, items: [] }, items: [
        { id: 'm1', kind: 'user', at: now - 720_000, text: 'Add rate limiting to the public API. Keep the limits in config.' },
        { id: 'm2', kind: 'assistant', at: now - 700_000, text: 'I’ll start with the middleware and its tests.' },
        { id: 'm3', kind: 'step', at: now - 690_000, tool: 'Read', detail: 'server.ts', running: false },
        { id: 'm4', kind: 'step', at: now - 600_000, tool: 'Bash', detail: 'npm', running: false,
          result: { command: 'npm test -- rate-limit', output: 'rate limit\n  ✓ allows 100 requests a minute\n  ✗ answers 429 after that\n1 passed, 1 failed', cut: false, failed: true } },
        { id: 'm5', kind: 'assistant', at: now - 500_000, text: 'The counter is reset too early. Fixing that now.' },
        { id: 'm6', kind: 'step', at: now - 20_000, tool: 'Bash', detail: 'npm', running: true },
      ] },
    },
    busy: false,
    media: { title: 'Weightless', artist: 'Marconi Union', playing: true },
    volume: { volume: 46, muted: false, canControl: true },
    config: {
      version: '1',
      config: {
        weather: { city: 'Tallinn', lat: 59.4, lon: 24.7, unit: 'celsius' },
        display: { orientation: 'landscape' },
        opencode: { alwaysCountdownSec: 2 },
        shortcuts: [
          { id: 'terminal', label: 'Terminal', icon: '⌨️', color: '#8a8f98' },
          { id: 'vscode', label: 'VS Code', icon: '📝', color: '#2f80ed' },
          { id: 'browser', label: 'Browser', icon: '🌐', color: '#0ea5e9' },
          { id: 'spotify', label: 'Spotify', icon: '🎧', color: '#1db954' },
          { id: 'dnd', label: 'Do not disturb', icon: '🔕', color: '#f59e0b', toggle: true },
          { id: 'mute', label: 'Mute mic', icon: '🎙️', color: '#ef4444' },
          { id: 'monitor', label: 'Monitor', icon: '📊', color: '#22c55e' },
          { id: 'lock', label: 'Lock', icon: '🔒', color: '#ef4444' },
        ],
      },
    },
  };
}

// scripted answers, keyed on words in the question
function answer(S, text) {
  const t = text.toLowerCase();
  if (t.startsWith('add ')) {
    const line = text.slice(4);
    S.todos.push({ id: 'n' + S.todos.length, text: line, done: false, due: null, createdAt: Date.now(), doneAt: null });
    return { text: `Added “${line}” to your list.`, actions: [], changes: [`added “${line}”`] };
  }
  if (t.includes('focus')) return { text: 'Starting a 25 minute focus block.', actions: [{ type: 'start_focus', minutes: 25 }], changes: ['started the focus timer'] };
  if (t.includes('cobalt')) return { text: 'Cobalt it is.', actions: [{ type: 'set_look', key: 'accent', value: 'cobalt' }], changes: ['set accent to cobalt'] };
  if (t.includes('terminal')) return { text: 'Opening a terminal.', actions: [{ type: 'run_shortcut', id: 'terminal', label: 'Terminal' }], changes: ['run Terminal'] };
  if (t.includes('lock')) return { text: 'I couldn’t run that shortcut.', actions: [], changes: [] };
  return { text: 'One Company session is waiting for permission in storefront. Personal is at 93% of its 5-hour limit, which resets in 41 minutes.', actions: [], changes: [] };
}

export async function startMock(port = 0) {
  let S = freshState();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (url.pathname.startsWith('/assets/www/')) {
      const file = normalize(url.pathname.slice('/assets/www/'.length));
      try {
        const body = await readFile(join(www, file));
        res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
        return res.end(body);
      } catch { return send({}, 404); }
    }
    if (!url.pathname.startsWith('/agent/api/')) return send({}, 404);
    if (S.offline) return send({ error: 'unreachable' }, 502);
    if (!req.headers['x-phonebox-panel']) return send({}, 403);
    const path = url.pathname.slice('/agent/api'.length);
    const q = Object.fromEntries(url.searchParams);
    S.hits.push(path);
    if (req.method === 'POST') S.writes.push(path + url.search);

    if (path === '/alfred') {
      return send({ todos: S.todos, canUndo: S.removed.length > 0, prefs: S.prefs, accounts: S.accounts, other: [], github: S.github, battery: S.battery, chat: S.chat,
        assistant: { busy: S.busy, available: true, account: 'claude@Personal' }, local: S.local, pendingUsb: S.local ? S.pendingUsb : null });
    }
    if (path === '/alfred/session') {
      const talk = S.talks[q.id];
      if (!talk) return send({ found: false });
      const unchanged = q.have === talk.version;
      return send({ ...talk, unchanged, items: unchanged || !talk.enabled ? null : talk.items });
    }
    if (path === '/alfred/cloud') {
      if (q.op === 'add') {
        const id = /session_\w+/.exec(q.link)?.[0];
        if (!id) return send({ error: 'link' }, 400);
        S.cloud.push({ id, label: q.label || 'Cloud session', work: null });
      } else if (q.op === 'remove') S.cloud = S.cloud.filter((c) => c.id !== q.id);
      return send({ sessions: S.cloud });
    }
    if (path === '/alfred/start') {
      if (req.method !== 'POST') return send(S.start.error ? { error: S.start.error, projects: [] } : { projects: S.start.projects[q.account] || [] });
      if (S.start.refuse) return send({ error: S.start.refuse }, 409);
      S.talks.n1 = { found: true, status: 'busy', enabled: true, version: 'n1', instructions: { on: true, blocked: null, items: [] }, items: [{ id: 'n', kind: 'user', text: q.text }] };
      return send({ ok: true, session: 'n1' });
    }
    if (path === '/alfred/instruction') {
      const queue = S.talks[q.id].instructions;
      if (q.cancel) { queue.items = queue.items.filter((i) => i.id !== q.cancel); return send({ ok: true }); }
      if (queue.continues) {
        S.talks.s9 = { ...S.talks[q.id], status: 'busy', version: 'c1', instructions: { on: true, blocked: null, items: [] }, items: [{ id: 'c', kind: 'user', text: q.text }] };
        return send({ ok: true, continued: true, session: 's9' });
      }
      if (queue.blocked) return send({ error: queue.blocked }, 409);
      queue.items.push({ id: 'i' + queue.items.length, text: q.text, at: Date.now(), state: 'queued', doneAt: null });
      return send({ ok: true });
    }
    if (path === '/alfred/todo') {
      const t = S.todos.find((x) => x.id === q.id);
      if (q.op === 'add') S.todos.push({ id: 'n' + Date.now(), text: q.text, done: false, due: q.due || null, createdAt: Date.now(), doneAt: null });
      else if (q.op === 'toggle') { t.done = !t.done; t.doneAt = t.done ? Date.now() : null; }
      else if (q.op === 'rename') t.text = q.text;
      else if (q.op === 'due') t.due = q.due || null;
      else if (q.op === 'remove') { S.removed = [t]; S.todos = S.todos.filter((x) => x !== t); }
      else if (q.op === 'clear-done') { S.removed = S.todos.filter((x) => x.done); S.todos = S.todos.filter((x) => !x.done); }
      else if (q.op === 'undo') { S.todos.push(...S.removed); S.removed = []; }
      return send({ todos: S.todos, canUndo: S.removed.length > 0 });
    }
    if (path === '/alfred/prefs') {
      S.prefs[q.key] = q.value === 'true' ? true : q.value === 'false' ? false : /^-?[\d.]+$/.test(q.value) && q.key !== 'hour24' ? Number(q.value) : q.value;
      return send({ prefs: S.prefs });
    }
    if (path === '/alfred/ask') {
      if (S.busy) return send({ error: 'Still answering the last question.' }, 409);
      const id = ++S.seq + 1000;
      S.asks.push(q.text);
      S.busy = true;
      S.chat.push({ id, role: 'you', text: q.text, at: Date.now() });
      setTimeout(() => {
        const a = answer(S, q.text);
        S.chat.push({ id: id + 0.5, role: 'alfred', replyTo: id, text: a.text, actions: a.actions, changes: a.changes, at: Date.now() });
        S.busy = false;
      }, 300);
      return send({ id }, 202);
    }
    if (path === '/approvals') return send({ items: S.approvals, now: Date.now() });
    if (path.startsWith('/approvals/')) {
      const id = decodeURIComponent(path.slice('/approvals/'.length));
      if (!S.approvals.some((a) => a.id === id)) return send({}, 404);
      S.decisions.push({ id, ...q });
      S.approvals = S.approvals.filter((a) => a.id !== id);
      return send({ ok: true });
    }
    if (path === '/state') return send({ ts: Date.now(), evSeq: 0, events: [], media: S.media, audio: S.volume, toggles: { dnd: true }, cycles: {}, cfgVersion: S.config.version });
    if (path === '/config') return send(S.config);
    if (path === '/media') return send({ media: S.media });
    if (path.startsWith('/media/')) { if (path.endsWith('playpause')) S.media.playing = !S.media.playing; return send({ ok: true, media: S.media }); }
    if (path === '/volume') {
      if (q.level !== undefined) S.volume.volume = Number(q.level);
      if (q.op === 'mute') S.volume.muted = !S.volume.muted;
      return send(S.volume);
    }
    if (path.startsWith('/run/')) { S.ran.push(path.slice(5) + url.search); return send({}); }
    if (path === '/settings/usb-trust') { S.pendingUsb = S.pendingUsb.filter((s) => s !== q.serial); return send({ ok: true }); }
    if (path === '/phone/battery') return send({});
    return send({}, 404);
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/assets/www/index.html`,
    get state() { return S; },
    reset() { S = freshState(); },
    close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mock = await startMock(Number(process.env.PORT) || 8790);
  console.log('mock panel at ' + mock.url);
}
