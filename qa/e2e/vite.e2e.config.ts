import { fileURLToPath } from 'node:url';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The Gnomon website, served for the e2e stack and talking to the test API. */
export default defineConfig({
  root: fileURLToPath(new URL('../../apps/web', import.meta.url)),
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: Number(process.env.E2E_WEB_PORT ?? 5174),
    strictPort: true,
    proxy: {
      '/api': { target: process.env.E2E_API_URL ?? 'http://127.0.0.1:4100', changeOrigin: true },
    },
  },
});
