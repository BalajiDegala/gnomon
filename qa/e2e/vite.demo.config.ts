import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The production build of the website for the demo stack (scripts/demo.sh). */
export default defineConfig({
  root: fileURLToPath(new URL('../../apps/web', import.meta.url)),
  plugins: [react()],
  build: { outDir: fileURLToPath(new URL('./.run-demo/web-dist', import.meta.url)) },
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.E2E_WEB_PORT ?? 5274),
    strictPort: true,
    proxy: {
      '/api': { target: process.env.E2E_API_URL ?? 'http://127.0.0.1:4200', changeOrigin: true },
    },
  },
});
