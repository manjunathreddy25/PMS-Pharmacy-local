import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Use the user's hosted backend for local development API requests.
  // VITE_API_BASE_URL can override this when the server address changes.
  const defaultTarget = 'https://buffalo-abruptly-mushiness.ngrok-free.dev'
  const apiTarget = (env.VITE_API_BASE_URL || env.REACT_APP_API_BASE_URL || defaultTarget).trim().replace(/\/+$/, '')
  console.log(`[Vite Proxy] Effective /api target: ${apiTarget}`)

  return {
    plugins: [react({ jsxImportSource: '@pms/i18n' })],
    resolve: { alias: { '@pms/i18n': fileURLToPath(new URL('./src/i18n', import.meta.url)) } },
    optimizeDeps: { exclude: ['@pms/i18n/jsx-runtime', '@pms/i18n/jsx-dev-runtime'] },
    build: {
      rolldownOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/') || id.includes('node_modules/react-router')) {
              return 'vendor-react'
            }
            if (id.includes('node_modules/react-icons')) {
              return 'vendor-icons'
            }
            if (id.includes('node_modules/xlsx')) {
              return 'vendor-xlsx'
            }
          },
        },
      },
    },
    server: {
      host: '0.0.0.0',
      port: 5000,
      watch: {
        ignored: ['**/.vs/**', '**/Backend/**', '**/obj/**', '**/bin/**'],
      },
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          headers: { 'ngrok-skip-browser-warning': 'true' },
        },
      },
    },
  }
})
