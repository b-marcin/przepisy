import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { preview } from 'vite'

const address = 'http://127.0.0.1:4175/przepisy/'
const path = 'recipes/r900002.json'
const bytes = await readFile(new URL('../../fixtures/data/' + path, import.meta.url))
const ingredient = await readFile(new URL('./ingredient.png', import.meta.url))
const sha = createHash('sha1').update(bytes).digest('hex')
const profiles = await readFile(new URL('../../fixtures/data/profiles.json', import.meta.url))
const profileSha = createHash('sha1').update(profiles).digest('hex')
const title = JSON.parse(bytes.toString('utf8')).title
const server = await preview({
  configLoader: 'native',
  preview: { host: '127.0.0.1', port: 4175, strictPort: true },
})

try {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await context.route('https://assets.tmecosys.com/**', (route) => route.fulfill({ body: ingredient, contentType: 'image/png' }))
    await context.route('https://api.github.com/graphql', route => route.fulfill({ status: 403, json: {} }))
    await context.route('https://api.github.com/repos/b-marcin/przepisy-data/**', (route) => {
      const pathname = new URL(route.request().url()).pathname
      if (pathname.endsWith('/git/trees/HEAD')) return route.fulfill({ json: { tree: [
        { type: 'blob', path, sha },
        { type: 'blob', path: 'profiles.json', sha: profileSha },
      ] } })
      if (pathname.endsWith('/git/blobs/' + profileSha)) return route.fulfill({ json: { content: profiles.toString('base64') } })
      if (pathname.endsWith('/git/blobs/' + sha)) return route.fulfill({ json: { content: bytes.toString('base64') } })
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(address)
    await expect(page.getByRole('heading', { name: 'Połącz bibliotekę' })).toBeVisible()
    await page.getByLabel('Token dostępu').fill('pwa-smoke-placeholder')
    await page.getByRole('form', { name: 'Połączenie z GitHubem' }).getByRole('button', { name: 'Połącz', exact: true }).click()
    await page.getByRole('button', { name: 'Olek Użytkownik' }).click()
    await expect(page.getByText('1 przepis', { exact: true })).toBeVisible()
    await expect(page.getByText('Zsynchronizowano', { exact: true })).toBeVisible()
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
    assert.equal(new URL(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL)).pathname, '/przepisy/sw.js')
    await page.getByRole('heading', { name: title }).click()
    const icon = page.locator('.ingredient-picture img').first()
    await icon.scrollIntoViewIfNeeded()
    await expect.poll(() => icon.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0)
    const iconUrl = await icon.evaluate((image) => image.currentSrc)
    await expect.poll(() => page.evaluate(async (url) => Boolean(await caches.match(url, { cacheName: 'ingredient-icons' })), iconUrl)).toBe(true)
    await page.getByRole('link', { name: 'Biblioteka' }).click()
    await context.setOffline(true)
    await context.unroute('https://assets.tmecosys.com/**')
    await page.reload()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expect(page.locator('.profile-chip')).toContainText('Olek')
    await expect(page.getByText('Offline', { exact: true })).toBeVisible()
    await page.getByRole('heading', { name: title }).click()
    await page.reload()
    await expect(page.getByRole('heading', { name: title, level: 1 })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: /500 g mąki żytniej/ })).toBeVisible()
    await icon.scrollIntoViewIfNeeded()
    await expect.poll(() => icon.evaluate((image) => image.naturalWidth)).toBeGreaterThan(0)
    await page.getByRole('link', { name: 'Gotuj', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Krok 1 z 3' })).toBeVisible()
    console.log('Production PWA serves the app shell, library, recipe, cached ingredient pictures and cooking mode offline.')
  } finally {
    await browser.close()
  }
} finally {
  await server.close()
}
