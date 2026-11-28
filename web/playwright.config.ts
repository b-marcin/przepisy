import { defineConfig } from '@playwright/test'
import { randomUUID } from 'node:crypto'

const url = 'http://127.0.0.1:4174/przepisy/'
const sizes = {
  phone: { width: 390, height: 844 },
  desktop: { width: 1280, height: 800 },
} as const

process.env.PRZEPISY_E2E_SERVER_KEY ??= randomUUID()

export default defineConfig({
  testDir: './e2e',
  globalTeardown: './e2e/server.ts',
  fullyParallel: true,
  workers: 2,
  reporter: 'list',
  use: { baseURL: url, browserName: 'chromium', deviceScaleFactor: 2, reducedMotion: 'reduce' },
  projects: [
    ...Object.entries(sizes).flatMap(([size, viewport]) =>
      (['light', 'dark'] as const).map((colorScheme) => ({
        name: size + '-' + colorScheme,
        testIgnore: '**/layout.spec.ts',
        use: { viewport, colorScheme, hasTouch: size === 'phone', isMobile: size === 'phone' },
      }))),
    { name: 'layout', testMatch: '**/layout.spec.ts' },
  ],
  webServer: { command: 'node e2e/server.ts', url },
})

