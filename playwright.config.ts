import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  // Every test has its own browser profile, so they can run side by side.
  fullyParallel: true,
  workers: 4,
  reporter: 'list',
});
