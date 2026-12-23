/// <reference types="vitest" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: '/tallyo/',
  plugins: [react()],
  build: { outDir: 'dist', chunkSizeWarningLimit: 1600 },
  test: {
    environment: 'node',
    pool: 'threads',
    include: ['tests/unit/**/*.test.ts'],
    setupFiles: ['tests/unit/setup.ts'],
    testTimeout: 60000,
  },
});
