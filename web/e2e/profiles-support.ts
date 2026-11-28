import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

const config = JSON.parse(readFileSync(new URL('../../fixtures/data/profiles.json', import.meta.url), 'utf8'))

export const profileSnapshot = { 'profiles.json': 'e2e-profiles' }

export async function adminDevice(page: Page) {
  await page.addInitScript(() => localStorage.setItem('przepisy:device-profile', JSON.stringify('ala')))
  await page.route('**/__fixtures/blob/e2e-profiles', (route) => route.fulfill({ json: config }))
}
