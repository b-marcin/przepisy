// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { act, fireEvent, render } from '@testing-library/react'
import { createElement } from 'react'
import { set } from 'idb-keyval'
import { expect, it, vi } from 'vitest'
import type { Recipe } from '../../shared/recipe'
import fixture from '../../fixtures/data/recipes/r900001.json?raw'
import { database } from './library-cache'
import { Library } from './library'
import { emptyFilters, updateView } from './library-filter'
import { userFor } from './library-state'
import { LibraryStore } from './library-store'
import { newProfileId, userPath } from './profiles'
import { RecipePage } from './recipe-page'
import { RecipePhoto } from './ui'
import type { LibrarySource } from './source'
import type { Write } from './outbox'

const recipe: Recipe = JSON.parse(fixture)
const profile = newProfileId('Ada', new Set())
const path = userPath(profile, recipe.id)
const config = { schema: 1, profiles: [{ id: profile, name: 'Ada', role: 'member' }] }
const good = 'recipes/' + recipe.id + '.json'

function setup(namespace: string, extra: Record<string, string> = {}) {
  const values: Record<string, string> = { 'profiles.json': JSON.stringify(config), [good]: fixture, ...extra }
  const files = Object.fromEntries(Object.keys(values).map(p => [p, namespace + p]))
  const source: LibrarySource = {
    snapshot: async () => ({ files }),
    readTexts: async keys => new Map(keys.map(sha => [sha, values[sha.slice(namespace.length)]])),
    write: vi.fn(async () => namespace + '-saved'),
    readBlob: async () => { throw Error('Unexpected image read') },
    updateProfiles: async () => { throw Error('Unexpected profile edit') },
    delete: async () => { throw Error('Unexpected delete') },
  }
  return { source, open: (online = true) => new LibraryStore(Promise.resolve(source), namespace, () => online, profile) }
}

it('rechecks admin rights on the remote profile file before publishing a queued change', async () => {
  const { source, open } = setup('demotion', {
    'profiles.json': JSON.stringify({ schema: 1, profiles: [{ id: profile, name: 'Ada', role: 'admin' }] }),
  })
  const publish = vi.fn()
  source.updateProfiles = async apply => {
    const file = apply({ schema: 1, profiles: [
      { id: profile, name: 'Ada', role: 'member' },
      { id: newProfileId('Jan', new Set()), name: 'Jan', role: 'admin' },
    ] })
    publish(file)
    return { file, sha: 'unexpected' }
  }
  const store = open()
  await store.sync()
  expect(store.addProfile('Maja')).toEqual({})
  expect(await store.sync()).toBe(false)
  expect(publish).not.toHaveBeenCalled()
  expect(store.getState().outbox.has('profiles.json')).toBe(true)
})

it('keeps the failed draft editable and retries it on disk', async () => {
  const { open } = setup('quota')
  await open().sync()
  const store = open(false)
  await store.sync()
  const page = render(createElement(RecipePage, { recipe, store }))
  const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  try {
    const field = page.getByLabelText('Moja notatka') as HTMLTextAreaElement
    fireEvent.change(field, { target: { value: 'Keep me' } })
    fireEvent.blur(field)
    await page.findByText('Nie zapisano notatki.')
    expect(field.value).toBe('Keep me')
    const before = open(false)
    await before.sync()
    expect(before.getState().outbox.size).toBe(0)
    await act(async () => { fireEvent.click(page.getByRole('button', { name: 'Spróbuj ponownie' })) })
    await page.findByText('Zapisano na urządzeniu, wyślę po połączeniu')
    const after = open(false)
    await after.sync()
    expect(userFor(after.getState(), recipe.id).note).toBe('Keep me')
  } finally {
    put.mockRestore()
    page.unmount()
  }
})

it('falls back to the initial when a downloaded photo cannot be decoded', async () => {
  const image = { path: 'images/r900001.jpg', mime: 'image/jpeg', width: null, height: null }
  const { open } = setup('broken-photo', { [image.path]: '' })
  const store = open()
  await store.sync()
  const state = store.getState()
  const photos = new Map([[state.catalogue!.snapshot[image.path], new Blob(['broken'])]])
  vi.spyOn(store, 'getState').mockReturnValue({ ...state, photos })
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:broken' }
    static revokeObjectURL() {}
  })
  const page = render(createElement(RecipePhoto, { recipe: { ...recipe, image }, store }))
  try {
    fireEvent.error(page.container.querySelector('img')!)
    expect(page.container.querySelector('img')).toBeNull()
    expect(page.container.textContent).toBe(recipe.title[0])
  } finally {
    page.unmount()
    vi.unstubAllGlobals()
  }
})

it('keeps checked ingredients through scaling but never checks a replacement in the same position', async () => {
  const { open } = setup('ingredient-refresh')
  const store = open()
  await store.sync()
  const original = { ...recipe, servings: { amount: 2, unit: 'porcje' }, ingredientGroups: [
    { title: null, items: ['100 g ryżu', '1 jajko'].map(text => ({ text, note: null, icon: null })) },
  ] }
  const updated = structuredClone(original)
  updated.ingredientGroups[0].items[0].text = '50 g masła'
  const show = (value: Recipe) => createElement(RecipePage, { recipe: value, store })
  const page = render(show(original))
  try {
    for (const box of page.getAllByRole('checkbox')) fireEvent.click(box)
    const saved = localStorage.getItem('przepisy:ingredients:' + recipe.id)
    expect(saved).not.toContain('ryżu')
    expect(saved).not.toContain('jajko')
    fireEvent.change(page.getByLabelText('Ile gotujesz?'), { target: { value: '4' } })
    expect(page.getByRole('checkbox', { name: '200 g ryżu' }).getAttribute('aria-checked')).toBe('true')
    page.rerender(show(updated))
    expect(page.getByRole('checkbox', { name: '100 g masła' }).getAttribute('aria-checked')).toBe('false')
    expect(page.getByRole('checkbox', { name: '2 jajka' }).getAttribute('aria-checked')).toBe('true')
    page.rerender(null)
    page.rerender(show(updated))
    expect(page.getByText('1/2')).toBeTruthy()
    page.rerender(null)
    localStorage.setItem('przepisy:ingredients:' + recipe.id, JSON.stringify(['0:0']))
    page.rerender(show(original))
    expect(page.getByRole('checkbox', { name: '200 g ryżu' }).getAttribute('aria-checked')).toBe('true')
    page.rerender(show(updated))
    expect(page.getByText('0/2')).toBeTruthy()
  } finally {
    page.unmount()
    localStorage.clear()
  }
})

it('ignores vanished tags without dropping the remaining tag filter', async () => {
  const { open } = setup('removed-tag', {
    'recipes/r2.json': JSON.stringify({ ...recipe, id: 'r2', title: 'Other', tags: [] }),
  })
  const store = open()
  await store.sync()
  updateView({ tags: [recipe.tags[0], 'Removed'] })
  const page = render(createElement(Library, { store }))
  try {
    expect(page.queryByText(recipe.title)).toBeTruthy()
    expect(page.queryByText('Other')).toBeNull()
  } finally {
    page.unmount()
    updateView(emptyFilters)
  }
})

it('isolates malformed JSON and mismatched records on fresh and cached reads', async () => {
  const { source, open } = setup('invalid-records', {
    'recipes/r1.json': '{',
    'recipes/r2.json': fixture,
    'recipes/r3.json': JSON.stringify({ ...recipe, id: 'r3', schema: 2 }),
    [path]: JSON.stringify({ id: recipe.id, note: 'incomplete' }),
  })
  for (const store of [open(), open(false)]) {
    await store.sync()
    expect(store.getState().catalogue?.recipes).toEqual([recipe])
    expect(store.getState().catalogue?.invalid.size).toBe(4)
    expect(await store.edit(recipe.id, { favorite: true })).toBe(false)
    expect(store.getState().outbox.size).toBe(0)
  }
  expect(source.write).not.toHaveBeenCalled()
})

it('does not overwrite a user file containing an impossible cooking date', async () => {
  const { source, open } = setup('impossible-date', {
    [path]: JSON.stringify({
      schema: 1, id: recipe.id, favorite: false, note: '', rating: null,
      cookedOn: ['2026-02-29'], updatedAt: '2026-03-01T12:00:00Z',
    }),
  })
  const store = open()
  await store.sync()
  expect(store.getState().catalogue?.invalid.has(path)).toBe(true)
  expect(await store.edit(recipe.id, { favorite: true })).toBe(false)
  expect(source.write).not.toHaveBeenCalled()
})

it('migrates the previous queue once and keeps unchanged recipes stable after sync', async () => {
  const { source, open } = setup('legacy-queue')
  const store = open()
  const data = { ...userFor(store.getState(), recipe.id), note: 'legacy', updatedAt: new Date().toISOString() }
  await set('legacy-queue', { outbox: new Map<string, Write>([[path, { kind: 'user', data }]]) }, database)
  expect(await store.sync()).toBe(true)
  expect(source.write).toHaveBeenCalledWith(path, data, undefined)
  const first = store.getState().catalogue?.recipes[0]
  expect(first).toEqual(recipe)
  await store.sync()
  expect(store.getState().catalogue?.recipes[0]).toBe(first)
  await open().sync()
  expect(source.write).toHaveBeenCalledOnce()
})
