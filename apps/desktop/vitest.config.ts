import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    exclude: ['tests/**/*.browser.test.ts'],
    include: ['tests/**/*.test.{ts,tsx,js,mjs,cjs}'],
    testTimeout: 10_000,
  },
});
