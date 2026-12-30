// What every spec file shares: the mock computer, the Android app around the page, and small helpers.
import { test as base, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startMock } from './mock-server.mjs';

const shots = fileURLToPath(new URL('../../docs/screenshots/alfred', import.meta.url));
export let mock;

// the Android app around the page: records what the panel asks of it
const shell = () => {
  window.__phoneboxKey = 'test-key';
  window.__calls = [];
  const log = (name, result) => (key, ...args) => { window.__calls.push([name, key, ...args]); return typeof result === 'function' ? result(...args) : result; };
  window.Android = {
    battery: log('battery', () => JSON.stringify(window.__power || { level: 80, plugged: true, charging: true, temp: 30, source: 'usb' })),
    promptAlerts: log('promptAlerts', () => JSON.stringify(window.__prompts ||= { on: false, allowed: true })),
    setPromptAlerts: log('setPromptAlerts', (on) => { window.__prompts.on = on; }),
    openCloudSession: log('openCloudSession', true), openGitHubPullRequest: log('openGitHubPullRequest', true),
    setQuietStream: log('setQuietStream'), setOnBattery: log('setOnBattery'), setAttention: log('setAttention'),
    buzz: log('buzz'), haptic: log('haptic'), is24Hour: log('is24Hour', true), setBrightness: log('setBrightness'),
    setStandby: log('setStandby'), setHostLocked: log('setHostLocked'), setOrientation: log('setOrientation'), setVolumeKeys: log('setVolumeKeys'),
    connectionSettings: log('connectionSettings'), systemTheme: log('systemTheme', () => window.__theme || 'dark'),
    canListen: log('canListen', true), listen: log('listen', 7), stopListening: log('stopListening'), cancelListening: log('cancelListening'),
  };
};

export { expect };
export const test = base.extend({
  computer: [async ({}, use) => {
    await mkdir(shots, { recursive: true });
    mock = await startMock();
    await use(mock);
    await mock.close();
  }, { scope: 'worker', auto: true }],
  page: async ({ page }, use) => {
    mock.reset();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
    await page.route('https://api.open-meteo.com/**', (route) => route.fulfill({ json: {
      current: { temperature_2m: 24.2, weather_code: 2 },
      daily: { temperature_2m_max: [29], temperature_2m_min: [18], precipitation_probability_max: [40] } } }));
    await page.addInitScript(shell);
    await use(page);
    expect(errors).toEqual([]);
  },
});

export async function open(page) {
  await page.goto(mock.url);
  await expect(page.locator('.home-accounts .account-line')).toHaveCount(2);
  await page.evaluate(() => document.fonts.ready);
}
export const shot = (page, name) => page.screenshot({ path: `${shots}/${name}.png`, scale: 'css' });
export const calls = (page, name) => page.evaluate((n) => window.__calls.filter((c) => c[0] === n), name);
export const nav = (page, key) => page.locator('#nav-' + key).click();

/** Every control that can be tapped is at least 44 px both ways, and nothing sticks out of the screen. */
export async function checkLayout(page, scope) {
  const bad = await page.locator(scope).evaluate((root) => {
    const out = [];
    for (const el of root.querySelectorAll('button, a.btn, input:not([type=hidden])')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      let clipped = false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p);
        if (s.overflowY !== 'visible' || s.overflowX !== 'visible') {
          const b = p.getBoundingClientRect();
          if (r.bottom > b.bottom + 1 || r.top < b.top - 1) clipped = true; // scrolled out of a list
        }
      }
      if (clipped) continue;
      const name = `${el.tagName}.${el.className} "${el.textContent.slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`;
      if (r.width < 43.5 || r.height < 43.5) out.push('small: ' + name);
      if (r.right > innerWidth + 1 || r.bottom > innerHeight + 1 || r.left < -1 || r.top < -1) out.push('off screen: ' + name);
    }
    return out;
  });
  expect(bad).toEqual([]);
}

