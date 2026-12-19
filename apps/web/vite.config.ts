import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => {
  const testing = mode === 'e2e';
  const apiOrigin = testing ? process.env.PLAYWRIGHT_MOCK_API_ORIGIN : 'http://127.0.0.1:8787';
  if (!apiOrigin) throw new Error('The e2e server requires a mock API origin.');

  return {
    plugins: [react(), tailwindcss()],
    ...(testing && { envDir: false, cacheDir: 'node_modules/.vite-e2e' }),
    server: {
      // The workspace root also contains Worker secrets. Only serve browser sources.
      fs: { allow: [import.meta.dirname, resolve(import.meta.dirname, '../../packages/shared/src')] },
      proxy: { '/api': apiOrigin },
    },
  };
});
