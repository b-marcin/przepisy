import { adminDevice, profileSnapshot } from './profiles-support'
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

test('układ biblioteki w trzech szerokościach przeglądu wizualnego', async ({ page }) => {
  await adminDevice(page)
  for (const [width, height, columns] of [[375, 844, 2], [1440, 900, 5], [3440, 1440, 5]]) {
    await page.setViewportSize({ width, height })
    await page.goto('./#/')
    await expect(page.getByRole('list', { name: 'Przepisy', exact: true }).getByRole('listitem')).toHaveCount(3)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expect(await page.locator('.library-grid').evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length)).toBe(columns)
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    const filters = page.locator('.filter-row')
    if (width === 375) {
      const chips = filters.locator('.chip')
      const tops = await chips.evaluateAll((elements) =>
        elements.map((element) => Math.round(element.getBoundingClientRect().top)))
      expect(tops.length).toBeGreaterThan(4)
      expect(new Set(tops).size).toBe(1)
      expect(await filters.evaluate((row) => row.scrollWidth - row.clientWidth)).toBeGreaterThan(8)
      expect((await chips.first().boundingBox())?.x).toBe(16)
      await expect(filters).toHaveCSS('scroll-padding-inline-start', '16px')
    } else {
      await expect(filters).toHaveCSS('flex-wrap', 'wrap')
    }
    await page.screenshot({ path: resolve('../out/screens', 'layout-' + width + '.png'), fullPage: true })
  }
})

test('wyszukiwanie i sortowanie przy 300 przepisach', async ({ page }) => {
  await adminDevice(page)
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/data/recipes/r900001.json', import.meta.url), 'utf8'))
  const imagePath = 'images/bulk.png'
  const recipes = Array.from({ length: 300 }, (_, index) => ({
    ...fixture,
    id: 'r' + (800000 + index),
    source: { ...fixture.source, capturedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString() },
    title: index === 137 ? 'Żur świąteczny' : 'Przepis ' + (index + 1),
    image: { path: imagePath, mime: 'image/png', width: 32, height: 32 },
    rating: index === 137 ? { value: 4.9, count: '2.8K' } : index === 199
      ? { value: 4.9, count: '59' } : index === 299 ? null : { value: 4.1, count: '1.2M' },
  }))
  const snapshot = Object.fromEntries(recipes.map(({ id }, index) => ['recipes/' + id + '.json', 'bulk-recipe-' + index]))
  const image = fileURLToPath(new URL('./ingredient.png', import.meta.url))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/__fixtures/snapshot', (route) => route.fulfill({ json: { ...snapshot, ...profileSnapshot, [imagePath]: 'bulk-image' } }))
  await page.route(/\/__fixtures\/blob\/bulk-/, (route) => {
    const sha = route.request().url().split('/').at(-1) ?? ''
    return sha === 'bulk-image' ? route.fulfill({ path: image }) : route.fulfill({ json: recipes[Number(sha.slice('bulk-recipe-'.length))] })
  })

  await page.goto('./#/')
  const cards = page.getByRole('list', { name: 'Przepisy', exact: true }).getByRole('listitem')
  await expect(cards).toHaveCount(300)
  await expect(cards.first()).toContainText('Przepis 300')
  await expect(cards.last().locator('img')).toHaveAttribute('loading', 'lazy')
  const startSearch = performance.now()
  const search = page.getByRole('searchbox', { name: 'Szukaj przepisów' })
  await search.fill('zur swiateczny')
  await expect(cards).toHaveCount(1)
  await expect(cards.first()).toContainText('Żur świąteczny')
  const searchMs = performance.now() - startSearch
  await search.clear()
  await expect(cards).toHaveCount(300)

  const startSort = performance.now()
  await page.getByRole('button', { name: 'Sortuj: Ostatnio dodane' }).click()
  await page.getByRole('menuitemradio', { name: 'Ocena Cookidoo' }).click()
  await expect(cards.first()).toContainText('Żur świąteczny')
  await expect(cards.nth(1)).toContainText('Przepis 200')
  await expect(cards.last()).toContainText('Przepis 300')
  const sortMs = performance.now() - startSort
  expect(await page.locator('.library-grid').evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(' ').length)).toBe(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  console.log(`300 przepisów: wyszukiwanie ${Math.round(searchMs)} ms, sortowanie ${Math.round(sortMs)} ms`)
})
