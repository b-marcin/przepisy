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

it('ponawia synchronizację po edycji rozpoczętej już po opróżnieniu outboxa', async () => {
  const source = {
    snapshot: vi.fn(async () => ({})),
    readBlob: vi.fn(async () => new Uint8Array()),
    writeUserData: vi.fn<LibrarySource['writeUserData']>().mockResolvedValue('saved'),
  } satisfies LibrarySource
  const store = new LibraryStore(Promise.resolve(source), 'inflight-edit', () => true)
  const editing = new Promise<void>((resolve) => {
    const unsubscribe = store.subscribe(() => {
      if (store.getState().status.kind === 'synced') {
        unsubscribe()
        resolve(store.edit(id, { note: 'w trakcie', favorite: true }))
      }
    })
  })

  expect(await store.sync()).toBe(true)
  const pending = store.getState().outbox.size
  const writes = source.writeUserData.mock.calls.length
  await editing
  expect(pending).toBe(0)
  expect(writes).toBe(1)
  expect(source.snapshot).toHaveBeenCalledTimes(2)
  expect(store.getState().status.kind).toBe('synced')
  expect(source.writeUserData).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    note: 'w trakcie', favorite: true,
  }), undefined)
})

it('pobiera najwyżej sześć blobów jednocześnie', async () => {
  let inFlight = 0
  let max = 0
  const pending: Array<() => void> = []
  const files = new Map<string, Uint8Array<ArrayBuffer>>()
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  for (let index = 0; index < 8; index++) {
    const id = 'r' + index
    const path = 'images/' + id + '.webp'
    files.set('recipes/' + id + '.json', encode({ id, image: { path, mime: 'image/webp' } }))
    files.set('user/' + id + '.json', encode({ id }))
    files.set(path, new Uint8Array([index]))
  }
  const source = {
    snapshot: vi.fn(async () => Object.fromEntries(Array.from(files.keys(), (path) => [path, 'pool:' + path]))),
    readBlob: vi.fn(async (sha: string) => {
      inFlight += 1
      max = Math.max(max, inFlight)
      await new Promise<void>((resolve) => { pending.push(resolve) })
      inFlight -= 1
      return files.get(sha.slice('pool:'.length))!
    }),
    writeUserData: vi.fn<LibrarySource['writeUserData']>().mockResolvedValue('unused'),
  } satisfies LibrarySource
  const store = new LibraryStore(Promise.resolve(source), 'pool-test', () => true)
  const syncing = store.sync()
  for (let finished = 0; finished < files.size; finished++) {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0), { interval: 5 })
    pending.shift()!()
  }
  expect(await syncing).toBe(true)
  expect(max).toBe(6)
  expect(source.readBlob).toHaveBeenCalledTimes(24)
  expect(store.getState().catalogue?.recipes).toHaveLength(8)
  expect(Object.keys(store.getState().catalogue!.users)).toHaveLength(8)
  expect(Object.keys(store.getState().catalogue!.images)).toHaveLength(8)
})
