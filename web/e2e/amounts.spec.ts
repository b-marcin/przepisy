import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { resolve } from 'node:path'
import { adminDevice } from './profiles-support'

const picture = async (page: Page, info: TestInfo, state: string, fullPage = false) => {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.screenshot({ path: resolve('../out/screens', 'amounts-' + state + '-' + info.project.name + '.png'), fullPage, animations: 'disabled' })
}

const added: Record<string, [text: string, note?: string][]> = {
  r111569: [['200 g masło'], ['1 ½ łyżeczki soli'], ['2 cebule', 'ok. 150 g, w kostkę']],
  r900002: [['50 g masło']],
}

test('zmieniona ilość obowiązuje w przepisie, gotowaniu i zakupach do ugotowania', async ({ page }, info) => {
  await page.route(/^https?:/, route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.route('**/__fixtures/blob/**', async route => {
    const response = await route.fetch()
    const body = await response.body()
    let recipe: { id?: string; ingredientGroups?: { items: unknown[] }[] } | undefined
    try { recipe = JSON.parse(body.toString('utf8')) } catch { /* images */ }
    const lines = recipe?.id && added[recipe.id]
    if (!lines || !recipe?.ingredientGroups) return route.fulfill({ response })
    recipe.ingredientGroups[0]!.items.unshift(...lines.map(([text, note = null]) => ({ text, note, icon: null })))
    return route.fulfill({ response, body: JSON.stringify(recipe) })
  })
  await adminDevice(page)
  await page.goto('./#/r/r111569')
  const amount = page.getByRole('textbox', { name: 'Ile gotujesz?' })
  // This file runs first, so it also waits for the dev server's cold start.
  await expect(amount).toHaveValue('24', { timeout: 20_000 })
  await expect(page.getByText('Przepis na')).toHaveCount(0)
  const plus = page.getByRole('button', { name: 'Więcej' })
  // Measured inside the control, because the page above it may still be loading.
  const place = () => plus.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect()
    return { x, y: y - button.closest('.portions')!.getBoundingClientRect().y, width, height }
  })
  const before = await place()
  await plus.click()
  await expect(amount).toHaveValue('29')
  await expect(page.getByText('Przepis na 24 porcje')).toBeVisible()
  expect(await place()).toEqual(before)
  expect(before.width).toBeGreaterThanOrEqual(44)
  expect(before.height).toBeGreaterThanOrEqual(44)

  await amount.fill('')
  await expect(page.getByText('242 g masło')).toBeVisible()
  await amount.fill('48')
  await amount.blur()
  await expect(page.getByText('300 g miodu')).toBeVisible()
  await expect(page.getByText('3 łyżeczki soli')).toBeVisible()
  await expect(page.getByText('w przepisie: ok. 150 g, w kostkę')).toBeVisible()
  await expect(page.locator('.recipe-facts')).toContainText('24 porcje')
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width)
  await page.reload()
  await expect(amount).toHaveValue('48')
  await page.locator('.portions').evaluate(element => window.scrollTo(0, element.getBoundingClientRect().top + scrollY - 80))
  await picture(page, info, 'recipe')

  await page.goto('./#/listy/ala/aaaaaaaaaa')
  await page.getByRole('button', { name: 'Lista zakupów' }).click()
  const shopping = page.getByRole('dialog', { name: 'Lista zakupów' })
  const total = shopping.getByRole('listitem').filter({ hasText: '450 g masło' })
  await expect(total).toContainText('(48 porcji) · 400 g')
  await shopping.locator('summary').click()
  await expect(shopping.getByRole('list', { name: 'Wybór przepisów' }).getByRole('checkbox', { name: '(48 porcji)' })).toBeVisible()
  await picture(page, info, 'shopping')

  await page.goto('./#/r/r111569/cook?krok=4')
  const line = page.getByText('Gotujesz 48 porcji zamiast 24. Ilości i czasy w krokach są z oryginału.')
  await expect(line).toBeVisible()
  await picture(page, info, 'cooking')
  await page.getByRole('button', { name: 'Składniki' }).click()
  const sheet = page.getByRole('dialog', { name: 'Składniki' })
  await expect(sheet.getByText('300 g miodu')).toBeVisible()
  await expect(amount).toHaveValue('48')
  await picture(page, info, 'sheet')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Gotowe!' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ugotowane', exact: true }).click()
  await expect(amount).toHaveValue('24')
  await expect(page.getByText('150 g miodu')).toBeVisible()

  await page.goto('./#/listy/ala/aaaaaaaaaa')
  await page.getByRole('button', { name: 'Lista zakupów' }).click()
  await expect(shopping.getByText('250 g masło')).toBeVisible()
  await expect(shopping.getByText('(48 porcji)')).toHaveCount(0)
})
