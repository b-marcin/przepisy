// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { RecipeId } from '../../shared/recipe'
import { LibraryStore, userFor } from './library-store'
import type { LibrarySource } from './source'

const id = 'r1' as RecipeId

it('utrzymuje najnowszą zmianę w outboxie po przeładowaniu i wysyła ją po odzyskaniu połączenia', async () => {
  let connected = false
  const source = {
    snapshot: vi.fn(async () => ({})),
    readBlob: vi.fn(async () => new Uint8Array()),
    writeUserData: vi.fn<LibrarySource['writeUserData']>().mockResolvedValue('saved'),
  } satisfies LibrarySource
  const createStore = () => new LibraryStore(Promise.resolve(source), 'outbox-test', () => connected)
  const store = createStore()
  await store.edit(id, { note: 'Pierwsza wersja', favorite: true })
  await store.edit(id, { note: 'Ostateczna wersja' })
  expect(store.getState().status.kind).toBe('offline')
  expect(store.getState().outbox.size).toBe(1)
  expect(source.writeUserData).not.toHaveBeenCalled()

  const reopened = createStore()
  const stopWatching = reopened.watch()
  try {
    await reopened.sync()
    expect(userFor(reopened.getState(), id)).toMatchObject({ note: 'Ostateczna wersja', favorite: true })
    connected = true
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(reopened.getState().status.kind).toBe('synced'))
    expect(reopened.getState().outbox.size).toBe(0)
    expect(source.writeUserData).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      note: 'Ostateczna wersja', favorite: true,
    }), undefined)
    expect(userFor(reopened.getState(), id).note).toBe('Ostateczna wersja')
  } finally {
    stopWatching()
  }
})

it('otwiera ostatnią migawkę offline i pomija pobieranie zapisanych blobów przy synchronizacji', async () => {
  let connected = true
  const source = {
    snapshot: vi.fn(async () => ({ 'recipes/r1.json': 'immutable-recipe' })),
    readBlob: vi.fn(async () => new TextEncoder().encode(JSON.stringify({ id, title: 'Żurek', image: null }))),
    writeUserData: vi.fn<LibrarySource['writeUserData']>().mockResolvedValue('unused'),
  } satisfies LibrarySource
  const createStore = () => new LibraryStore(Promise.resolve(source), 'cache-test', () => connected)
  expect(await createStore().sync()).toBe(true)
  connected = false
  const reopened = createStore()
  expect(await reopened.sync()).toBe(false)
  expect(reopened.getState().catalogue?.recipes[0].title).toBe('Żurek')
  connected = true
  expect(await reopened.sync()).toBe(true)
  expect(source.readBlob).toHaveBeenCalledTimes(1)
})

