import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'

const config = JSON.parse(readFileSync(new URL('../../fixtures/data/profiles.json', import.meta.url), 'utf8'))

export const profileSnapshot = { 'profiles.json': 'e2e-profiles' }
export const accessToken = 'fixture-access-token-634196'
export const replacementToken = 'fixture-replacement-token-520447'

export async function mockGitHubProfiles(page: Page) {
  await page.route('https://api.github.com/graphql', (route) => route.fulfill({ status: 403, json: {} }))
  await page.route('https://api.github.com/repos/b-marcin/przepisy-data/**', (route) => {
    const request = route.request()
    const authorization = request.headers().authorization
    if (authorization !== 'Bearer ' + accessToken && authorization !== 'Bearer ' + replacementToken) {
      return route.fulfill({ status: 401, json: {} })
    }
    const path = new URL(request.url()).pathname
    if (path.endsWith('/git/trees/HEAD')) return route.fulfill({ json: { tree: [
      { path: 'profiles.json', sha: profileSnapshot['profiles.json'], type: 'blob' },
    ] } })
    if (path.endsWith('/git/blobs/' + profileSnapshot['profiles.json'])) {
      return route.fulfill({ json: { content: Buffer.from(JSON.stringify(config)).toString('base64') } })
    }
    return route.abort()
  })
}

export async function adminDevice(page: Page) {
  await page.addInitScript(() => localStorage.setItem('przepisy:device-profile', JSON.stringify('ala')))
  await page.route('**/__fixtures/blob/e2e-profiles', (route) => route.fulfill({ json: config }))
}
