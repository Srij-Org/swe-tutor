import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { keepOldFiles } from './keepOldFiles.ts'

export default defineConfig({
  plugins: [react(), tailwindcss(), keepOldFiles()],
  server: {
    port: 5173,
    // In development the API runs separately (`uv run tutor --no-browser`). TUTOR_API points the dev
    // server at another one (a throwaway backend on a temp data dir, say) instead.
    proxy: { '/api': process.env.TUTOR_API ?? 'http://127.0.0.1:8765' },
  },
  build: {
    chunkSizeWarningLimit: 4000,
  },
})
