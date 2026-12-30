import { calls, checkLayout, expect, mock, nav, open, shot, test } from './panel.js';

test('cloud sessions are added by link, open on claude.ai and show what GitHub says about their work', async ({ page }) => {
  await open(page);
  await nav(page, 'claude');
  const column = page.locator('.account-cloud');
  await expect(column).toContainText('Add a cloud session by its link');
  await column.getByRole('button', { name: 'Add' }).click();
  await expect(page.locator('#sheet')).toContainText('lets no other program list your cloud sessions');
  await page.getByLabel('Session link').fill('https://example.com');
  await page.locator('#sheet').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('#toast')).toHaveText('That is not a cloud session’s link. It looks like https://claude.ai/code/session_…');
  await page.getByLabel('Session link').fill('https://claude.ai/code/session_01AbCdEf');
  await page.getByLabel('Name', { exact: true }).fill('Nightly dependency check');
  await page.getByLabel('Pull request or branch').fill('acme/infra#61');
  await page.locator('#sheet').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.locator('.cloud-list .cloud')).toHaveCount(1);
  expect(mock.state.writes.at(-1)).toContain('work=acme%2Finfra%2361');
  await expect(page.getByLabel('Session link')).toHaveValue('');
  mock.state.cloud[0].work = { state: 'open', repo: 'acme/infra', number: 61, title: 'Update dependencies', ci: 'SUCCESS', updated: Date.now() - 7_200_000 };
  mock.state.cloud.push({ id: 'session_02AbCdEf', label: 'Port the importer', work: { state: 'pushed', repo: 'acme/app', branch: 'claude/importer', ci: null, updated: Date.now() - 300_000 } },
    { id: 'session_03AbCdEf', label: 'Triage issues', work: { state: 'none' } });
  await page.evaluate(() => window.onAndroidBack());
  await nav(page, 'claude');
  await expect(column).toContainText('Open #61 · checks passed · 2 h ago');
  await expect(column).toContainText('Pushed to claude/importer · 5 m ago');
  await expect(column).toContainText('No pull request found yet');
  await checkLayout(page, 'body');
  await expect(page.locator('#toast')).toBeHidden();
  await shot(page, '30-cloud');
  await column.getByRole('button', { name: 'Open Nightly dependency check on claude.ai' }).click();
  await column.getByRole('button', { name: 'Open pull request 61' }).click();
  expect(await calls(page, 'openCloudSession')).toEqual([['openCloudSession', 'test-key', 'session_01AbCdEf']]);
  expect(await calls(page, 'openGitHubPullRequest')).toEqual([['openGitHubPullRequest', 'test-key', 'acme/infra', 61]]);
  await column.getByRole('button', { name: 'Edit' }).click();
  await checkLayout(page, '#sheet');
  await shot(page, '31-cloud-edit');
  await page.getByRole('button', { name: 'Remove Triage issues' }).click();
  await expect(page.locator('.cloud-list .cloud')).toHaveCount(2);
});

test('cloud sessions are asked for only while the Claude view shows', async ({ page }) => {
  await open(page);
  await page.waitForTimeout(1500);
  expect(mock.state.hits).not.toContain('/alfred/cloud');
  await nav(page, 'claude');
  await expect.poll(() => mock.state.hits.filter((p) => p === '/alfred/cloud').length).toBe(1);
});
