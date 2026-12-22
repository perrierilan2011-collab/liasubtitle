import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root,
  base: './',
  plugins: [react()],
  publicDir: path.resolve(root, 'resources'),
  server: {
    port: 5183,
    strictPort: true,
    host: '127.0.0.1',
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: false,
    target: 'chrome130',
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
  },
});
