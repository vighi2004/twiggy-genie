import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveCommercePort } from './config/commerceProxy.js';

const frontendDirectory = dirname(fileURLToPath(import.meta.url));
let backendEnv = '';
try {
  backendEnv = readFileSync(resolve(frontendDirectory, '../backend/.env'), 'utf8');
} catch {
  // Express uses port 5000 when backend/.env is absent or has no PORT value.
}
const commercePort = resolveCommercePort(backendEnv, process.env.BACKEND_PORT);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/commerce': {
        target: `http://127.0.0.1:${commercePort}`,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/commerce/, ''),
      },
      '/ai': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/ai/, ''),
      },
    },
  },
});
