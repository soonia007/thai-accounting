/// <reference types="vitest/config" />
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // registered in src/lib/pwa-update.ts (checks for a new version when the app is reopened)
      injectRegister: false,
      // A new deploy takes over at once and old caches are dropped, so nobody is left on a stale
      // index.html pointing at assets that no longer exist (blank page after an update).
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        // M18: files shared from other apps (share sheet) → upload page
        importScripts: ['share-target.js'],
        // the in-app OCR engine (~15 MB) is not downloaded up front: it is cached the first time a
        // photo or scan is read, then works offline
        globIgnores: ['ocr/**'],
        runtimeCaching: [
          {
            urlPattern: ({ url }) => url.pathname.startsWith('/ocr/'),
            handler: 'CacheFirst',
            options: { cacheName: 'finora-ocr', expiration: { maxEntries: 20 } },
          },
        ],
      },
      includeAssets: ['favicon.svg', 'favicon.ico', 'apple-touch-icon-180x180.png'],
      manifest: {
        name: 'FINORA',
        short_name: 'FINORA',
        description: 'FINORA — ระบบบัญชีออนไลน์ / Online accounting',
        lang: 'th',
        theme_color: '#0443A8',
        background_color: '#F4F7FC',
        display: 'standalone',
        start_url: '/',
        // M18: FINORA appears in the phone's share sheet for bills (PDF/photos)
        share_target: {
          action: '/share-target',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            files: [{ name: 'files', accept: ['application/pdf', 'image/*', '.pdf', '.heic'] }],
          },
        },
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
    }),
  ],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
})
