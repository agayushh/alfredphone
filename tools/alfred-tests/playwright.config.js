import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.js',
  workers: 1,
  timeout: 30_000,
  reporter: 'list',
  // the phone: a Samsung A52 on its side
  use: { viewport: { width: 914, height: 411 }, deviceScaleFactor: 2, hasTouch: true },
});
