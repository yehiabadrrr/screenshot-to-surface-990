import { defineConfig } from 'vitest/config';

// `npm run test:ai-live`: the same test conversations, answered by the real model. It costs money (a few US
// cents for the whole set), so it runs only when asked for, and needs ANTHROPIC_API_KEY.
export default defineConfig({
  test: {
    include: ['tests/live/**/*.test.ts'],
    globalSetup: ['tests/global-setup.ts'],
    setupFiles: ['tests/live/setup.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
