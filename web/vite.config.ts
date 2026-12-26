import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    // In dev, forward the WebSocket to the Python backend.
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:8765', ws: true },
      '/api': 'http://127.0.0.1:8765',
    },
  },
})
