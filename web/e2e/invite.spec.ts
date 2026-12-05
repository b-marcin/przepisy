import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { resolve } from 'node:path'
import { accessToken, mockGitHubProfiles, profilesFixture, replacementToken } from './profiles-support'

const repo = 'b-marcin/przepisy-data'
const profilesUrl = 'https://api.github.com/repos/b-marcin/przepisy-data/contents/profiles.json'
const storageKeys = ['przepisy:connection', 'przepisy:device-profile']
const invitePath = (profile: string, token = replacementToken) =>
  '#/zaproszenie/' + Buffer.from(JSON.stringify({ v: 1, repo, token, profile })).toString('base64url')
const people = (page: Page) => page.getByRole('region', { name: 'Osoby', exact: true })
const inviteTrigger = (page: Page) => people(page).getByRole('button', { name: 'Link zaproszenia' })
const welcome = (page: Page) => page.getByText('Witaj, Olek! To urządzenie jest gotowe.', { exact: true })

async function deviceStorage(page: Page) {
  return page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), storageKeys)
}

async function seedAdmin(page: Page) {
  await mockGitHubProfiles(page)
  await page.addInitScript(({ repo, token }) => {
    localStorage.setItem('przepisy:connection', JSON.stringify({ repo, token }))
    localStorage.setItem('przepisy:device-profile', JSON.stringify('ala'))
  }, { repo, token: accessToken })
  await page.goto('./#/ustawienia')
  await expect(people(page)).toBeVisible()
}

async function expectHidden(page: Page, value: string) {
  expect(await page.evaluate((value) => document.documentElement.outerHTML.includes(value) ||
    Array.from(document.querySelectorAll('input')).some((input) => input.value.includes(value)), value)).toBe(false)
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width)
  await page.screenshot({ path: resolve('../out/invites', info.project.name, `${name}.png`), animations: 'disabled', scale: 'css' })
}

test.beforeEach(async ({ page }, info) => {
  if (info.project.name.startsWith('phone')) await page.setViewportSize({ width: 375, height: 844 })
})

test('admin verifies and shares a member invite that sets up a fresh device', async ({ page, browser, colorScheme, isMobile, hasTouch, baseURL }, info) => {
  let shared: ShareData | undefined
  await page.exposeFunction('captureShare', (data: ShareData) => { shared = data })
  await page.addInitScript(() => Object.defineProperty(navigator, 'share', {
    value: (data: ShareData) => Reflect.get(window, 'captureShare')(data),
  }))
  await seedAdmin(page)
  await expect(inviteTrigger(page)).toHaveCount(1)
  await expect(people(page).getByRole('listitem').filter({ hasText: 'Ala' }).getByRole('button', { name: 'Link zaproszenia' })).toHaveCount(0)
  await inviteTrigger(page).click()
  const dialog = page.getByRole('dialog', { name: 'Zaproszenie dla Olek' })
  const github = dialog.getByRole('link', { name: 'Otwórz GitHuba' })
  const template = new URL((await github.getAttribute('href')) ?? '')
  expect(template.origin + template.pathname).toBe('https://github.com/settings/personal-access-tokens/new')
  expect(Object.fromEntries(template.searchParams)).toEqual({
    name: 'Przepisy Olek', description: 'Dostęp do biblioteki przepisów dla Olek',
    target_name: 'b-marcin', expires_in: 'none', contents: 'write',
  })
  await expect(github).toHaveAttribute('target', '_blank')
  const input = dialog.getByLabel('Token dla Olek')
  await expect(input).toHaveAttribute('type', 'password')
  await input.fill('fixture-revoked-token')
  await dialog.getByRole('button', { name: 'Sprawdź' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('GitHub odrzucił token.')
  await expect(dialog.getByRole('button', { name: 'Udostępnij link' })).toHaveCount(0)
  await input.fill(replacementToken)
  await dialog.getByRole('button', { name: 'Sprawdź' }).click()
  await expect(dialog.getByText('Token działa')).toBeVisible()
  await capture(page, info, 'dialog')
  await dialog.getByRole('button', { name: 'Udostępnij link' }).click()
  await expect.poll(() => shared?.url).toContain(invitePath('olek'))
  if (!shared?.url) throw new Error('The share sheet did not receive a URL')
  expect(shared).toMatchObject({ title: 'Przepisy', text: 'Zaproszenie do Przepisów dla Olek' })
  await expectHidden(page, replacementToken)
  await expectHidden(page, shared.url)
  await expect.poll(() => deviceStorage(page)).toEqual([JSON.stringify({ repo, token: accessToken }), '"ala"'])
  await dialog.getByRole('button', { name: 'Zamknij' }).click()
  await inviteTrigger(page).click()
  await expect(input).toHaveValue('')
  await expect(dialog.getByRole('button', { name: 'Udostępnij link' })).toHaveCount(0)

  const context = await browser.newContext({ baseURL, viewport: page.viewportSize(), colorScheme, isMobile, hasTouch, reducedMotion: 'reduce' })
  const member = await context.newPage()
  const gate = Promise.withResolvers<void>()
  try {
    await mockGitHubProfiles(member)
    await member.route(profilesUrl, async (route) => { await gate.promise; await route.fallback() }, { times: 1 })
    await member.goto(shared.url)
    await expect(member.getByRole('heading', { name: 'Konfigurowanie urządzenia…' })).toBeVisible()
    expect(await member.evaluate(() => location.hash)).toBe('#/')
    expect(await deviceStorage(member)).toEqual([null, null])
    await capture(member, info, 'accept-loading')
    gate.resolve()
    await expect(welcome(member)).toBeVisible()
    await expect(member.locator('.profile-chip')).toContainText('Olek')
    expect(await deviceStorage(member)).toEqual([JSON.stringify({ repo, token: replacementToken, profile: 'olek' }), null])
    await expectHidden(member, replacementToken)
    await capture(member, info, 'accept-success')
    await member.getByRole('button', { name: 'Zamknij powitanie' }).click()
    await expect(welcome(member)).toHaveCount(0)
    await member.getByRole('link', { name: 'Ustawienia' }).click()
    await expect(member.getByRole('heading', { name: 'Profil urządzenia' })).toBeVisible()
    await expect(people(member)).toHaveCount(0)
    await member.getByRole('button', { name: 'Zmień profil' }).click()
    const unlock = member.getByRole('dialog', { name: 'Zmień profil' })
    await expect(unlock.getByLabel('Token dostępu')).toHaveValue('')
    await unlock.getByRole('button', { name: 'Dalej' }).click()
    await expect(unlock.getByText('Nieprawidłowy token.')).toBeVisible()
    await expect(member.getByRole('heading', { name: 'Kto używa tego urządzenia?' })).toHaveCount(0)
    await expectHidden(member, replacementToken)
  } finally {
    gate.resolve()
    await context.close()
  }
})

test('copies an invite with the device token when sharing is unavailable', async ({ page }) => {
  let copied = ''
  await page.exposeFunction('captureCopy', (url: string) => { copied = url })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: undefined })
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (url: string) => Reflect.get(window, 'captureCopy')(url) },
    })
  })
  await seedAdmin(page)
  await inviteTrigger(page).click()
  const dialog = page.getByRole('dialog', { name: 'Zaproszenie dla Olek' })
  await dialog.getByRole('button', { name: 'Użyj tokenu z tego urządzenia' }).click()
  await expect(dialog.getByLabel('Token dla Olek')).toHaveValue('')
  await dialog.getByRole('button', { name: 'Kopiuj link' }).click()
  await expect(dialog.getByText('Skopiowano')).toBeVisible()
  expect(new URL(copied).hash).toBe(invitePath('olek', accessToken))
  await expectHidden(page, accessToken)
  await dialog.getByRole('button', { name: 'Zamknij' }).click()
  await people(page).getByRole('button', { name: 'Ukryj', exact: true }).click()
  const confirm = page.getByRole('alertdialog', { name: 'Ukryć Olek?' })
  await confirm.getByRole('button', { name: 'Ukryj', exact: true }).click()
  await expect(people(page).getByRole('list', { name: 'Ukryte osoby' })).toContainText('Olek')
  await expect(inviteTrigger(page)).toHaveCount(0)
})

test('an already configured device keeps its repository, token and profile', async ({ page }) => {
  await seedAdmin(page)
  const before = await deviceStorage(page)
  const requests: string[] = []
  await page.route(profilesUrl, (route) => {
    requests.push(route.request().headers().authorization)
    return route.fallback()
  })
  await page.evaluate((hash) => { location.hash = hash }, invitePath('olek'))
  await expect(page.getByRole('heading', { name: 'To urządzenie jest już skonfigurowane.' })).toBeVisible()
  await expect(page.getByText('Profil urządzenia Ala')).toBeVisible()
  expect(await deviceStorage(page)).toEqual(before)
  expect(requests).not.toContain('Bearer ' + replacementToken)
  expect(await page.evaluate(() => location.hash)).toBe('#/')
  await page.getByRole('button', { name: 'Przejdź do biblioteki' }).click()
  await expect(page.getByRole('heading', { name: 'Biblioteka', exact: true })).toBeVisible()
  await page.goBack()
  await expect(people(page)).toBeVisible()
  await page.goForward()
  await expect(page.getByRole('heading', { name: 'Biblioteka', exact: true })).toBeVisible()
  expect(await page.evaluate(() => location.hash)).toBe('#/')
})

test('the first tab to accept an invite keeps its assignment', async ({ context, page }) => {
  const other = await context.newPage()
  await mockGitHubProfiles(page)
  await mockGitHubProfiles(other)
  const gate = Promise.withResolvers<void>()
  try {
    await page.route(profilesUrl, async (route) => { await gate.promise; await route.fallback() }, { times: 1 })
    await page.goto('./' + invitePath('olek', accessToken))
    await expect(page.getByRole('heading', { name: 'Konfigurowanie urządzenia…' })).toBeVisible()
    await other.goto('./' + invitePath('olek'))
    await expect(welcome(other)).toBeVisible()
    const saved = await deviceStorage(other)
    const resumed = page.waitForResponse(profilesUrl)
    gate.resolve()
    await resumed
    await expect(page.getByRole('heading', { name: 'To urządzenie jest już skonfigurowane.' })).toBeVisible()
    expect(await deviceStorage(page)).toEqual(saved)
    await expect(welcome(page)).toHaveCount(0)
  } finally {
    gate.resolve()
    await other.close()
  }
})

test('simultaneous invites preserve one device assignment without Web Locks', async ({ context, page }) => {
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { value: undefined }))
  const other = await context.newPage()
  const gate = Promise.withResolvers<void>()
  const pages = [page, other]
  try {
    await Promise.all(pages.map(async (tab, i) => {
      await mockGitHubProfiles(tab)
      const pending = tab.waitForRequest(profilesUrl)
      await tab.route(profilesUrl, async (route) => { await gate.promise; await route.fallback() }, { times: 1 })
      await tab.goto('./' + invitePath('olek', i === 0 ? accessToken : replacementToken))
      await pending
    }))
    gate.resolve()
    const result = await Promise.all(pages.map(async (tab) => {
      const configured = tab.getByRole('heading', { name: 'To urządzenie jest już skonfigurowane.' })
      await expect(welcome(tab).or(configured)).toBeVisible()
      return welcome(tab).isVisible()
    }))
    expect(result.filter(Boolean)).toHaveLength(1)
    const token = result[0] ? accessToken : replacementToken
    expect(await deviceStorage(page)).toEqual([JSON.stringify({ repo, token, profile: 'olek' }), null])
  } finally {
    gate.resolve()
    await other.close()
  }
})

test('only synced active members can be invited while an addition is pending', async ({ page }) => {
  await seedAdmin(page)
  const gate = Promise.withResolvers<void>()
  await page.route(profilesUrl, async (route) => {
    if (route.request().method() === 'PUT') await gate.promise
    await route.fallback()
  })
  try {
    await people(page).getByLabel('Imię').fill('Jan')
    await people(page).getByRole('button', { name: 'Dodaj', exact: true }).click()
    const added = people(page).getByRole('listitem').filter({ hasText: 'Jan' })
    await expect(added).toBeVisible()
    await expect(added.getByRole('button', { name: 'Link zaproszenia' })).toHaveCount(0)
    await expect(inviteTrigger(page)).toHaveCount(1)
    gate.resolve()
    await expect(added.getByRole('button', { name: 'Link zaproszenia' })).toBeVisible()
  } finally {
    gate.resolve()
  }
})

const stale = 'Ten link jest nieaktualny. Poproś o nowy link.'
const failures = [
  { label: 'admin', path: invitePath('ala'), message: stale },
  { label: 'unknown profile', path: invitePath('unknown'), message: stale },
  { label: 'archived member', path: invitePath('olek'), message: stale, archived: true },
  { label: 'revoked token', path: invitePath('olek', 'fixture-revoked-token'),
    message: 'Ten link wygasł lub dostęp został odebrany. Poproś o nowy link.' },
  { label: 'garbage payload', path: '#/zaproszenie/bad/garbage?payload', message: 'Ten link jest nieprawidłowy.' },
]

for (const { label, path, message, archived } of failures) test(`rejects ${label} without writing device settings`, async ({ page }) => {
  if (archived) {
    await mockGitHubProfiles(page, { ...profilesFixture, profiles: profilesFixture.profiles.map((profile) =>
      profile.id === 'olek' ? { ...profile, archived: true } : profile) })
  } else await mockGitHubProfiles(page)
  await page.goto('./' + path)
  await expect(page.getByText(message, { exact: true })).toBeVisible()
  expect(await page.evaluate(() => location.hash)).toBe('#/')
  expect(await deviceStorage(page)).toEqual([null, null])
})

test('retries an offline invite after removing it from the URL', async ({ page }) => {
  await mockGitHubProfiles(page)
  await page.route(profilesUrl, (route) => route.abort('internetdisconnected'), { times: 1 })
  await page.goto('./' + invitePath('olek'))
  await expect(page.getByRole('alert')).toHaveText('Brak połączenia z internetem. Otwórz link ponownie, gdy będziesz online.')
  expect(await page.evaluate(() => location.hash)).toBe('#/')
  expect(await deviceStorage(page)).toEqual([null, null])
  await page.getByRole('button', { name: 'Spróbuj ponownie' }).click()
  await expect(welcome(page)).toBeVisible()
})

for (const standalone of [false, true]) test(`pastes ${standalone ? 'a payload in the iOS home-screen app' : 'a full link in an iOS browser tab'}`, async ({ page }, info) => {
  await page.addInitScript((standalone) => {
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })
    Object.defineProperty(navigator, 'standalone', { value: standalone })
  }, standalone)
  await mockGitHubProfiles(page)
  await page.goto('./#/ustawienia')
  const form = page.getByRole('form', { name: 'Masz link zaproszenia?' })
  await expect(form).toBeVisible()
  if (!standalone) await capture(page, info, 'paste')
  const hash = invitePath('olek')
  const value = standalone ? hash.split('/').at(-1) ?? '' : new URL(hash, page.url()).href
  await form.getByLabel('Link zaproszenia').fill(value)
  await form.getByRole('button', { name: 'Połącz' }).click()
  await expect(welcome(page)).toBeVisible()
  await expect(page.getByText('Jeśli dodasz Przepisy do ekranu początkowego, otwórz tam aplikację i wklej ten sam link.')).toHaveCount(standalone ? 0 : 1)
  expect(await page.evaluate(() => location.hash)).toBe('#/')
  expect(await deviceStorage(page)).toEqual([JSON.stringify({ repo, token: replacementToken, profile: 'olek' }), null])
})
