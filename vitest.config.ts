import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts (whose root is app/) so tests are found under tests/.
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
