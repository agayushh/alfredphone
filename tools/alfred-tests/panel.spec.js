import { calls, checkLayout, expect, mock, nav, open, shot, test } from './panel.js';

test('home shows the clock, both accounts, what needs attention and the next to-dos', async ({ page }) => {
  await open(page);
  await expect(page.locator('.home-lead .clock')).toBeVisible();
  await expect(page.locator('.weather')).toContainText('24°');
  await expect(page.locator('.home-accounts')).toContainText('Company');
  await expect(page.locator('.home-accounts')).toContainText('93%');
  await expect(page.locator('.home-attention')).toContainText('1 session needs you');
  await expect(page.locator('.home-todos .todo')).toHaveCount(3);
  await expect(page.locator('.github')).toContainText('2 to review');
  // nothing on Home needs scrolling
  expect(await page.locator('.home-rest').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
  await checkLayout(page, 'body');
  await shot(page, '01-home-dark');
  await page.locator('.github').click();
  await expect(page.locator('#sheet')).toContainText('Rotate signing keys');
  await shot(page, '02-pull-requests');
});

test('a failed reading is one plain sentence and a plan is named once', async ({ page }) => {
  const [company, personal] = mock.state.accounts;
  company.error = 'Could not fetch quota: The request was canceled due to the configured HttpClient.Timeout of 15 seconds elapsing.';
  personal.plan = 'Max · Max 20x';
  await open(page);
  await expect(page.locator('.weather')).toContainText(' · ');
  await nav(page, 'claude');
  await expect(page.locator('body')).toContainText('Couldn’t reach Claude just now. Last read');
  await expect(page.locator('body')).not.toContainText('HttpClient');
  await expect(page.locator('.plan').nth(1)).toHaveText('Max 20x');
});

test('light theme follows the phone', async ({ page }) => {
  await page.addInitScript(() => { window.__theme = 'light'; });
  await open(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await shot(page, '03-home-light');
  await page.evaluate(() => { window.__theme = 'dark'; window.onAndroidTheme(); });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('every view is reachable by the rail, a swipe and the volume keys, and Back comes home', async ({ page }) => {
  await open(page);
  await nav(page, 'claude');
  await expect(page.locator('.view-claude .account:not(.account-cloud)')).toHaveCount(2);
  await expect(page.locator('.view-claude')).toContainText('resets in');
  await expect(page.locator('.view-claude')).toContainText('Fix flaky checkout test');
  await checkLayout(page, 'body');
  await shot(page, '04-claude');
  await page.evaluate(() => window.onAndroidKey('next'));
  await expect(page.locator('.view-todo')).toBeVisible();
  await page.locator('#main').evaluate((main) => {
    const touch = (x) => new Touch({ identifier: 1, target: main, clientX: x, clientY: 200 });
    main.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [touch(600)] }));
    main.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [touch(300)] }));
  });
  await expect(page.locator('.view-control')).toBeVisible();
  await page.evaluate(() => window.onAndroidBack());
  await expect(page.locator('.view-home')).toBeVisible();
});

test('to-do: add, tick, rename, remove with undo, clear done', async ({ page }) => {
  await open(page);
  await nav(page, 'todo');
  await page.getByLabel('New to-do').fill('Write the changelog');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.todo-list')).toContainText('Write the changelog');
  await checkLayout(page, 'body');
  await shot(page, '05-todo');
  await page.getByRole('checkbox', { name: 'Complete Book the dentist' }).click();
  await expect(page.locator('.todo-list')).not.toContainText('Book the dentist');
  await page.getByRole('button', { name: 'Reply to Sam about the release notes', exact: true }).click();
  await page.getByLabel('To-do text').fill('Reply to Sam');
  await page.waitForTimeout(4500); // a refresh must not wipe what is being typed
  await expect(page.getByLabel('To-do text')).toHaveValue('Reply to Sam');
  await shot(page, '06-todo-edit');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.todo-list')).toContainText('Reply to Sam');
  await page.getByRole('button', { name: 'Reply to Sam', exact: true }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.locator('.todo-list')).not.toContainText('Reply to Sam');
  await page.locator('#toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.todo-list')).toContainText('Reply to Sam');
  await page.getByRole('button', { name: 'Clear done' }).click();
  await expect.poll(() => mock.state.todos.filter((t) => t.done).length).toBe(0);
});

test('control: shortcuts run, media and volume are sent', async ({ page }) => {
  await open(page);
  await nav(page, 'control');
  await expect(page.locator('.key')).toHaveCount(8);
  await expect(page.locator('.key[data-on=true]')).toContainText('Do not disturb');
  await expect(page.locator('.track')).toHaveText('Weightless');
  await checkLayout(page, 'body');
  await shot(page, '07-control');
  await page.locator('.key', { hasText: 'Terminal' }).click();
  await expect.poll(() => mock.state.ran).toEqual(['terminal']);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Mute', exact: true }).click();
  await page.getByLabel('Volume').fill('70');
  await expect.poll(() => mock.state.volume).toMatchObject({ volume: 70, muted: true });
  expect(mock.state.writes).toContain('/media/next');
});

test('focus timer runs, survives a reload and wakes the panel when done', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await nav(page, 'focus');
  await shot(page, '08-focus');
  await checkLayout(page, 'body');
  await page.getByRole('button', { name: 'Start' }).click();
  await page.clock.fastForward('01:00');
  await expect(page.locator('.focus-time')).toHaveText(/2[34]:\d\d/);
  await page.reload();
  await nav(page, 'focus');
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await nav(page, 'home');
  await page.getByRole('button', { name: 'Always-on display' }).click();
  await page.clock.fastForward('25:00');
  await expect(page.locator('#aod')).toBeHidden();
  await expect(page.locator('.focus-note')).toContainText('Take the break');
});

test('always-on display: dims, wakes on a tap, shifts, and has its faces', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Always-on display' }).click();
  await expect(page.locator('#aod')).toBeVisible();
  await expect(page.locator('#aod .aod-usage p')).toHaveCount(2);
  expect((await calls(page, 'setBrightness')).at(-1)).toEqual(['setBrightness', 'test-key', 0.08]);
  expect(await page.locator('#aod').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(0, 0, 0)');
  await shot(page, '09-aod-bold');
  await page.locator('#aod').click();
  await expect(page.locator('#aod')).toBeHidden();
  expect((await calls(page, 'setBrightness')).at(-1)).toEqual(['setBrightness', 'test-key', -1]);
  for (const [face, size, name] of [['thin', 'xl', '10-aod-thin-xl'], ['analog', 'l', '11-aod-analog'], ['stacked', 'xl', '12-aod-stacked-xl'], ['digital', 'xl', '12b-aod-bold-xl']]) {
    mock.state.prefs = { aodFace: face, aodSize: size };
    await page.reload();
    await expect(page.locator('.home-accounts .account-line')).toHaveCount(2);
    await page.getByRole('button', { name: 'Always-on display' }).click();
    await expect(page.locator(`#aod .face-${face}`)).toBeVisible();
    await page.evaluate(() => { document.querySelector('.aod-stage').style.transform = 'none'; });
    const out = await page.locator('#aod').evaluate((root) => [...root.querySelectorAll('.clock, .aod-side, .aod-date')]
      .map((e) => e.getBoundingClientRect()).filter((r) => r.width && (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight)).length);
    expect(out).toBe(0);
    await shot(page, name);
  }
});

test('always-on display starts when idle and on the night schedule', async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 0, 5, 22, 0, 0) });
  await open(page);
  await page.clock.runFor(301_000);
  await expect(page.locator('#aod')).toBeVisible();
  await page.locator('#aod').click();
  await page.evaluate(() => localStorage.setItem('alfred.prefs', JSON.stringify({ aodNight: true, aodNightStart: '22:00', aodNightEnd: '06:00', aodIdleSec: 0 })));
  mock.state.prefs = { aodNight: true, aodNightStart: '22:00', aodNightEnd: '06:00', aodIdleSec: 0 };
  await page.reload();
  await page.clock.runFor(65_000);
  await expect(page.locator('#aod')).toBeVisible();
});

test('customise: choices apply at once, are saved, and are there again with the computer off', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Customise' }).click();
  await checkLayout(page, '#customise');
  await shot(page, '13-customise');
  await page.locator('[data-pref=theme][data-value=light]').click();
  await page.locator('[data-pref=accent][data-value=moss]').click();
  await page.locator('[data-pref=radius][data-value=round]').click();
  await page.locator('[data-pref=density][data-value=compact]').click();
  await page.locator('[data-pref=clockFace][data-value=stacked]').click();
  await page.locator('[data-section=github] [role=switch]').click();
  await page.getByRole('button', { name: 'Move To-do up' }).click();
  await expect.poll(() => mock.state.prefs.accent).toBe('moss');
  await expect.poll(() => mock.state.prefs.homeSections).toBe('clock,weather,accounts,todos,attention');
  await page.locator('[data-pref=aodFace][data-value=analog]').scrollIntoViewIfNeeded();
  await shot(page, '14-customise-aod');
  await page.getByRole('button', { name: 'Done' }).click();
  await shot(page, '15-home-customised');
  mock.state.offline = true;
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'moss');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.home-lead .face-stacked')).toBeVisible();
  await expect(page.locator('.github')).toHaveCount(0);
});

test('offline: one line says so, the clock and always-on display keep working, and it recovers', async ({ page }) => {
  await open(page);
  mock.state.offline = true;
  await expect(page.locator('#offline')).toContainText('Computer not reachable', { timeout: 10_000 });
  await expect(page.locator('.home-lead .clock')).toBeVisible();
  await checkLayout(page, 'body');
  expect(await page.locator('.home-rest').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
  await shot(page, '16-offline');
  await page.getByRole('button', { name: 'Always-on display' }).click();
  await expect(page.locator('#aod .aod-alert')).toContainText('not reachable');
  await page.locator('#aod').click();
  mock.state.offline = false;
  await expect(page.locator('#offline')).toBeHidden({ timeout: 15_000 });
});

const prompt = (extra = {}) => ({ id: 'ap1', source: 'Claude Code', project: 'storefront', session: 's1', cwd: '/home/dev/code/storefront', tool: 'Bash',
  detail: 'npm test -- --filter checkout', description: 'Run the checkout tests', createdAt: Date.now(), expiresAt: Date.now() + 90_000, kind: 'permission', ...extra });
const arrive = (page) => page.evaluate(() => window.onAgentStream('event', JSON.stringify({ kind: 'approval' })));

test('approval: wakes the display, shows the command, Back does not dismiss it, the next one queues', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Always-on display' }).click();
  mock.state.approvals = [prompt(), prompt({ id: 'ap2', tool: 'Write', detail: 'src/index.ts', description: null })];
  await arrive(page);
  await expect(page.locator('#approval')).toBeVisible();
  await expect(page.locator('#aod')).toBeHidden();
  await expect(page.locator('.ap-detail')).toHaveText('npm test -- --filter checkout');
  await expect(page.locator('.ap-count')).toHaveText('1 of 2');
  expect((await calls(page, 'buzz')).length).toBeGreaterThan(0);
  await checkLayout(page, '#approval');
  await shot(page, '17-approval');
  await page.evaluate(() => window.onAndroidBack());
  await expect(page.locator('#approval')).toBeVisible();
  await page.locator('#approval').getByRole('button', { name: 'Allow', exact: true }).click();
  await expect(page.locator('.ap-tool')).toHaveText('Write');
  await page.locator('#approval').getByRole('button', { name: 'Deny' }).click();
  await expect(page.locator('#approval')).toBeHidden();
  expect(mock.state.decisions).toEqual([{ id: 'ap1', decision: 'allow' }, { id: 'ap2', decision: 'deny' }]);
});

test('approval: a high-risk one needs a second, deliberate tap and shows the whole command', async ({ page }) => {
  await open(page);
  const command = Array.from({ length: 30 }, (_, i) => `rm -rf build/output-${i} \\`).join('\n') + '\necho END-OF-COMMAND';
  mock.state.approvals = [prompt({ highRisk: true, detail: command, always: true, alwaysPattern: 'rm *' })];
  await arrive(page);
  const allow = page.locator('#approval .ap-foot .btn.primary:visible');
  await expect(page.locator('.ap-detail')).toContainText('END-OF-COMMAND');
  await expect(page.locator('.ap-risk')).toBeVisible();
  await expect(page.getByRole('button', { name: /Always allow/ })).toBeDisabled();
  await checkLayout(page, '#approval .ap-foot');
  await allow.click();
  await expect(allow).toContainText('Tap again to confirm');
  await allow.click(); // too fast: an accidental double tap
  expect(mock.state.decisions).toEqual([]);
  await shot(page, '18-approval-high-risk');
  await page.getByRole('button', { name: 'More below' }).click();
  await expect.poll(() => page.locator('.ap-body').evaluate((b) => b.scrollTop)).toBeGreaterThan(100);
  await page.waitForTimeout(500);
  await allow.click();
  await expect.poll(() => mock.state.decisions).toEqual([{ id: 'ap1', decision: 'allow' }]);
});

test('approval: questions with options, a typed answer and a reply card', async ({ page }) => {
  await open(page);
  mock.state.approvals = [prompt({ id: 'q1', kind: 'question', tool: 'Question', detail: '', description: 'Which database should the tests use?', custom: true,
    options: [{ value: 'sqlite', label: 'SQLite', description: 'Fast, in memory' }, { value: 'postgres', label: 'Postgres', description: 'Matches production' }] })];
  await arrive(page);
  await expect(page.locator('.ap-opt')).toHaveCount(2);
  await expect(page.locator('#approval').getByRole('button', { name: 'Allow', exact: true })).toBeHidden();
  await shot(page, '19-approval-question');
  await page.locator('.ap-opt', { hasText: 'Postgres' }).click();
  await expect.poll(() => mock.state.decisions.at(-1)).toEqual({ id: 'q1', decision: 'answer', value: 'postgres' });
  mock.state.approvals = [prompt({ id: 'q2', kind: 'question', reply: true, custom: true, tool: 'Finished', detail: '', description: 'Done. Anything else?' })];
  await arrive(page);
  await expect(page.locator('#approval').getByRole('button', { name: 'Done' })).toBeVisible();
  await page.getByLabel('Your answer').fill('run the linter too');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect.poll(() => mock.state.decisions.at(-1)).toEqual({ id: 'q2', decision: 'answer', value: 'run the linter too' });
});

test('approval: several questions, one with more than one choice, are answered together', async ({ page }) => {
  await open(page);
  const questions = [
    { question: 'Which database should the tests use?', header: 'Database', multi: false, options: [{ value: 'SQLite', label: 'SQLite', description: 'Fast, in memory' }, { value: 'Postgres', label: 'Postgres' }] },
    { question: 'What else belongs in this change?', header: 'Extras', multi: true, options: [{ value: 'Docs', label: 'Docs' }, { value: 'Changelog', label: 'Changelog' }, { value: 'CI', label: 'CI' }] },
  ];
  mock.state.approvals = [prompt({ id: 'q3', kind: 'question', tool: 'Claude has a question', description: null, detail: 'Database: Which…', custom: true, questions })];
  await arrive(page);
  const send = page.getByRole('button', { name: 'Send answers' });
  await expect(page.locator('.ap-ask')).toHaveCount(2);
  await expect(page.locator('.ap-detail')).toBeHidden();
  await expect(send).toBeDisabled();
  await page.getByRole('radio', { name: /Postgres/ }).click();
  await page.getByRole('radio', { name: /SQLite/ }).click();
  await expect(page.getByRole('radio', { name: /Postgres/ })).toHaveAttribute('aria-checked', 'false');
  await expect(send).toBeDisabled();
  await page.getByRole('checkbox', { name: 'CI' }).click();
  await page.getByRole('checkbox', { name: 'Docs' }).click();
  await expect(send).toBeEnabled();
  await checkLayout(page, '#approval');
  await shot(page, '26-approval-questions');
  // a typed answer replaces a single choice, and adds to several
  await page.getByLabel('Your own answer to: Which database should the tests use?').fill('MariaDB');
  await expect(page.getByRole('radio', { name: /SQLite/ })).toHaveAttribute('aria-checked', 'false');
  await page.getByLabel('Your own answer to: What else').fill('a migration note');
  await arrive(page); // the same card again: what was chosen stays
  await send.click();
  await expect.poll(() => mock.state.decisions.length).toBe(1);
  expect(mock.state.decisions[0].decision).toBe('answers');
  expect(JSON.parse(mock.state.decisions[0].value)).toEqual([{ pick: [], text: 'MariaDB' }, { pick: [0, 2], text: 'a migration note' }]);
  mock.state.approvals = [prompt({ id: 'q4', kind: 'question', detail: '', questions })];
  await arrive(page);
  await expect(page.locator('.ap-ask input')).toHaveCount(0); // no typed answers without their switch
  await expect(send).toBeDisabled();
  await page.getByRole('button', { name: 'Answer on the computer' }).click();
  await expect.poll(() => mock.state.decisions.at(-1)).toEqual({ id: 'q4', decision: 'skip' });
});

test('approval: an expired one locks and leaves', async ({ page }) => {
  await open(page);
  mock.state.approvals = [prompt({ expiresAt: Date.now() + 1500 })];
  await arrive(page);
  await expect(page.locator('#approval').getByRole('button', { name: 'Allow', exact: true })).toBeDisabled({ timeout: 5000 });
  mock.state.approvals = [];
  await expect(page.locator('#approval')).toBeHidden({ timeout: 8000 });
  expect(mock.state.decisions).toEqual([]);
});

test('Alfred: a question is answered and accepted actions are carried out once', async ({ page }) => {
  await open(page);
  await nav(page, 'ask');
  await checkLayout(page, '#alfred .drawer');
  await shot(page, '20-alfred-empty');
  const say = async (text) => {
    await page.getByLabel('Message to Alfred').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
  };
  await say('What needs me right now?');
  await expect(page.locator('.msg[data-from=alfred]')).toHaveCount(1);
  await say('add Buy coffee beans');
  await expect(page.locator('.msg[data-from=alfred]')).toHaveCount(2);
  await expect(page.locator('.changes').last()).toContainText('added “Buy coffee beans”');
  await shot(page, '21-alfred-answer');
  await say('make it cobalt');
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'cobalt');
  await say('open the terminal');
  await expect.poll(() => mock.state.ran).toEqual(['terminal']);
  await say('lock the computer');
  await expect(page.locator('.msg[data-from=alfred]').last()).toContainText('couldn’t');
  await say('start a focus block');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('alfred.timer'))?.endAt > Date.now())).toBeTruthy();
  await page.reload();
  await page.waitForTimeout(1500);
  expect(mock.state.ran).toEqual(['terminal']); // not run again after a reload
});

test('Alfred: speech goes through the app and is sent', async ({ page }) => {
  await open(page);
  await nav(page, 'ask');
  await page.getByRole('button', { name: 'Speak' }).click();
  await page.evaluate(() => { window.onAndroidSpeech('ready', '', 7); window.onAndroidSpeech('partial', 'what needs', 7); });
  await expect(page.getByLabel('Message to Alfred')).toHaveValue('what needs');
  await page.evaluate(() => window.onAndroidSpeech('final', 'what needs me', 7));
  await expect.poll(() => mock.state.asks).toEqual(['what needs me']);
  expect((await calls(page, 'listen'))[0]).toEqual(['listen', 'test-key', '', false]);
});

test('on the computer a waiting phone can be trusted; on a phone the button is never there', async ({ page }) => {
  mock.state.pendingUsb = ['TEST-SERIAL'];
  await open(page);
  await expect(page.getByRole('button', { name: 'Trust' })).toHaveCount(0);
  mock.state.local = true;
  await expect(page.getByRole('button', { name: 'Trust' })).toBeVisible({ timeout: 10_000 });
  await shot(page, '22-trust-on-computer');
  await page.getByRole('button', { name: 'Trust' }).click();
  await expect(page.getByRole('button', { name: 'Trust' })).toHaveCount(0);
});

test('nothing from the computer is read as HTML', async ({ page }) => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  mock.state.todos[0].text = evil;
  mock.state.accounts[0].sessions[0].title = evil;
  await open(page);
  await expect(page.locator('.home-todos')).toContainText('<img');
  await nav(page, 'claude');
  await expect(page.locator('.view-claude')).toContainText('<img');
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
});

test('prompts in the background are the app’s own switch, off until it is turned on', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Customise' }).click();
  const toggle = page.locator('[data-app=promptAlerts]');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect((await calls(page, 'setPromptAlerts'))).toEqual([['setPromptAlerts', 'test-key', true]]);
  const finished = page.locator('[data-pref=noticeFinished]');
  await expect(finished).toHaveAttribute('aria-checked', 'true');
  const health = page.locator('[data-pref=noticeHealth]');
  await expect(health).toHaveAttribute('aria-checked', 'true');
  await health.scrollIntoViewIfNeeded();
  await checkLayout(page, '#customise');
  await shot(page, '27-customise-prompts');
  await page.evaluate(() => { window.__prompts.allowed = false; window.onPromptAlerts(); });
  await expect(page.locator('#customise .warn')).toContainText('Notifications are off for Alfred');
  expect(mock.state.writes.filter((w) => w.includes('prefs'))).toEqual([]); // not a preference of the computer's
  await finished.click();
  await expect(finished).toHaveAttribute('aria-checked', 'false');
  await expect.poll(() => mock.state.prefs.noticeFinished).toBe(false);
});

const unplugged = () => { window.__power = { level: 55, plugged: false, charging: false }; };
const power = (page, p) => page.evaluate((v) => { window.__power = v; window.onAndroidPower(JSON.stringify(v)); }, p);

test('always-on display shows both batteries, and only the ones it knows', async ({ page }) => {
  await open(page);
  await expect(page.locator('.home-batteries [data-battery=phone]')).toContainText('80%');
  await expect(page.locator('.home-batteries [data-battery=laptop]')).toContainText('60%');
  expect(await page.locator('.home-rest').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
  await shot(page, '23-home-batteries');
  await page.getByRole('button', { name: 'Always-on display' }).click();
  const phone = page.locator('.aod-battery [data-battery=phone]'), laptop = page.locator('.aod-battery [data-battery=laptop]');
  await expect(phone).toContainText('Phone80%');
  await expect(phone.locator('[data-mark=charging]')).toBeVisible();
  await expect(laptop).toContainText('Laptop60%');
  await expect(laptop.locator('[data-mark=plugged]')).toBeVisible();
  await page.evaluate(() => { document.querySelector('.aod-stage').style.transform = 'none'; });
  await shot(page, '24-aod-batteries');
  await power(page, { level: 41, plugged: false, charging: false });
  await expect(phone).toContainText('41%');
  await expect(phone.locator('.mark')).toHaveCount(0);
  // the computer goes: its reading goes with it, the phone's stays
  mock.state.offline = true;
  await page.evaluate(() => window.onAgentStream('close', '{}'));
  await expect(laptop).toHaveCount(0, { timeout: 15_000 });
  await expect(phone).toBeVisible();
});

test('a computer without a battery shows none, and the switch hides them all', async ({ page }) => {
  mock.state.battery = null;
  await open(page);
  await page.getByRole('button', { name: 'Always-on display' }).click();
  await expect(page.locator('.aod-battery [data-battery=phone]')).toBeVisible();
  await expect(page.locator('.aod-battery [data-battery=laptop]')).toHaveCount(0);
  await page.locator('#aod').click();
  await page.getByRole('button', { name: 'Customise' }).click();
  await page.locator('[data-pref=aodBattery]').click();
  await page.locator('[data-pref=batteryOffMin][data-value="15"]').click();
  await expect.poll(() => mock.state.prefs).toMatchObject({ aodBattery: false, batteryOffMin: 15 });
  expect((await calls(page, 'setOnBattery')).at(-1)).toEqual(['setOnBattery', 'test-key', 15]);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'Always-on display' }).click();
  await expect(page.locator('.aod-battery')).toBeHidden();
});

test('on battery the clock comes after 30 seconds, very dim; plugged in it waits as before', async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.clock.runFor(60_000);
  await expect(page.locator('#aod')).toBeHidden();
  await power(page, { level: 55, plugged: false, charging: false });
  await page.clock.runFor(2000);
  await expect(page.locator('#aod')).toBeVisible();
  expect((await calls(page, 'setBrightness')).at(-1)).toEqual(['setBrightness', 'test-key', 0.02]);
  await power(page, { level: 55, plugged: true, charging: true });
  await expect.poll(async () => (await calls(page, 'setBrightness')).at(-1)).toEqual(['setBrightness', 'test-key', 0.08]);
});

/** Lets the panel run on a stream that brings a beat every 10 s, and counts its timers and requests for some minutes. */
async function countAod(page, { live = true } = {}) {
  await page.clock.install({ time: new Date(2026, 0, 5, 12, 0, 0) });
  // registered after the fake clock, so that it wraps the clock's timers
  await page.addInitScript(() => {
    window.__timers = 0;
    for (const name of ['setTimeout', 'setInterval']) {
      const real = window[name];
      window[name] = (fn, ms, ...rest) => real(typeof fn === 'function' ? (...a) => { if (ms !== 4000 && ms !== 8000) window.__timers++; return fn(...a); } : fn, ms, ...rest);
    }
  });
  await open(page);
  const beat = () => page.evaluate(() => window.onAgentStream('state', JSON.stringify({ evSeq: 0 })));
  if (live) await page.evaluate(() => window.onAgentStream('open', '{}'));
  await beat();
  await page.getByRole('button', { name: 'Always-on display' }).click();
  const run = async (seconds) => {
    // a second at a time, so that the mock's answers arrive before the clock runs on
    for (let s = 0; s < seconds; s++) {
      if (live && s % 10 === 0) await beat();
      await page.clock.runFor(1000);
      await page.waitForTimeout(10);
    }
  };
  await run(60);
  const start = await page.evaluate(() => window.__timers);
  mock.state.hits.length = 0;
  await run(300);
  const per = (n) => n / 5;
  const hit = (p) => per(mock.state.hits.filter((x) => x === p).length);
  return { timers: per(await page.evaluate(() => window.__timers) - start), total: per(mock.state.hits.length),
    state: hit('/state'), data: hit('/alfred'), approvals: hit('/approvals') };
}

test('always-on display does next to nothing between minutes while the stream is up', async ({ page }) => {
  const c = await countAod(page);
  console.log('AOD per minute, stream up:', JSON.stringify(c));
  expect((await calls(page, 'setQuietStream')).at(-1)).toEqual(['setQuietStream', 'test-key', true]);
  expect(c.state).toBe(0);
  expect(c.data).toBeLessThanOrEqual(1.2);
  expect(c.approvals).toBeLessThanOrEqual(1.2);
  expect(c.total).toBeLessThanOrEqual(3);
  expect(c.timers).toBeLessThanOrEqual(10);
  await page.locator('#aod').click();
  expect((await calls(page, 'setQuietStream')).at(-1)).toEqual(['setQuietStream', 'test-key', false]);
});

test('without a stream the always-on display asks every five seconds for requests', async ({ page }) => {
  const c = await countAod(page, { live: false });
  console.log('AOD per minute, stream down:', JSON.stringify(c));
  expect(c.approvals).toBeGreaterThanOrEqual(10);
  expect(c.state).toBeLessThanOrEqual(12.5);
});

test('a focus timer ends on time in the always-on display, and holds the screen meanwhile', async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 0, 5, 12, 0, 17) });
  await page.addInitScript(unplugged);
  await open(page);
  await nav(page, 'focus');
  await page.getByRole('button', { name: 'Start' }).click();
  await expect.poll(async () => { await page.clock.runFor(1000); return (await calls(page, 'setAttention')).at(-1)?.[2]; }).toBe(true);
  await page.clock.runFor(31_000);
  await expect(page.locator('#aod')).toBeVisible();
  await expect(page.locator('.aod-alert')).toContainText('Focus 24 min');
  await page.clock.runFor(24 * 60_000);
  await expect(page.locator('#aod')).toBeVisible();
  await page.clock.runFor(40_000);
  await expect(page.locator('#aod')).toBeHidden();
  await expect(page.locator('.focus-note')).toContainText('Take the break');
});
