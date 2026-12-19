import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { readSupabaseConfig } from '../../packages/shared/src/supabase.ts';

// Validate public settings before Vite embeds them. Only production uses CSP, since HMR needs a WebSocket.
function publicSettings(): Plugin {
  const connections = new Set<string>();
  return {
    name: 'public-settings',
    configResolved({ env, command }) {
      const project = env.VITE_SUPABASE_URL;
      const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
      const auth = readSupabaseConfig(project, key);
      if ((project || key) && !auth) {
        throw new Error('Use a hosted Supabase URL and publishable key together, or leave both blank.');
      }
      if (command !== 'build') return;
      connections.add("'self'");
      if (auth) connections.add(auth.url);
      const api = env.VITE_API_BASE_URL;
      if (api) {
        const url = new URL(api);
        if (url.protocol !== 'https:' || url.origin !== api.replace(/\/$/, '')) {
          throw new Error('Use an HTTPS Worker origin for production.');
        }
        connections.add(url.origin);
      }
    },
    transformIndexHtml() {
      if (!connections.size) return [];
      return [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: `default-src 'self'; connect-src ${[...connections].join(' ')}; object-src 'none'; base-uri 'none'; form-action 'none'`,
          },
          injectTo: 'head-prepend',
        },
      ];
    },
  };
}

export default defineConfig(({ mode }) => {
  const testing = mode === 'e2e';
  const apiOrigin = testing ? process.env.PLAYWRIGHT_MOCK_API_ORIGIN : 'http://127.0.0.1:8787';
  if (!apiOrigin) throw new Error('The e2e server requires a mock API origin.');

  return {
    plugins: [react(), tailwindcss(), publicSettings()],
    ...(testing && { envDir: false, cacheDir: 'node_modules/.vite-e2e' }),
    server: {
      // The workspace root also contains Worker secrets. Only serve browser sources.
      fs: { allow: [import.meta.dirname, resolve(import.meta.dirname, '../../packages/shared/src')] },
      proxy: { '/api': apiOrigin },
    },
  };
});
