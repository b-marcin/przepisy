import { expect, test, type Locator, type Page } from '@playwright/test'
import { bulkLibrary, bulkListTitle } from './bulk-support'

async function expectCardInViewport(page: Page, card: Locator) {
  await expect.poll(async () => {
    const box = await card.boundingBox()
    const viewport = page.viewportSize()
    return !!box && !!viewport && box.y >= 0 && box.y + box.height <= viewport.height
      && box.x >= 0 && box.x + box.width <= viewport.width
  }).toBe(true)
}

async function openCard(page: Page, card: Locator, title: string) {
  await card.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await expectCardInViewport(page, card)
  await card.click()
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
}

test('biblioteka przywraca kartę, wyszukiwanie, filtry i sortowanie', async ({ page }) => {
  await bulkLibrary(page, { withList: true })
  await page.goto('./')
  const cards = page.getByRole('list', { name: 'Przepisy', exact: true }).getByRole('link')
  // The initial fixture includes 300 recipes and 150 separate user records.
  await expect(cards).toHaveCount(300, { timeout: 15_000 })
  await page.getByRole('link', { name: 'Przepisy', exact: true }).click()
  await expect(page).toHaveURL(/#\/$/)
  const search = page.getByRole('searchbox', { name: 'Szukaj przepisów' })
  const favorite = page.getByRole('button', { name: 'Ulubione', exact: true })
  const time = page.getByRole('button', { name: 'Do 60 min' })
  const difficulty = page.getByRole('button', { name: /^Trudność/ })
  const tag = page.getByRole('button', { name: 'Gluten free' })
  await search.fill('Przepis')
  await favorite.click()
  await difficulty.click()
  await page.getByRole('button', { name: /^Średnie/ }).click()
  await time.click()
  await tag.click()
  await page.getByRole('button', { name: 'Sortuj: Ostatnio dodane' }).click()
  await page.getByRole('menuitemradio', { name: 'Alfabetycznie' }).click()

  async function expectLibraryView() {
    await expect(cards).toHaveCount(150)
    await expect(cards.first().locator('h2')).toHaveText('Przepis 1')
    await expect(search).toHaveValue('Przepis')
    await expect(favorite).toHaveAttribute('aria-pressed', 'true')
    await expect(time).toHaveAttribute('aria-pressed', 'true')
    await expect(tag).toHaveAttribute('aria-pressed', 'true')
    await expect(difficulty).toHaveText('Trudność · 1')
    await expect(page.getByRole('button', { name: 'Sortuj: Alfabetycznie' })).toBeVisible()
  }
  await expectLibraryView()
  const title = await cards.nth(119).locator('h2').innerText()
  const card = cards.filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  await openCard(page, card, title)
  await page.getByRole('link', { name: 'Biblioteka', exact: true }).click()
  await expectCardInViewport(page, card)
  await expectLibraryView()

  await page.goForward()
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.goBack()
  await expectCardInViewport(page, card)
  await expectLibraryView()

  await card.click()
  await page.getByRole('link', { name: 'Listy', exact: true }).click()
  await page.getByRole('link', { name: 'Przepisy', exact: true }).click()
  await expectCardInViewport(page, card)
  await expectLibraryView()

  await card.click()
  await page.getByRole('button', { name: 'Profil: Ala' }).click()
  await page.getByRole('menuitem', { name: 'Podgląd: Olek' }).click()
  await page.getByRole('link', { name: 'Biblioteka', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Brak wyników' })).toBeVisible()
  await expect(favorite).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
})

test('lista przywraca kartę po powrocie z przepisu', async ({ page }) => {
  await bulkLibrary(page, { withList: true, extraLists: 24 })
  let releasePhoto = () => {}
  const photoPending = new Promise<void>((resolve) => { releasePhoto = resolve })
  await page.route('**/__fixtures/blob/bulk-image', async (route) => {
    await photoPending
    await route.fallback()
  })
  await page.goto('./#/listy')
  const list = page.getByRole('link').filter({ has: page.getByRole('heading', { name: bulkListTitle, exact: true }) })
  await list.evaluate((element) => element.scrollIntoView({ block: 'center' }))
  await expectCardInViewport(page, list)
  await list.click()
  const cards = page.getByRole('list', { name: 'Przepisy na liście' }).getByRole('link')
  await expect(cards).toHaveCount(300)
  const title = 'Przepis 120'
  const card = cards.filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  const navigation = page.getByRole('navigation', { name: 'Nawigacja główna' })
  const listBack = navigation.getByRole('link', { name: bulkListTitle, exact: true })
  await openCard(page, card, title)
  await listBack.click()
  await expectCardInViewport(page, card)
  const restored = await card.boundingBox()
  await expect(card.locator('img')).toHaveCount(0)
  releasePhoto()
  await expect.poll(() => card.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
  expect(await card.boundingBox()).toEqual(restored)

  await card.click()
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.goBack()
  await expectCardInViewport(page, card)

  await card.click()
  await expect(listBack).toBeVisible()
  await navigation.getByRole('link', { name: 'Listy', exact: true }).click()
  await expectCardInViewport(page, list)
  await list.click()
  await expectCardInViewport(page, card)

  await card.click()
  await expect(listBack).toBeVisible()
  await page.reload()
  const back = page.getByRole('link', { name: 'Biblioteka', exact: true })
  await expect(back).toHaveAttribute('href', '#/')
  await back.click()
  await expect(page.getByRole('heading', { level: 1, name: 'Biblioteka' })).toBeVisible()
})
