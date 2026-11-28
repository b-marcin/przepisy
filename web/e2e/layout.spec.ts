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
    if (width === 375) {
      const favorite = (await page.getByRole('button', { name: 'Ulubione' }).boundingBox())!
      const time = (await page.getByRole('button', { name: 'Do 30 min' }).boundingBox())!
      expect(favorite.y).toBe(time.y)
    }
    await page.screenshot({ path: resolve('../out/screens', 'layout-' + width + '.png'), fullPage: true })
  }
})

