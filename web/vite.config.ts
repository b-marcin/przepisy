import { join, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

function fixtures(): Plugin {
  let testing = false
  const root = new URL('../fixtures/data/', import.meta.url)
  return {
    name: 'przepisy-fixtures',
    apply: 'serve',
    configResolved(config) { testing = config.mode === 'test' },
    configureServer(server) {
      async function loadFiles() {
        const paths = await readdir(root, { recursive: true, withFileTypes: true })
        const sources = paths.filter(entry => entry.isFile()).map(entry => {
          const file = join(entry.parentPath, entry.name)
          return { file, path: relative(fileURLToPath(root), file).split(sep).join('/') }
        }).filter(({ path }) => !testing || (!path.startsWith('images/') && path !== 'recipes/r111569.json'))
        if (!sources.some(entry => entry.path === 'recipes/r111569.json')) {
          sources.push(
            { file: fileURLToPath(new URL('../synthetic/demo.json', root)), path: 'recipes/r111569.json' },
            { file: fileURLToPath(new URL('./e2e/ingredient.png', import.meta.url)), path: 'images/r111569.png' },
          )
        }
        return Promise.all(sources.map(async ({ file, path }) => {
          const bytes = await readFile(file)
          return { path, bytes, sha: createHash('sha1').update(bytes).digest('hex') }
        }))
      }

      // Playwright writes stay in each browser's DevSource. Its on-disk seed is
      // fixed for the test server's lifetime. Normal development still sees edits.
      let seed: ReturnType<typeof loadFiles> | undefined
      function testFiles() {
        return seed ??= loadFiles().catch(error => {
          seed = undefined
          throw error
        })
      }

      server.middlewares.use('/przepisy/__fixtures', async (req, res, next) => {
        try {
          const files = await (testing ? testFiles() : loadFiles())
          res.setHeader('Cache-Control', 'no-store')
          if (req.url === '/snapshot') {
            res.setHeader('Content-Type', 'application/json')
            res.end(JSON.stringify(Object.fromEntries(files.map(({ path, sha }) => [path, sha]))))
            return
          }
          const file = files.find(({ sha }) => req.url === '/blob/' + sha)
          res.statusCode = file ? 200 : 404
          res.end(file?.bytes)
        } catch (error) {
          next(error)
        }
      })
    },
  }
}

export default defineConfig({
  base: '/przepisy/',
  plugins: [
    react(), tailwind(), fixtures(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['apple-touch-icon.png'],
      manifest: {
        name: 'Przepisy', short_name: 'Przepisy', lang: 'pl', display: 'standalone',
        start_url: '/przepisy/#/', scope: '/przepisy/',
        theme_color: '#fafaf9', background_color: '#fafaf9',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,png,webmanifest}'],
        runtimeCaching: [{
          urlPattern: /^https:\/\/assets\.tmecosys\.com\/image\/upload\/(t_web_ingredient_48x48|t_web_shared_recipe_221x240)\/icons\/ingredient_icons\//,
          handler: 'CacheFirst',
          options: {
            cacheName: 'ingredient-icons',
            expiration: { maxEntries: 800, maxAgeSeconds: 365 * 24 * 60 * 60 },
            cacheableResponse: { statuses: [0, 200] },
          },
        }],
      },
    }),
  ],
})
