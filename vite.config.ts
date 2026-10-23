import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/',
  build: {
    rollupOptions: {
      input: {
        game: fileURLToPath(new URL('./index.html', import.meta.url)),
        leaderboard: fileURLToPath(new URL('./leaderboard.html', import.meta.url)),
        admin: fileURLToPath(new URL('./admin.html', import.meta.url)),
        intro: fileURLToPath(new URL('./intro.html', import.meta.url)),
      },
    },
  },
});
