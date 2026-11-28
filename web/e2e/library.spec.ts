import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { resolve } from 'node:path'

const picture = async (page: Page, info: TestInfo, state: string, fullPage = true) => {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await page.screenshot({ path: resolve('../out/screens', info.project.name, state + '.png'), fullPage, animations: 'disabled' })
}

const recipeList = (page: Page) => page.getByRole('list', { name: 'Przepisy', exact: true }).getByRole('listitem')
const search = (page: Page) => page.getByRole('searchbox', { name: 'Szukaj przepisów' })
const noOverflow = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width)

test('biblioteka, wyszukiwanie, składniki i minutnik', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('./#/')
  await expect(recipeList(page)).toHaveCount(3)
  await expect(page.getByText('3 przepisy', { exact: true })).toBeVisible()
  await expect.poll(() => recipeList(page).locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await noOverflow(page)
  await picture(page, info, 'library')
  const photo = (await recipeList(page).locator('.recipe-photo').first().boundingBox())!
  expect(photo.width / photo.height).toBeCloseTo(584 / 480, 2)

  await search(page).fill('zytni')
  await expect(recipeList(page)).toHaveCount(1)
  await expect(recipeList(page)).toContainText('chleb żytni')
  await expect(recipeList(page).locator('img')).toHaveCount(0)
  await recipeList(page).getByRole('link').click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('chleb żytni')
  await noOverflow(page)
  await picture(page, info, 'recipe-long-title')

  await page.getByRole('link', { name: 'Biblioteka' }).click()
  await search(page).fill('bez wyniku')
  await expect(page.getByRole('heading', { name: 'Brak wyników' })).toBeVisible()
  await picture(page, info, 'no-results')
  await page.getByRole('button', { name: 'Wyczyść filtry' }).click()
  await expect(recipeList(page)).toHaveCount(3)

  await search(page).fill('pierniczki')
  await expect(recipeList(page)).toHaveCount(1)
  await recipeList(page).getByRole('link').click()
  await expect(page.getByRole('heading', { name: 'Szwedzkie pierniczki' })).toBeVisible()
  await expect.poll(() => page.locator('.hero-photo img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  await noOverflow(page)
  await picture(page, info, 'recipe')
  if (info.project.name.startsWith('phone')) {
    await picture(page, info, 'recipe-viewport', false)
  } else {
    const steps = (await page.locator('.directions').boundingBox())!
    const followUp = (await page.locator('.recipe-follow-up').boundingBox())!
    expect(followUp.y - steps.y - steps.height).toBeLessThanOrEqual(25)
  }
  const honey = page.getByRole('checkbox', { name: /150 g miodu/ })
  await honey.click()
  await expect(honey).toBeChecked()
  await expect(page.getByText('1/12', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Gotuj', exact: true }).click()

  await expect(page.getByRole('heading', { name: 'Krok 1 z 4' })).toBeVisible()
  await noOverflow(page)
  expect(await page.locator('.cook-step p').evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(24)
  await picture(page, info, 'cooking')
  await page.getByRole('button', { name: 'Składniki', exact: true }).click()
  const sheet = page.getByRole('dialog', { name: 'Składniki' })
  await expect(sheet.getByRole('checkbox', { name: /150 g miodu/ })).toBeChecked()
  await expect(sheet.locator('.is-highlighted')).toHaveCount(3)
  await picture(page, info, 'ingredients-sheet')
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()
  await page.getByRole('button', { name: 'Dalej' }).click()

  await expect(page.getByRole('heading', { name: 'Krok 2 z 4' })).toBeVisible()
  await page.getByRole('button', { name: 'Uruchom minutnik: 30 min' }).click()
  await expect(page.getByRole('timer')).toHaveText(/^(30:00|29:5\d)$/)
  await picture(page, info, 'timer-running')
  await page.keyboard.press('ArrowLeft')
  await expect(page.getByRole('heading', { name: 'Krok 1 z 4' })).toBeVisible()
  await expect(page.getByRole('timer')).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('heading', { name: 'Krok 2 z 4' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Krok 2 z 4' })).toBeVisible()
  await expect(page.getByRole('timer')).toBeVisible()
  await page.getByRole('button', { name: 'Dalej' }).click()
  await page.getByRole('button', { name: 'Dalej' }).click()
  await page.getByRole('button', { name: 'Uruchom minutnik: 10 min' }).click()
  await expect(page.getByRole('timer')).toHaveCount(2)
  await page.getByRole('button', { name: 'Gotowe!' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Ugotowane', exact: true }).click()
  await expect(page.getByText('0/12', { exact: true })).toBeVisible()

  await page.getByRole('link', { name: 'Ustawienia', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Ustawienia', exact: true })).toBeVisible()
  const theme = info.project.name.endsWith('-dark') ? ['Ciemny', 'dark'] : ['Jasny', 'light']
  await page.getByRole('button', { name: theme[0], exact: true }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme[1])
  await picture(page, info, 'settings')
  expect(errors).toEqual([])
})

test('wczytywanie i pusta biblioteka', async ({ page }, info) => {
  let showEmpty!: () => void
  const pending = new Promise<void>((resolve) => { showEmpty = resolve })
  await page.route('**/__fixtures/snapshot', async (route) => {
    await pending
    await route.fulfill({ json: {} })
  })
  await page.goto('./#/')
  try {
    await expect(page.getByRole('status', { name: 'Wczytywanie przepisów' })).toBeVisible()
    await picture(page, info, 'skeleton')
  } finally {
    showEmpty()
  }
  await expect(page.getByRole('heading', { name: 'Twoja biblioteka jest pusta' })).toBeVisible()
  await expect(page.getByText('0 przepisów', { exact: true })).toBeVisible()
  await picture(page, info, 'empty')
  await page.getByRole('button', { name: 'Jak zapisać pierwszy przepis' }).click()
  await expect(page.getByRole('dialog', { name: 'Zapisz przepis z Cookidoo' })).toBeVisible()
})

test('błąd dostępu i ponowna konfiguracja', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('przepisy:connection', JSON.stringify({ token: 'invalid-test-token', repo: 'b-marcin/przepisy-data' }))
  })
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 401, json: {} }))
  await page.goto('./#/')
  await expect(page.getByRole('heading', { name: 'Brak dostępu do biblioteki' })).toBeVisible()
  await picture(page, info, 'auth-error')
  await page.getByRole('link', { name: 'Otwórz ustawienia' }).click()
  await page.getByRole('button', { name: 'Połącz', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('GitHub odrzucił token.')
})
