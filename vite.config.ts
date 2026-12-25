import { defineConfig, type Connect, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

const SPA_ROUTES = new Set([
  '/',
  '/leaderboard',
  '/admin',
  '/privacy',
  '/terms',
  '/leaderboard.html',
  '/admin.html',
  '/privacy.html',
  '/terms.html',
]);

function spaFallbackPlugin(): Plugin {
  const rewrite: Connect.NextHandleFunction = (request, _response, next) => {
    const rawUrl = request.url ?? '/';
    const [path, query] = rawUrl.split('?');
    const normalized = path.replace(/\/+$/, '') || '/';
    if (SPA_ROUTES.has(normalized.toLowerCase())) {
      request.url = query ? `/index.html?${query}` : '/index.html';
    }
    next();
  };
  return {
    name: 'echo-maze-spa-fallback',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

const cfApiOrigin = process.env.CF_API_ORIGIN?.trim();

export default defineConfig({
  base: '/',
  appType: 'spa',
  plugins: [spaFallbackPlugin()],
  server: cfApiOrigin
    ? {
        proxy: {
          '/api': {
            target: cfApiOrigin,
            changeOrigin: false,
          },
        },
      }
    : undefined,
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
      },
    },
  },
});
