import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: string };
const pkgVersion = pkg.version ? `v${pkg.version}` : 'v1.1.0';

const sha = (() => {
  try {
    return execSync('git rev-parse --short HEAD').toString().trim();
  } catch {
    return 'dev';
  }
})();

const buildDate = new Date().toISOString().slice(0, 10);

const buildTag = process.env.AURALIS_BUILD_TAG ? ` ${process.env.AURALIS_BUILD_TAG}` : '';

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(`${pkgVersion} · ${sha} ${buildDate}${buildTag}`),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
      manifest: {
        name: 'Auralis',
        short_name: 'Auralis',
        description: 'Malayalam-first music web player',
        display: 'standalone',
        background_color: '#14110F',
        theme_color: '#14110F',
        start_url: '/#home',
        icons: [
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/pwa-maskable-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        clientsClaim: true,
        // Precache app shell only; exclude oversized legacy hero images
        globPatterns: ['**/*.{js,css,html,woff2,svg}'],
        globIgnores: ['assets/hero_*.png', 'assets/logo_2.png'],
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // All /api/* endpoints are strictly network-only
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
          {
            // Audio/media streams and Range requests must NEVER be cached by the SW
            urlPattern: ({ request, url }) =>
              request.destination === 'audio' ||
              request.destination === 'video' ||
              request.headers.has('range') ||
              url.hostname.endsWith('saavncdn.com') ||
              /\.(mp4|m4a|mp3|aac|webm|ogg)(\?|$)/i.test(url.pathname),
            handler: 'NetworkOnly',
          },
          {
            // Album art only; NEVER cache audio hosts or Range requests
            urlPattern: ({ request }) => request.destination === 'image',
            handler: 'CacheFirst',
            options: {
              cacheName: 'art',
              expiration: {
                maxEntries: 150,
                maxAgeSeconds: 7 * 24 * 3600,
              },
            },
          },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:4173',
        changeOrigin: true,
        proxyTimeout: 60000,
        timeout: 60000,
      },
    },
  },
});
