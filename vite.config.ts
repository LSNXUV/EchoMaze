import { defineConfig, type Connect, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

const cleanRoutes: Record<string, string> = {
  '/privacy': '/privacy.html',
  '/terms': '/terms.html',
};

function cleanLegalUrls(): Plugin {
  const rewrite: Connect.NextHandleFunction = (request, _response, next) => {
    const [path, query] = (request.url ?? '').split('?');
    const target = cleanRoutes[path.replace(/\/$/, '') || '/'];
    if (target) request.url = query ? `${target}?${query}` : target;
    next();
  };
  return {
    name: 'clean-legal-urls',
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
  plugins: [cleanLegalUrls()],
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
        game: fileURLToPath(new URL('./index.html', import.meta.url)),
        leaderboard: fileURLToPath(new URL('./leaderboard.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
        intro: fileURLToPath(new URL('./intro.html', import.meta.url)),
        privacy: fileURLToPath(new URL('./privacy.html', import.meta.url)),
        terms: fileURLToPath(new URL('./terms.html', import.meta.url)),
      },
    },
  },
});
