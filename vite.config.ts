import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The client is built to static files that the RBR server serves itself.
// No CDN, no external fonts, no remote assets.
export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: {
    outDir: '../dist/client',
    emptyOutDir: true,
    sourcemap: false,
    assetsInlineLimit: 0,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      // changeOrigin rewrites Host to the API server; scripts/dev.mjs adds the
      // dev server's origin to RBR_ALLOWED_HOSTS so the origin check passes.
      '/api': { target: 'http://127.0.0.1:8484', changeOrigin: true },
    },
  },
});
