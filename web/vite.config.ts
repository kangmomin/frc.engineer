import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    {
      name: 'font-licenses',
      generateBundle() {
        for (const family of ['inter', 'space-grotesk', 'jetbrains-mono']) {
          this.emitFile({
            type: 'asset',
            fileName: `licenses/${family}.txt`,
            source: readFileSync(new URL(`./node_modules/@fontsource-variable/${family}/LICENSE`, import.meta.url)),
          })
        }
      },
    },
  ],
  // Dev server proxy only applies in local (default) mode.
  // Remote mode (standalone deploy) has no backend to proxy to.
  server: mode === 'remote' ? {
    port: 3000,
    host: true,
    fs: {
      allow: [repoRoot],
    },
  } : {
    port: 3000,
    host: true,
    fs: {
      allow: [repoRoot],
    },
    allowedHosts: ['api.local.mathsecr.com'],
    proxy: {
      '/ws': {
        target: 'ws://localhost:8081',
        ws: true,
        changeOrigin: true,
      },
      '/api': {
        target: 'http://localhost:8081',
        changeOrigin: true,
        timeout: 5 * 60 * 1000,
        proxyTimeout: 5 * 60 * 1000,
      },
    },
  },
}))
