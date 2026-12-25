import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['pulsequeue.svg'],
      manifest: {
        name: 'PulseQueue — イベント整理券',
        short_name: 'PulseQueue',
        description: 'イベントの整理券とキャンセル待ちをかんたん管理',
        theme_color: '#f7f6f2',
        background_color: '#f7f6f2',
        display: 'standalone',
        start_url: '/',
        icons: [{ src: '/pulsequeue.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      workbox: {
        navigateFallback: '/index.html',
        runtimeCaching: [{
          urlPattern: ({ url }) => url.pathname === '/api/event',
          handler: 'NetworkFirst',
          options: { cacheName: 'pulsequeue-event', networkTimeoutSeconds: 3 },
        }],
      },
    }),
  ],
  server: { proxy: { '/api': 'http://127.0.0.1:8000' } },
})
