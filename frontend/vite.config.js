import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

function offlineApp() {
  return {
    name: 'indo-telur-offline-app',
    apply: 'build',
    generateBundle: {
      order: 'post',
      async handler(_, bundle) {
        const worker = await readFile(new URL('./src/service-worker.js', import.meta.url), 'utf8')
        const files = ['index.html', ...Object.keys(bundle).filter((file) => file.startsWith('assets/')).sort()]
        const version = createHash('sha256')
          .update(worker)
          .update(files.join('\n'))
          .update(bundle['index.html']?.source ?? '')
          .digest('hex').slice(0, 12)
        this.emitFile({
          type: 'asset',
          fileName: 'service-worker.js',
          source: 'self.__APP_BUILD__ = ' + JSON.stringify({ cacheName: 'indo-telur-app-' + version, files }) + ';\n' + worker,
        })
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), offlineApp()],
  server: {
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
})
