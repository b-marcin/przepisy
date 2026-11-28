import { expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test('układ biblioteki w trzech szerokościach przeglądu wizualnego', async ({ page }) => {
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

