/// <reference types="vitest/config" />
import fs from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { OCR_ASSETS } from './scripts/ocr-assets.mjs'
import { VitePWA } from 'vite-plugin-pwa'

/**
 * In-app OCR engine (tesseract.js worker + WebAssembly core + Thai/English data), served by the app
 * itself under /ocr. Emitted by the build (any build command) and served from node_modules in dev.
 */
function ocrAssets(): Plugin {
  const src = (from: string) => path.resolve(import.meta.dirname, 'node_modules', from)
  return {
    name: 'finora-ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const hit = OCR_ASSETS.find(([, to]) => req.url?.split('?')[0] === `/ocr/${to}`)
        if (!hit) return next()
        res.setHeader(
          'Content-Type',
          hit[1].endsWith('.gz') ? 'application/gzip' : 'text/javascript',
        )
        res.end(fs.readFileSync(src(hit[0])))
      })
    },
    generateBundle() {
      for (const [from, to] of OCR_ASSETS) {
        this.emitFile({ type: 'asset', fileName: `ocr/${to}`, source: fs.readFileSync(src(from)) })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    ocrAssets(),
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
