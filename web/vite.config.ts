import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  // Relative asset URLs, so the build works from any path on any server.
  base: './',
  build: {
    // Writes dist/.vite/license.md, the source of the JavaScript part of
    // THIRDPARTY-NOTICES.md (ADR-0016).
    license: true,
  },
})
