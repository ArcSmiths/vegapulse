import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Vite copies everything in `public`, but the Appstore edition ships without this player page. */
function stripSpotifyEmbed(): Plugin {
  let page = '';
  return {
    name: 'strip-spotify-embed',
    apply: 'build',
    configResolved: ({ root, build }) => {
      page = resolve(root, build.outDir, 'spotify-embed.html');
    },
    closeBundle: () => rmSync(page, { force: true }),
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    loadEnv(mode, __dirname).VITE_APPSTORE_EDITION === 'true' && stripSpotifyEmbed(),
  ],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 4096,
  },
  server: {
    host: '127.0.0.1',
    port: 18888,
    strictPort: true,
  },
}));
