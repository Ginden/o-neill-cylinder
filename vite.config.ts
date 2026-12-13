import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/',
  build: { target: 'es2022' },
  // LAB_PORT lets several checkouts run their own dev server and browser tests side by side.
  server: { port: Number(process.env.LAB_PORT ?? 5173), strictPort: true },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' }
});
