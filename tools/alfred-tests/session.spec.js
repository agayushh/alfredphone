import { calls, checkLayout, expect, mock, nav, open, shot, test } from './panel.js';

const openSession = async (page) => {
  await open(page);
  await nav(page, 'claude');
  await page.locator('.view-claude .session-open', { hasText: 'Add rate limiting' }).click();
  await expect(page.locator('.talk > li')).toHaveCount(6);
};
const grow = (n, from = 0) => {
  const talk = mock.state.talks.s2;
  for (let i = 0; i < n; i++) talk.items.push({ id: `x${from + i}`, kind: 'assistant', at: Date.now(), text: `Progress line ${from + i}` });
  talk.version = 'v' + talk.items.length;
};
const left = (page) => page.locator('.talk-scroll').evaluate((e) => Math.round(e.scrollHeight - e.clientHeight - e.scrollTop));

test('a session opens with its messages, steps and command results in order, and what runs now', async ({ page }) => {
  await openSession(page);
  await expect(page.locator('.talk > li').nth(3)).toContainText('npm test -- rate-limit');
  await expect(page.locator('.talk > li').nth(3)).toContainText('1 passed, 1 failed');
  await expect(page.locator('.talk > li').nth(3)).toContainText('failed');
  await expect(page.locator('.talk-now')).toHaveText('Running now: Bash npm');
  await checkLayout(page, '#session');
  await shot(page, '25-session');
  await page.evaluate(() => window.onAndroidBack());
  await expect(page.locator('#session')).toBeHidden();
  await expect(page.locator('.view-claude')).toBeVisible();
  // the chat is not kept anywhere on the phone
  expect(await page.evaluate(() => JSON.stringify(localStorage) + document.body.textContent)).not.toContain('rate-limit');
});

test('a session opens from Home too', async ({ page }) => {
  await open(page);
  await page.locator('.home-attention .session-open').first().click();
  await expect(page.locator('#session')).toBeVisible();
  await expect(page.locator('#session h2')).toHaveText('Fix flaky checkout test');
  await expect(page.locator('#session')).toContainText('This session has ended.');
});

test('new output is followed, unless the reader scrolled up', async ({ page }) => {
  await openSession(page);
  grow(40);
  await expect(page.locator('.talk')).toContainText('Progress line 39');
  expect(await left(page)).toBeLessThan(5);
  await page.locator('.talk-scroll').evaluate((e) => { e.scrollTop = 200; });
  await expect(page.getByRole('button', { name: 'Latest' })).toBeVisible();
  const line = page.locator('.talk > li', { hasText: 'Progress line 2' }).first();
  const before = (await line.boundingBox()).y;
  mock.state.talks.s2.items.splice(0, 2); // the oldest lines fall off the top meanwhile
  grow(5, 40);
  await expect(page.locator('.talk')).toContainText('Progress line 44');
  expect(Math.abs((await line.boundingBox()).y - before)).toBeLessThan(3);
  await page.getByRole('button', { name: 'Latest' }).click();
  expect(await left(page)).toBeLessThan(5);
  await expect(page.getByRole('button', { name: 'Latest' })).toBeHidden();
});

test('the chat is asked for only while its screen is in sight', async ({ page }) => {
  await openSession(page);
  const asked = () => mock.state.hits.filter((p) => p === '/alfred/session').length;
  await expect.poll(asked, { timeout: 8000 }).toBeGreaterThan(1);
  await page.evaluate(() => window.onAppPause(true));
  await page.waitForTimeout(300);
  let n = asked();
  await page.waitForTimeout(4000);
  expect(asked()).toBe(n);
  await page.evaluate(() => window.onAppPause(false));
  await expect.poll(asked, { timeout: 6000 }).toBeGreaterThan(n);
  // the always-on display covers it
  await page.evaluate(() => import('./aod.js').then((aod) => aod.enter('manual')));
  await expect(page.locator('#aod')).toBeVisible();
  await page.waitForTimeout(300);
  n = asked();
  await page.waitForTimeout(4000);
  expect(asked()).toBe(n);
  await page.locator('#aod').click();
  await expect(page.locator('#aod')).toBeHidden();
  await page.locator('#session').getByRole('button', { name: 'Back' }).click();
  await page.waitForTimeout(300);
  n = asked();
  await page.waitForTimeout(3500);
  expect(asked()).toBe(n);
});

test('with the conversation off it says where to turn it on, and nothing is read as HTML', async ({ page }) => {
  mock.state.talks.s2.items[1].text = '<img src=x onerror="window.__pwned=1">';
  mock.state.talks.s2.items[3].result.output = '<img src=x onerror="window.__pwned=1">';
  await openSession(page);
  await expect(page.locator('.talk')).toContainText('<img');
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  Object.assign(mock.state.talks.s2, { enabled: false, version: null });
  await expect(page.locator('.talk')).toContainText('Show the conversation on the phone');
  await expect(page.locator('.talk')).not.toContainText('<img');
  expect((await calls(page, 'haptic')).length).toBeGreaterThan(0);
});

test('an instruction is queued, can be taken back, and says when it was delivered', async ({ page }) => {
  await openSession(page);
  const field = page.getByLabel('Next instruction');
  const queue = mock.state.talks.s2.instructions;
  await field.fill('Run the linter & fix "everything" #now');
  await page.getByRole('button', { name: 'Queue' }).click();
  await expect(page.locator('.talk-queue li')).toHaveText(/Run the linter.*Only queued: goes in when this turn ends/);
  expect(queue.items[0].text).toBe('Run the linter & fix "everything" #now');
  await expect(field).toHaveValue('');
  await checkLayout(page, '#session');
  await shot(page, '28-session-instruction');
  await page.getByRole('button', { name: /^Cancel/ }).click();
  await expect(page.locator('.talk-queue li')).toHaveCount(0);
  await field.fill('Then update the changelog');
  await field.press('Enter');
  await expect(page.locator('.talk-queue li')).toHaveCount(1);
  await field.fill('a draft'); // what is being typed survives every refresh
  Object.assign(queue.items[0], { state: 'delivered', doneAt: Date.now() });
  await expect(page.locator('.talk-standing')).toHaveText(/^Delivered \d\d:\d\d$/, { timeout: 6000 });
  await expect(page.getByRole('button', { name: /^Cancel/ })).toHaveCount(0);
  await expect(field).toHaveValue('a draft');
});

test('a session that cannot be reached says so, and nothing is lost', async ({ page }) => {
  await openSession(page);
  const talk = mock.state.talks.s2;
  const field = page.getByLabel('Next instruction');
  // it went idle between the last look and the tap
  await field.fill('one more thing');
  await page.route('**/alfred/session?*', (route) => route.abort());
  talk.instructions.blocked = 'idle';
  await page.getByRole('button', { name: 'Queue' }).click();
  await expect(page.locator('#toast')).toContainText('idle');
  await expect(field).toHaveValue('one more thing');
  await page.unroute('**/alfred/session?*');
  talk.status = 'idle';
  talk.instructions.items = [{ id: 'q', text: 'typed before it was stopped', at: Date.now(), state: 'queued', doneAt: null }];
  await expect(page.locator('.talk-hint')).toContainText('This session is idle', { timeout: 6000 });
  await expect(field).toBeDisabled();
  await expect(page.locator('.talk-standing')).toContainText('Only queued: the turn was stopped');
  await expect(page.locator('.talk-now')).toBeHidden();
  talk.instructions = { on: true, blocked: 'hook', items: [] };
  await expect(page.locator('.talk-hint')).toContainText('hook isn’t installed', { timeout: 6000 });
  await expect(field).toBeHidden();
  talk.instructions = { on: false, blocked: null, items: [] };
  await expect(page.locator('.talk-hint')).toContainText('Send instructions from the phone', { timeout: 6000 });
  await expect(field).toBeHidden();
  mock.state.talks.s2 = { found: false, instructions: { on: true, items: [{ id: 'q', text: 'too late', at: Date.now(), state: 'queued', doneAt: null }] } };
  await expect(page.locator('.talk-standing')).toHaveText('Not delivered: the session ended', { timeout: 6000 });
});

test('an idle session is continued, and its copy opens', async ({ page }) => {
  await openSession(page);
  Object.assign(mock.state.talks.s2, { status: 'idle', instructions: { on: true, blocked: 'idle', continues: true, items: [] } });
  const go = page.getByRole('button', { name: 'Continue' });
  await expect(go).toBeEnabled({ timeout: 6000 });
  await expect(page.locator('.talk-hint')).toContainText('continues it in the background');
  await checkLayout(page, '#session');
  await shot(page, '29-session-idle');
  await page.getByLabel('Next instruction').fill('Now write the tests');
  await go.click();
  await expect(page.locator('#toast')).toContainText('Continued in the background');
  await expect(page.locator('.talk')).toContainText('Now write the tests');
  await expect(page.getByRole('button', { name: 'Queue' })).toBeVisible();
  await expect(page.getByLabel('Next instruction')).toHaveValue('');
});
