import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'
import { bulkLibrary } from './bulk-support'
import { adminDevice } from './profiles-support'

const bread = 'chleb żytni'

function pantry(page: Page) {
  const panel = page.getByRole('region', { name: 'Mam w domu' })
  return {
    toggle: page.getByRole('button', { name: 'Mam w domu' }),
    input: page.getByLabel('Co masz w domu?'),
    must: page.getByRole('group', { name: 'Chcę zużyć' }),
    status: panel.getByRole('status'),
    clear: page.getByRole('button', { name: 'Wyczyść', exact: true }),
    titles: page.getByRole('list', { name: 'Przepisy', exact: true }).locator('h2'),
    noResults: page.getByRole('heading', { name: 'Brak wyników' }),
  }
}

async function openPantry(page: Page) {
  await page.goto('./#/')
  const ui = pantry(page)
  await expect(ui.titles).not.toHaveCount(0)
  await ui.toggle.click()
  await expect(ui.input).toBeVisible()
  return ui
}

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:/, route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await adminDevice(page)
})

test('closing the panel keeps the list, the required names and the results', async ({ page }) => {
  await page.goto('./#/')
  const { toggle, input, must, status, titles } = pantry(page)
  await expect(titles).toHaveCount(3)
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(toggle).not.toHaveAttribute('data-filter-active')
  await input.fill('maka, jajka, miód\nsól')
  await expect(titles).toHaveCount(2)
  await expect(titles.last()).toContainText(bread)
  await expect(status).toHaveText('2 przepisy · Najwięcej dopasowań na górze')
  await must.getByRole('button', { name: 'jajka' }).press('Space')
  await expect(titles).toHaveCount(1)
  await expect(status).toHaveText('1 przepis · Z zaznaczonymi składnikami')

  await toggle.press('Enter')
  await expect(input).toBeHidden()
  await expect(toggle).toHaveText('Mam w domu · 4')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(toggle).toHaveAttribute('data-filter-active')
  await expect(titles).toHaveCount(1)

  await toggle.press('Enter')
  await expect(input).toHaveValue('maka, jajka, miód\nsól')
  await expect(must.getByRole('button', { name: 'jajka' })).toHaveAttribute('aria-pressed', 'true')
})

test('a card shows the counts and original lines, and the pantry survives a visit to the recipe', async ({ page }) => {
  await bulkLibrary(page)
  const { input, must, titles, toggle } = await openPantry(page)
  await input.fill('ryż, water, salt, rice')
  await must.getByRole('button', { name: 'water' }).click()
  await expect(titles).toHaveCount(300)
  const card = page.getByRole('list', { name: 'Przepisy', exact: true }).locator(':scope > li').nth(60)
  const details = card.locator('.pantry-match')
  await expect(details.locator('summary')).toContainText('3 z listy · 5 do sprawdzenia')
  await details.locator('summary').click()
  await expect(details).toContainText('250 g basmati rice')
  await expect(details).toContainText('500 g chicken breast (cut in strips)')
  const link = card.getByRole('link')
  const title = await card.locator('h2').innerText()
  await link.evaluate(element => element.scrollIntoView({ block: 'center' }))
  const position = await page.evaluate(() => window.scrollY)
  expect(position).toBeGreaterThan(500)
  await link.click()
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
  await page.goBack()
  await expect(input).toHaveValue('ryż, water, salt, rice')
  await expect(must.getByRole('button', { name: 'water' })).toHaveAttribute('aria-pressed', 'true')
  await expect(titles).toHaveCount(300)
  await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - position)).toBeLessThan(5)

  await page.reload()
  await expect(titles).toHaveCount(300)
  await expect(toggle).toHaveText('Mam w domu')
  await expect(input).toBeHidden()
})

test('typing a name never empties the library', async ({ page }) => {
  const { input, titles, status, noResults } = await openPantry(page)
  await page.evaluate(() => {
    new MutationObserver(() => {
      if (document.body.innerText.includes('Brak wyników')) document.body.dataset.emptied = 'true'
    }).observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await input.pressSequentially('m')
  await expect(titles).toHaveCount(3)
  await input.pressSequentially('ą')
  await expect(status).toHaveText('Brak dopasowań. Lista przepisów bez zmian.')
  await expect(titles).toHaveCount(3)
  await input.pressSequentially('ka')
  await expect(status).toContainText('Najwięcej dopasowań na górze')
  await expect(titles.filter({ hasText: bread })).toHaveCount(1)
  await expect(noResults).toBeHidden()
  await expect(page.locator('body')).not.toHaveAttribute('data-emptied')
})

test('clearing the list keeps the panel, clearing the filters closes it', async ({ page }) => {
  const { input, must, clear, titles, toggle, noResults } = await openPantry(page)
  await input.fill('mąka')
  await must.getByRole('button', { name: 'mąka' }).click()
  await clear.click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('')
  await expect(titles).toHaveCount(3)

  await input.fill('mąka, kurkuma')
  await expect(must.getByRole('button', { name: 'mąka' })).toHaveAttribute('aria-pressed', 'false')
  await must.getByRole('button', { name: 'kurkuma' }).click()
  await expect(noResults).toBeVisible()
  await page.getByRole('button', { name: 'Wyczyść filtry' }).click()
  await expect(input).toBeHidden()
  await expect(toggle).toHaveText('Mam w domu')
  await expect(titles).toHaveCount(3)
  await toggle.click()
  await expect(input).toHaveValue('')
})

test('works with search and sort, and changes no saved data', async ({ page }) => {
  const writes: string[] = []
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method() + ' ' + request.url()) })
  const shopping = async () => {
    await page.goto('./#/listy/ala/aaaaaaaaaa')
    await page.getByRole('button', { name: 'Lista zakupów' }).click()
    const rows = page.getByRole('dialog', { name: 'Lista zakupów' }).getByRole('list', { name: 'Produkty' }).getByRole('listitem')
    await expect(rows).toHaveCount(18)
    const texts = await rows.allInnerTexts()
    await page.keyboard.press('Escape')
    return texts
  }
  const before = await shopping()
  const storage = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()))
  const { input, must, titles, noResults } = await openPantry(page)
  const stored = await storage()
  await input.fill('zakwas, salt')
  await expect(titles).toHaveCount(2)
  await page.getByRole('button', { name: /^Sortuj/ }).click()
  await page.getByRole('menuitemradio', { name: 'Alfabetycznie' }).click()
  await expect(titles.first()).toContainText(bread)
  await must.getByRole('button', { name: 'salt' }).click()
  await expect(titles).toHaveCount(1)
  await page.getByRole('searchbox').fill('chleb')
  await expect(noResults).toBeVisible()
  await must.getByRole('button', { name: 'salt' }).click()
  await expect(titles).toHaveCount(1)
  await expect(titles).toContainText(bread)
  expect(await storage()).toBe(stored)
  expect(await shopping()).toEqual(before)
  expect(writes).toEqual([])
})

test('copies every unmatched line of one recipe and nothing else', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (value: string) => {
      if (document.body.dataset.copied) throw Error('Clipboard unavailable')
      document.body.dataset.copied = value
    } } })
  })
  const { input, titles } = await openPantry(page)
  await input.fill('mąka, woda, sól')
  const card = page.getByRole('list', { name: 'Przepisy', exact: true }).locator(':scope > li').filter({ hasText: bread })
  const summary = card.locator('summary')
  const copy = card.getByRole('button', { name: 'Kopiuj listę' })
  await expect(summary).toContainText('3 z listy · 3 do sprawdzenia')
  await expect(summary).toContainText('150 g zakwasu żytniego (aktywnego) · 50 g słonecznika · 50 g pestek dyni')
  await expect(copy).toBeHidden()
  await summary.focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(card.getByRole('status')).toHaveText('Skopiowano listę.')
  await expect(card.locator('details')).toHaveAttribute('open')
  const title = await card.locator('h2').innerText()
  const text = [title, '• 150 g zakwasu żytniego (aktywnego)', '• 50 g słonecznika', '• 50 g pestek dyni'].join('\n')
  expect(await page.locator('body').getAttribute('data-copied')).toBe(text)

  await page.setViewportSize({ width: 320, height: 740 })
  await copy.click()
  const manual = card.getByRole('textbox', { name: 'Lista do skopiowania' })
  await expect(manual).toHaveValue(text)
  expect((await copy.boundingBox())?.height).toBeGreaterThanOrEqual(44)
  const [cardBox, fieldBox] = [await card.boundingBox(), await manual.boundingBox()]
  expect(fieldBox!.x + fieldBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 1)
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await input.fill('mąka, woda, sól, zakwas, słonecznik, dynia')
  await expect(titles.first()).toContainText(bread)
  await expect(summary).toContainText('6 z listy · 0 do sprawdzenia')
  await expect(summary).toContainText('Wszystkie składniki dopasowane')
  await expect(card.getByText('Pasujące składniki')).toBeVisible()
  await expect(copy).toHaveCount(0)
})

test('long names fit a 320 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const { input, titles } = await openPantry(page)
  await input.fill('mąka, ' + 'x'.repeat(140))
  await expect(titles).toHaveCount(2)
  await page.locator('.pantry-match summary').first().click()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('reference screenshots', async ({ page }, info) => {
  const { input, must, titles } = await openPantry(page)
  await input.fill('mąka, woda, sól, miód')
  await expect(titles.first()).toContainText(bread)
  await must.getByRole('button', { name: 'mąka' }).click()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.screenshot({ path: resolve('../out/screens', info.project.name, 'pantry.png'), animations: 'disabled', fullPage: true, scale: 'css' })
  if (info.project.name === 'desktop-light') {
    for (const width of [3440, 1440, 375]) {
      await page.setViewportSize({ width, height: 900 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await page.screenshot({ path: resolve('../out/screens', 'pantry-' + width + '.png'), fullPage: true, scale: 'css' })
    }
  }
})
