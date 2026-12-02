import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// The admin console, served by Express only on ADMIN_HOST (see admin/server/index.js).
// It is a separate build from the seller app, so no admin code ever ships in the seller bundle.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5174, proxy: { '/admin-api': 'http://localhost:3000' } },
});
