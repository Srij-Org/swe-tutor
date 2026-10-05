import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // In development the API runs separately (`uv run tutor --no-browser`).
    proxy: { '/api': 'http://127.0.0.1:8765' },
  },
  build: {
    chunkSizeWarningLimit: 4000,
  },
})
