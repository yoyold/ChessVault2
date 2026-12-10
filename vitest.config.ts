import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Kept apart from vite.config.ts so the build's license plugin stays out of the test run.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // The suites share one IndexedDB per worker file; running files in parallel is fine, tests inside a file are not.
    sequence: { concurrent: false },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/test/**', 'src/**/*.test.{ts,tsx}', 'src/main.tsx'],
      reporter: ['text-summary', 'text'],
      // Floors just under the current figures (all files count towards the global ones): coverage may grow
      // but not shrink. Raise them when a change lifts the numbers. CI runs `npm run test:coverage`.
      thresholds: {
        statements: 56, branches: 44, functions: 44, lines: 61,
        'src/lib/**': { statements: 80, branches: 72, functions: 84, lines: 84 },
      },
    },
  },
});
