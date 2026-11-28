import type { Page } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { adminDevice, profileSnapshot } from './profiles-support'

export const bulkListTitle = 'Duża lista'

export async function bulkLibrary(page: Page, { withList = false, extraLists = 0 } = {}) {
  await adminDevice(page)
  const fixture = JSON.parse(readFileSync(new URL('../../fixtures/data/recipes/r900001.json', import.meta.url), 'utf8'))
  const imagePath = 'images/bulk.png'
  const recipes = Array.from({ length: 300 }, (_, index) => ({
    ...fixture,
    id: 'r' + (800000 + index),
    source: { ...fixture.source, capturedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString() },
    title: index === 137 ? 'Żur świąteczny' : 'Przepis ' + (index + 1),
    image: { path: imagePath, mime: 'image/png', width: 32, height: 32 },
    rating: index === 137 ? { value: 4.9, count: '2.8K' } : index === 199
      ? { value: 4.9, count: '59' } : index === 299 ? null : { value: 4.1, count: '1.2M' },
  }))
  const listId = 'bulk'
  const date = '2026-01-01T00:00:00.000Z'
  const blobs = new Map<string, unknown>()
  const snapshot: Record<string, string> = { ...profileSnapshot, [imagePath]: 'bulk-image' }
  function add(path: string, sha: string, data: unknown) {
    snapshot[path] = sha
    blobs.set(sha, data)
  }
  recipes.forEach((recipe, index) => {
    add('recipes/' + recipe.id + '.json', 'bulk-recipe-' + index, recipe)
    if (withList && index % 2 === 0) add('profiles/ala/user/' + recipe.id + '.json', 'bulk-user-' + index, {
      schema: 1, id: recipe.id, favorite: true, rating: null, note: '', cookedOn: [], updatedAt: date,
    })
  })
  if (withList) add('profiles/ala/lists/' + listId + '.json', 'bulk-list', {
    schema: 1, id: listId, title: bulkListTitle, recipeIds: recipes.map(({ id }) => id), createdAt: date, updatedAt: date,
  })
  for (let index = 0; index < extraLists; index++) {
    const id = 'bulk-list-' + index
    add('profiles/ala/lists/' + id + '.json', id, {
      schema: 1, id, title: 'Lista ' + (index + 1), recipeIds: [], createdAt: date,
      updatedAt: new Date(Date.UTC(2026, 0, index + 2)).toISOString(),
    })
  }

  const image = fileURLToPath(new URL('./ingredient.png', import.meta.url))
  await page.route('**/__fixtures/snapshot', (route) => route.fulfill({ json: snapshot }))
  await page.route(/\/__fixtures\/blob\/bulk-/, (route) => {
    const sha = route.request().url().split('/').at(-1) ?? ''
    return sha === 'bulk-image' ? route.fulfill({ path: image }) : route.fulfill({ json: blobs.get(sha) })
  })
}
