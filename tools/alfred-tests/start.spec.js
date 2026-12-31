import { checkLayout, expect, mock, nav, open, shot, test } from './panel.js';

const sheet = (page) => page.locator('#sheet');

test('a new session is started in a chosen folder and opens', async ({ page }) => {
  await open(page);
  await nav(page, 'claude');
  await page.getByRole('button', { name: 'New session on Company' }).click();
  await expect(sheet(page)).toContainText('New session · Company');
  await expect(sheet(page).locator('.start-projects button')).toHaveCount(3);
  await sheet(page).getByRole('button', { name: 'gateway' }).click();
  await sheet(page).getByRole('button', { name: 'Start in gateway' }).click();
  await expect(page.locator('#toast')).toHaveText('Write what Claude should do.');
  expect(mock.state.writes.filter((w) => w.startsWith('/alfred/start'))).toEqual([]);
  await page.getByLabel('Task').fill('Update the changelog');
  await expect(page.locator('#toast')).toBeHidden({ timeout: 10_000 });
  await checkLayout(page, '#sheet');
  await shot(page, '32-new-session');
  await sheet(page).getByRole('button', { name: 'Start in gateway' }).click();
  await expect(page.locator('#session')).toContainText('Update the changelog');
  await expect(page.locator('#session h2')).toHaveText('gateway');
  await expect(sheet(page)).toBeHidden();
  expect(mock.state.writes.at(-1)).toMatch(/^\/alfred\/start\?account=claude&project=bb&text=Update/);
});

test('a refused start keeps what was typed, and each account has its own folders', async ({ page }) => {
  await open(page);
  await nav(page, 'claude');
  mock.state.start.refuse = 'trust';
  await page.getByRole('button', { name: 'New session on Personal' }).click();
  await expect(sheet(page).locator('.start-projects button')).toHaveCount(2);
  await page.getByLabel('Task').fill('Tidy up');
  await sheet(page).getByRole('button', { name: 'Start in alfred' }).click();
  await expect(page.locator('#toast')).toContainText('does not trust this folder yet');
  await expect(page.getByLabel('Task')).toHaveValue('Tidy up');
  await expect(sheet(page).getByRole('button', { name: 'Start in alfred' })).toBeEnabled();
});

test('it says why nothing can be started', async ({ page }) => {
  await open(page);
  await nav(page, 'claude');
  mock.state.start.error = 'off';
  await page.getByRole('button', { name: 'New session on Company' }).click();
  await expect(sheet(page)).toContainText('turn on “Send instructions from the phone”');
  await expect(page.getByLabel('Task')).toHaveCount(0);
});
