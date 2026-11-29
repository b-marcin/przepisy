import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import type { ProfilesFile } from '../../shared/recipe'

export const profilesFixture: ProfilesFile = JSON.parse(readFileSync(new URL('../../fixtures/data/profiles.json', import.meta.url), 'utf8'))

export const profileSnapshot = { 'profiles.json': 'e2e-profiles' }
export const accessToken = 'fixture-access-token-634196'
export const replacementToken = 'fixture-replacement-token-520447'

export async function mockGitHubProfiles(page: Page, profiles = profilesFixture) {
  const profileWrites: ProfilesFile[] = []
  let sha = profileSnapshot['profiles.json']
  let file = profiles
  const blobs = new Map([[sha, file]])
  await page.route('https://api.github.com/graphql', (route) => route.fulfill({ status: 403, json: {} }))
  await page.route('https://api.github.com/repos/b-marcin/przepisy-data/**', (route) => {
    const request = route.request()
    const authorization = request.headers().authorization
    if (authorization !== 'Bearer ' + accessToken && authorization !== 'Bearer ' + replacementToken) {
      return route.fulfill({ status: 401, json: {} })
    }
    const path = new URL(request.url()).pathname
    if (path.endsWith('/git/trees/HEAD')) return route.fulfill({ json: { tree: [
      { path: 'profiles.json', sha, type: 'blob' },
    ] } })
    const blob = path.includes('/git/blobs/') && blobs.get(path.slice(path.lastIndexOf('/') + 1))
    if (blob) return route.fulfill({ json: { content: Buffer.from(JSON.stringify(blob)).toString('base64') } })
    if (path.endsWith('/contents/profiles.json')) {
      if (request.method() === 'GET') return route.fulfill({ json: { sha, content: Buffer.from(JSON.stringify(file)).toString('base64') } })
      if (request.method() === 'PUT') {
        const edit: { sha: string; content: string } = request.postDataJSON()
        const next: ProfilesFile = JSON.parse(Buffer.from(edit.content, 'base64').toString('utf8'))
        profileWrites.push(next)
        if (edit.sha !== sha) return route.fulfill({ status: 409, json: {} })
        file = next
        sha = 'e2e-profiles-' + profileWrites.length
        blobs.set(sha, file)
        return route.fulfill({ json: { content: { sha } } })
      }
    }
    return route.abort()
  })
  return { original: profiles, profileWrites }
}

export async function adminDevice(page: Page) {
  await page.addInitScript(() => localStorage.setItem('przepisy:device-profile', JSON.stringify('ala')))
  await page.route('**/__fixtures/blob/e2e-profiles', (route) => route.fulfill({ json: profilesFixture }))
}
