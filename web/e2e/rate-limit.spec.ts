import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import type { Recipe } from '../../shared/recipe'
import { accessToken, adminDevice, profileSnapshot } from './profiles-support'

const github = 'https://api.github.com'
const treeUrl = github + '/repos/b-marcin/przepisy-data/git/trees/HEAD?recursive=1'
const exposedHeaders = { 'access-control-expose-headers': 'etag, x-ratelimit-remaining, x-ratelimit-reset' }
const fixture: Recipe = JSON.parse(readFileSync(new URL('../../fixtures/data/recipes/r900001.json', import.meta.url), 'utf8'))
const photoContent = readFileSync(new URL('./ingredient.png', import.meta.url)).toString('base64')

test('300 cold recipes are batched and only nearby cards request photos', async ({ page }, info) => {
  await adminDevice(page)
  await page.route('**/__fixtures/snapshot', (route) => route.fulfill({ json: profileSnapshot }))
  await page.goto('./#/')
  await expect(page.getByRole('button', { name: 'Zsynchronizowano. Synchronizuj' })).toBeVisible()
  await page.evaluate((token) => {
    localStorage.setItem('przepisy:connection', JSON.stringify({ token, repo: 'b-marcin/przepisy-data' }))
  }, accessToken)

  const texts = new Map<string, string>()
  const tree = [{ path: 'profiles.json', sha: profileSnapshot['profiles.json'], type: 'blob' }]
  for (let index = 0; index < 300; index++) {
    const id = 'r' + (800000 + index)
    const path = 'images/' + id + '.png'
    const oid = index.toString(16).padStart(40, '0')
    texts.set(oid, JSON.stringify({
      ...fixture, id, title: 'Przepis ' + index,
      source: { ...fixture.source, capturedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString() },
      image: { path, width: 32, height: 32, mime: 'image/png' },
    }))
    tree.push({ path: 'recipes/' + id + '.json', sha: oid, type: 'blob' }, { path, sha: id, type: 'blob' })
  }

  let treeCalls = 0
  const batches: number[] = []
  const photos: string[] = []
  const unexpected: string[] = []
  await page.route(github + '/**', (route) => {
    const request = route.request()
    const url = request.url()
    if (url === treeUrl) {
      treeCalls += 1
      return route.fulfill({ json: { tree }, headers: { ...exposedHeaders, etag: '"bulk"' } })
    }
    if (url === github + '/graphql') {
      const { query } = request.postDataJSON()
      const aliases = [...String(query).matchAll(/(b\d+): object\(oid: "([^"]+)"\)/g)]
      batches.push(aliases.length)
      return route.fulfill({ json: { data: { repository: Object.fromEntries(aliases.map(([, alias, oid]) => [
        alias, { oid, text: texts.get(oid) },
      ])) } } })
    }
    const photo = /\/git\/blobs\/(r\d+)$/.exec(url)
    if (photo) {
      photos.push(photo[1])
      return route.fulfill({ json: { content: photoContent } })
    }
    unexpected.push(url)
    return route.abort()
  })
  await page.reload()

  const cards = page.locator('.library-grid .recipe-card')
  await expect(cards).toHaveCount(300)
  await expect(page.getByRole('button', { name: 'Zsynchronizowano. Synchronizuj' })).toBeVisible()
  const nearby = await cards.evaluateAll((elements) => elements.flatMap((card) => {
    const photo = card.querySelector('.recipe-photo')
    const id = card.getAttribute('href')?.match(/r\d+$/)?.[0]
    return photo && id && photo.getBoundingClientRect().top <= innerHeight + Math.round(innerHeight * 1.5) ? [id] : []
  }))
  expect(nearby.length).toBeGreaterThan(0)
  expect(nearby.length).toBeLessThan(50)
  await expect.poll(() => [...photos].sort()).toEqual([...nearby].sort())
  await expect(cards.last().locator('img')).toHaveCount(0)
  await expect(cards.first().locator('img')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(page.getByRole('button', { name: 'Zsynchronizowano. Synchronizuj' })).toBeVisible()
  expect(treeCalls).toBe(1)
  expect(batches).toEqual([100, 100, 100])
  expect(unexpected).toEqual([])
  console.log(info.project.name + ': ' + treeCalls + ' tree, ' + batches.length + ' GraphQL, ' + photos.length + ' photos')
})

test('a rate-limited tree leaves the cached library and displays the retry time', async ({ page }) => {
  await adminDevice(page)
  await page.addInitScript((token) => {
    localStorage.setItem('przepisy:connection', JSON.stringify({ token, repo: 'b-marcin/przepisy-data' }))
  }, accessToken)
  const profiles = JSON.parse(readFileSync(new URL('../../fixtures/data/profiles.json', import.meta.url), 'utf8'))
  const until = Math.floor(Date.now() / 1000) + 600
  let rateLimited = false
  await page.route(github + '/**', (route) => {
    const url = route.request().url()
    if (url === treeUrl) {
      if (rateLimited) {
        expect(route.request().headers()['if-none-match']).toBe('"cached"')
        return route.fulfill({
          status: 403, json: { message: 'API rate limit exceeded' },
          headers: { ...exposedHeaders, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(until) },
        })
      }
      return route.fulfill({ headers: { ...exposedHeaders, etag: '"cached"' }, json: { tree: [
        { type: 'blob', path: 'profiles.json', sha: 'profiles' },
        { type: 'blob', path: 'recipes/r900001.json', sha: 'recipe' },
      ] } })
    }
    if (url === github + '/graphql') return route.fulfill({ json: { data: { repository: {
      b0: { oid: 'profiles', text: JSON.stringify(profiles) },
      b1: { oid: 'recipe', text: JSON.stringify(fixture) },
    } } } })
    return route.abort()
  })
  await page.goto('./#/')
  await expect(page.getByRole('button', { name: 'Zsynchronizowano. Synchronizuj' })).toBeVisible()
  rateLimited = true
  await page.reload()
  const time = await page.evaluate((reset) => new Intl.DateTimeFormat('pl-PL', { hour: '2-digit', minute: '2-digit' }).format(reset * 1000), until)
  await expect(page.getByRole('button', { name: 'Dostęp będzie wznowiony o ' + time })).toBeVisible()
  await expect(page.getByRole('heading', { name: fixture.title })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Brak dostępu do biblioteki' })).toHaveCount(0)
})
