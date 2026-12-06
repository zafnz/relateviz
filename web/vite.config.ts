import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // Relative asset URLs, so the build works from any path on any server.
  base: './',
  test: {
    // Starts the built executable for src/core/transports.test.ts.
    globalSetup: ['test/relateviz-host.ts'],
    alias: [
      {
        // In Node the driver would use TCP. Its prebuilt browser module, of
        // the same version, speaks Bolt over WebSocket as the browser does,
        // and Node has WebSocket. The application build keeps the normal
        // entry, so the notices still list the driver's bundled packages.
        find: /^neo4j-driver-lite$/,
        replacement: fileURLToPath(
          new URL('node_modules/neo4j-driver-lite/lib/browser/neo4j-lite-web.esm.js', import.meta.url),
        ),
      },
    ],
  },
  build: {
    // Writes dist/.vite/license.md, the source of the JavaScript part of
    // THIRDPARTY-NOTICES.md (ADR-0016).
    license: true,
  },
})
