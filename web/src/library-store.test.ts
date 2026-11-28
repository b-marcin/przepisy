// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { RecipeId } from '../../shared/recipe'
import { LibraryStore, listsFor, userFor, visibleProfiles, viewingProfile } from './library-store'
import { isListId, isProfileId, listPath, userPath } from './profiles'
import type { LibrarySource } from './source'

const id = 'r1' as RecipeId
function profileId(value: string) {
  if (!isProfileId(value)) throw new Error('Invalid profile fixture id')
  return value
}
function listId(value: string) {
  if (!isListId(value)) throw new Error('Invalid list fixture id')
  return value
}
const ala = profileId('ala')
const olek = profileId('olek')
const ownList = listId('aaaaaaaaaa')
const otherList = listId('bbbbbbbbbb')
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const config = { schema: 1, profiles: [{ id: ala, name: 'Ala', role: 'admin' }, { id: olek, name: 'Olek', role: 'member' }] }
const profileSnapshot = { 'profiles.json': 'test-config' }

function scopedSource(source: LibrarySource): LibrarySource {
  return {
    ...source,
    snapshot: async () => ({ ...await source.snapshot(), ...profileSnapshot }),
    readBlob: (sha) => sha === 'test-config' ? Promise.resolve(encode(config)) : source.readBlob(sha),
  }
}

it('utrzymuje najnowszą zmianę w outboxie po przeładowaniu i wysyła ją po odzyskaniu połączenia', async () => {
  let connected = true
  const source = {
    snapshot: vi.fn(async () => ({})),
    readBlob: vi.fn(async () => new Uint8Array()),
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('saved'),
  } satisfies LibrarySource
  const createStore = () => new LibraryStore(Promise.resolve(scopedSource(source)), 'outbox-test', () => connected, ala)
  const store = createStore()
  expect(await store.sync()).toBe(true)
  connected = false
  await store.edit(id, { note: 'Pierwsza wersja', favorite: true })
  await store.edit(id, { note: 'Ostateczna wersja' })
  expect(store.getState().status.kind).toBe('offline')
  expect(store.getState().outbox.size).toBe(1)
  expect(source.write).not.toHaveBeenCalled()

  const reopened = createStore()
  const stopWatching = reopened.watch()
  try {
    await reopened.sync()
    expect(userFor(reopened.getState(), id)).toMatchObject({ note: 'Ostateczna wersja', favorite: true })
    connected = true
    window.dispatchEvent(new Event('online'))
    await vi.waitFor(() => expect(reopened.getState().status.kind).toBe('synced'))
    expect(reopened.getState().outbox.size).toBe(0)
    expect(source.write).toHaveBeenCalledExactlyOnceWith(userPath(ala, id), expect.objectContaining({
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
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('unused'),
  } satisfies LibrarySource
  const createStore = () => new LibraryStore(Promise.resolve(scopedSource(source)), 'cache-test', () => connected, ala)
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
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('saved'),
  } satisfies LibrarySource
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'inflight-edit', () => true, ala)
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
  const writes = source.write.mock.calls.length
  await editing
  expect(pending).toBe(0)
  expect(writes).toBe(1)
  expect(source.snapshot).toHaveBeenCalledTimes(2)
  expect(store.getState().status.kind).toBe('synced')
  expect(source.write).toHaveBeenCalledExactlyOnceWith(userPath(ala, id), expect.objectContaining({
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
    files.set('recipes/' + id + '.json', encode({ id, source: { capturedAt: new Date(index * 1000).toISOString() }, image: { path, mime: 'image/webp' } }))
    files.set('profiles/ala/user/' + id + '.json', encode({ id }))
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
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('unused'),
  } satisfies LibrarySource
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'pool-test', () => true, ala)
  const syncing = store.sync()
  let imagePublications = 0
  let previousImages = store.getState().catalogue?.images
  const unsubscribe = store.subscribe(() => {
    const images = store.getState().catalogue?.images
    if (images !== previousImages && images && Object.keys(images).length) imagePublications += 1
    previousImages = images
  })
  for (let finished = 0; finished < files.size; finished++) {
    await vi.waitFor(() => expect(pending.length).toBeGreaterThan(0), { interval: 5 })
    pending.shift()!()
  }
  expect(await syncing).toBe(true)
  unsubscribe()
  expect(max).toBe(6)
  expect(source.readBlob).toHaveBeenCalledTimes(24)
  expect(store.getState().catalogue?.recipes).toHaveLength(8)
  expect(Object.keys(store.getState().catalogue!.users.get(ala) ?? {})).toHaveLength(8)
  expect(Object.keys(store.getState().catalogue!.images)).toHaveLength(8)
  expect(imagePublications).toBeLessThan(8)
})

it('udostępnia tytuły i obrazy z pamięci, gdy reszta obrazów jeszcze się pobiera', async () => {
  const cachePath = 'images/cache.webp'
  const newerPath = 'images/newer.webp'
  const duplicatePath = 'images/duplicate.webp'
  const olderPath = 'images/older.webp'
  const recipes = {
    cache: { title: 'Z pamięci', source: { capturedAt: '2026-11-10T12:00:00Z' }, image: { path: cachePath, mime: 'image/webp' } },
    newer: { title: 'Nowszy', source: { capturedAt: '2026-11-20T12:00:00Z' }, image: { path: newerPath, mime: 'image/webp' } },
    duplicate: { title: 'To samo zdjęcie', source: { capturedAt: '2026-11-15T12:00:00Z' }, image: { path: duplicatePath, mime: 'image/webp' } },
    older: { title: 'Starszy', source: { capturedAt: '2026-11-01T12:00:00Z' }, image: { path: olderPath, mime: 'image/webp' } },
  }
  const files = { 'recipes/cache.json': 'titles:cache', [cachePath]: 'photos:cache' }
  let snapshot: Record<string, string> = files
  let releaseNewer = () => {}
  let releaseOlder = () => {}
  const newer = new Promise<void>((resolve) => { releaseNewer = resolve })
  const older = new Promise<void>((resolve) => { releaseOlder = resolve })
  const source = {
    snapshot: async () => snapshot,
    readBlob: vi.fn(async (sha: string) => {
      if (sha === 'photos:newer') await newer
      if (sha === 'photos:older') await older
      const recipe = Object.entries(recipes).find(([key]) => sha === 'titles:' + key)?.[1]
      if (recipe) {
        return new TextEncoder().encode(JSON.stringify(recipe))
      }
      return new Uint8Array([1])
    }),
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('unused'),
  } satisfies LibrarySource
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'progressive-test', () => true, ala)
  expect(await store.sync()).toBe(true)
  source.readBlob.mockClear()
  snapshot = {
    ...files, 'recipes/older.json': 'titles:older', 'recipes/newer.json': 'titles:newer', 'recipes/duplicate.json': 'titles:duplicate',
    [olderPath]: 'photos:older', [newerPath]: 'photos:newer', [duplicatePath]: 'photos:newer',
  }
  const syncing = store.sync()
  try {
    await vi.waitFor(() => expect(source.readBlob).toHaveBeenCalledWith('photos:older'))
    expect(source.readBlob.mock.calls.flat().filter((sha) => sha.startsWith('photos:'))).toEqual(['photos:newer', 'photos:older'])
    expect(store.getState().catalogue?.recipes.map(({ title }) => title)).toEqual(['Z pamięci', 'Starszy', 'Nowszy', 'To samo zdjęcie'])
    expect(Object.keys(store.getState().catalogue?.images ?? {})).toEqual([cachePath])
    releaseNewer()
    await vi.waitFor(() => expect(store.getState().catalogue?.images[newerPath]).toBeInstanceOf(Blob))
    expect(store.getState().catalogue?.images[duplicatePath]).toBe(store.getState().catalogue?.images[newerPath])
    expect(store.getState().catalogue?.images[olderPath]).toBeUndefined()
  } finally {
    releaseNewer()
    releaseOlder()
    expect(await syncing).toBe(true)
  }
  expect(store.getState().catalogue?.images[olderPath]).toBeInstanceOf(Blob)
})

const stamp = '2026-11-20T12:00:00Z'
const list = (id: typeof ownList | typeof otherList, title: string) => ({
  schema: 1, id, title, recipeIds: [], createdAt: stamp, updatedAt: stamp,
})
function profileSource(prefix = 'sha:') {
  const files = {
    [userPath(ala, id)]: { schema: 1, id, note: 'Dane administratora', favorite: true },
    [userPath(olek, id)]: { schema: 1, id, note: 'Dane użytkownika', favorite: false },
    [listPath(ala, ownList)]: list(ownList, 'Lista administratora'),
    [listPath(olek, otherList)]: list(otherList, 'Lista użytkownika'),
  }
  const snapshot = Object.fromEntries(Object.keys(files).map((path) => [path, prefix + path]))
  return {
    snapshot: async () => ({ ...snapshot }),
    readBlob: vi.fn(async (sha: string) => encode(files[sha.slice(prefix.length)])),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('written'),
    delete: vi.fn<LibrarySource['delete']>().mockImplementation(async (path) => { delete snapshot[path] }),
  } satisfies LibrarySource
}

it('trwale kolejkuje usunięcie listy offline i przekazuje aktualny SHA przy synchronizacji', async () => {
  const source = profileSource()
  let connected = true
  const open = () => new LibraryStore(Promise.resolve(scopedSource(source)), 'profile-delete', () => connected, ala)
  const store = open()
  const path = listPath(ala, ownList)
  await store.sync()
  connected = false
  await store.setListRecipe(ala, ownList, id, true)
  await store.deleteList(ala, ownList)
  expect(listsFor(store.getState())).toEqual([])
  expect([...store.getState().outbox]).toEqual([[path, { kind: 'delete' }]])
  const reopened = open()
  await reopened.sync()
  expect(listsFor(reopened.getState())).toEqual([])
  connected = true
  expect(await reopened.sync()).toBe(true)
  expect(source.delete).toHaveBeenCalledExactlyOnceWith(path, 'sha:' + path)
  expect(source.write).not.toHaveBeenCalled()
  expect(reopened.getState().outbox.size).toBe(0)
  expect(reopened.getState().catalogue?.snapshot).not.toHaveProperty(path)
})

it('czyta i zachowuje w migawce wyłącznie własne pliki użytkownika', async () => {
  const source = profileSource('member:')
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'profile-member', () => true, olek)
  await store.sync()
  expect(source.readBlob.mock.calls.flat().sort()).toEqual([
    'member:' + listPath(olek, otherList), 'member:' + userPath(olek, id),
  ].sort())
  expect(Object.keys(store.getState().catalogue?.snapshot ?? {}).sort()).toEqual([
    'profiles.json', listPath(olek, otherList), userPath(olek, id),
  ].sort())
  store.view(ala)
  expect(visibleProfiles(store.getState()).map((p) => p.id)).toEqual([olek])
  expect(viewingProfile(store.getState())?.id).toBe(olek)
  expect(userFor(store.getState(), id).note).toBe('Dane użytkownika')
  expect(userFor(store.getState(), id, ala).note).toBe('')
  expect(listsFor(store.getState(), ala)).toEqual([])
  expect(listsFor(store.getState()).map((entry) => entry.id)).toEqual([otherList])
})

it('blokuje każdą edycję w podglądzie i chroni cudze listy również we własnym profilu', async () => {
  const source = profileSource()
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'profile-admin', () => true, ala)
  await store.sync()
  await store.deleteList(olek, otherList)
  await store.setListRecipe(olek, otherList, id, true)
  expect(await store.saveList(olek, { title: 'Nowa' })).toHaveProperty('error')
  store.view(olek)
  expect(viewingProfile(store.getState())?.id).toBe(olek)
  expect(userFor(store.getState(), id).note).toBe('Dane użytkownika')
  await store.edit(id, { favorite: true })
  await store.edit(id, { rating: 4 })
  await store.edit(id, { note: 'Zmiana' })
  await store.edit(id, { cookedOn: ['2026-11-20'] })
  for (const [profile, listId] of [[ala, ownList], [olek, otherList]] as const) {
    expect(await store.saveList(profile, { title: 'Nowa', recipeIds: [id] })).toHaveProperty('error')
    expect(await store.saveList(profile, { id: listId, title: 'Zmiana' })).toHaveProperty('error')
    await store.setListRecipe(profile, listId, id, true)
    await store.setListRecipe(profile, listId, id, false)
    await store.deleteList(profile, listId)
  }
  expect(source.write).not.toHaveBeenCalled()
  expect(source.delete).not.toHaveBeenCalled()
  expect(store.getState().outbox.size).toBe(0)
  expect(listsFor(store.getState()).map((entry) => entry.title)).toEqual(['Lista użytkownika'])
  const blockPendingEdit = store.edit(id, { note: 'Zmiana podczas przełączenia' })
  store.view(null)
  await blockPendingEdit
  expect(userFor(store.getState(), id).note).toBe('Dane administratora')
  await store.edit(id, { note: 'Mój zapis' })
  expect(source.write).toHaveBeenCalledExactlyOnceWith(userPath(ala, id), expect.objectContaining({ note: 'Mój zapis' }), 'sha:' + userPath(ala, id))
})

it('zachowuje niewysłane zmiany dla obu profili po wyczyszczeniu pamięci podręcznej', async () => {
  const source = profileSource('reset:')
  let online = true
  const open = (profile: typeof ala) => new LibraryStore(Promise.resolve(scopedSource(source)), 'reset-' + profile, () => online, profile)
  const admin = open(ala)
  const member = open(olek)
  await admin.sync()
  await member.sync()
  online = false
  await admin.edit(id, { note: 'Offline administrator' })
  await member.edit(id, { note: 'Offline użytkownik' })
  await member.reset(true)
  expect(member.getState().outbox.size).toBe(1)
  online = true
  expect(await open(ala).sync()).toBe(true)
  expect(await open(olek).sync()).toBe(true)
  expect(source.write.mock.calls.map(([path, data]) => [path, 'note' in data && data.note])).toEqual([
    [userPath(ala, id), 'Offline administrator'],
    [userPath(olek, id), 'Offline użytkownik'],
  ])
})
