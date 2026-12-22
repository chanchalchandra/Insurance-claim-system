import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the demo build from /<repository>/, set in the workflow.
  base: process.env.VITE_BASE ?? '/',
  server: { proxy: { '/api': 'http://localhost:8000' } },
})
