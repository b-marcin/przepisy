import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createServer } from 'vite'

export const testAddress = 'http://127.0.0.1:4174/przepisy/'
const shutdownPath = new URL('__shutdown', testAddress)

async function serve() {
  const key = process.env.PRZEPISY_E2E_SERVER_KEY
  const server = await createServer({
    configLoader: 'native',
    server: { host: shutdownPath.hostname, port: Number(shutdownPath.port), strictPort: true },
    plugins: [{
      name: 'playwright-server',
      configureServer(vite) {
        vite.middlewares.use((request, response, next) => {
          if (!key || request.method !== 'POST' || request.url !== shutdownPath.pathname ||
            request.headers.authorization !== 'Bearer ' + key) return next()
          response.statusCode = 204
          response.end(() => { void vite.close() })
        })
      },
    }],
  })
  await server.listen()
}

// Playwright's taskkill-based Windows teardown may be unavailable in restricted sessions.
export default async function shutdown() {
  const key = process.env.PRZEPISY_E2E_SERVER_KEY
  const response = await fetch(shutdownPath, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error('The Playwright dev server could not be shut down.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await serve()

