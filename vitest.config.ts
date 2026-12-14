import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
  plugins: [WxtVitest()],
  test: {
    // Live-provider probes run only through their own scripts (they need TEST_API_KEY).
    include: process.env.MODEL_PROBE ? ['tests/model-cases/**/*.test.ts'] : ['tests/unit/**/*.test.ts'],
    environment: 'node',
  },
});
