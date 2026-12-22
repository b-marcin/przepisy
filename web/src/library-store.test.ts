// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { set } from 'idb-keyval'
import { expect, it, vi } from 'vitest'
import type { ProfilesFile, RecipeId } from '../../shared/recipe'
import { deviceProfile, listsFor, profilesFor, recipePhoto, userFor, visibleProfiles, viewingProfile } from './library-state'
import { LibraryStore } from './library-store'
import { database } from './library-cache'
import { applyProfileChanges, assertRetains, isListId, isProfileId, listPath, profileFile, userPath } from './profiles'
import { GitHubSource, HttpError, type LibrarySource } from './source'

import fixture from '../../fixtures/data/recipes/r900001.json?raw'
const id = 'r1' as RecipeId
const recipeRecord = { ...JSON.parse(fixture), id }
const userRecord = { schema: 1, id, note: '', favorite: false, rating: null, cookedOn: [], updatedAt: '2026-11-20T12:00:00Z' }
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
const config: ProfilesFile = { schema: 1, profiles: [{ id: ala, name: 'Ala', role: 'admin' }, { id: olek, name: 'Olek', role: 'member' }] }
const profileSnapshot = { 'profiles.json': 'test-config' }

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

it.each([409, 422])('keeps a remote note when retrying a favourite after %i', async status => {
  const path = userPath(ala, id)
  const write = vi.fn<LibrarySource['write']>().mockRejectedValueOnce(new HttpError(status)).mockResolvedValue('saved')
  const source = scopedSource({
    snapshot: async () => ({ files: { [path]: write.mock.calls.length ? 'later-note' : 'earlier-note' } }),
    readBlob: async sha => encode({ ...userRecord, note: sha }),
    write, delete: async () => {},
  })
  const store = new LibraryStore(Promise.resolve(source), 'rebase-' + status, () => true, ala)
  await store.sync()
  await store.edit(id, { favorite: true })
  expect(await store.sync()).toBe(true)
  expect(write).toHaveBeenCalledTimes(2)
  expect(write).toHaveBeenLastCalledWith(path, expect.objectContaining({ note: 'later-note', favorite: true }), 'later-note')
  expect(userFor(store.getState(), id)).toMatchObject({ favorite: true, note: 'later-note' })
})

it('retains offline edits from two open tabs and only sends them once', async () => {
  const { source } = profileRepository('two-tabs')
  let online = true
  const open = () => new LibraryStore(Promise.resolve(source), 'two-tabs', () => online, ala)
  const a = open(), b = open()
  await Promise.all([a.sync(), b.sync()])
  online = false
  const second = 'r2' as RecipeId
  await Promise.all([a.edit(id, { note: 'One' }), b.edit(second, { note: 'Two' })])
  const reopened = open()
  await reopened.sync()
  expect(userFor(reopened.getState(), id).note).toBe('One')
  expect(userFor(reopened.getState(), second).note).toBe('Two')
  online = true
  await reopened.sync()
  await b.sync()
  expect(source.write.mock.calls.map(([path]) => path).sort()).toEqual([userPath(ala, id), userPath(ala, second)])
})

it('keeps new edits when another tab acknowledges an older write', async () => {
  const { source } = profileRepository('two-tabs-ack')
  let online = true
  const open = () => new LibraryStore(Promise.resolve(source), 'two-tabs-ack', () => online, ala)
  const a = open(), b = open()
  await Promise.all([a.sync(), b.sync()])
  const pending = deferred<string>()
  source.write.mockImplementationOnce(() => pending.promise)
  await a.edit(id, { note: 'One' })
  await vi.waitFor(() => expect(source.write).toHaveBeenCalledTimes(1))
  online = false
  await b.edit(id, { note: 'Two' })
  pending.resolve('two-tabs-ack:first')
  await a.sync()
  const reopened = open()
  await reopened.sync()
  expect(userFor(reopened.getState(), id).note).toBe('Two')
})

it('does not send a held write after a quick reconnect or after stopping the store', async () => {
  const repo = profileRepository('same-store')
  let online = true
  const store = new LibraryStore(Promise.resolve(repo.source), 'same-store', () => online, olek)
  await store.sync()
  online = false
  await store.edit(id, { note: 'Held' })
  repo.replaceProfiles(applyProfileChanges(config, [{ kind: 'archive', id: olek, archived: true }]))
  online = true
  await store.sync()
  expect(repo.source.write).not.toHaveBeenCalled()
  expect(store.getState().outbox.size).toBe(1)
  repo.replaceProfiles(config)
  const next = new LibraryStore(Promise.resolve(repo.source), 'same-store', () => online, olek)
  const snapshot = repo.source.snapshot
  const wait = deferred<void>()
  const spy = vi.spyOn(repo.source, 'snapshot').mockImplementationOnce(async () => { await wait.promise; return snapshot() })
  const stop = next.watch()
  const syncing = next.sync()
  await vi.waitFor(() => expect(spy).toHaveBeenCalled())
  stop()
  wait.resolve()
  await syncing
  expect(repo.source.write).not.toHaveBeenCalled()
})

it('allows a conflicting rename to be corrected without resending the independent note', async () => {
  const repo = profileRepository('correct-rename')
  let online = true
  const store = new LibraryStore(Promise.resolve(repo.source), 'correct-rename', () => online, ala)
  await store.sync()
  online = false
  store.renameProfile(olek, 'Jan')
  await store.edit(id, { note: 'Independent' })
  repo.replaceProfiles(applyProfileChanges(config, [{ kind: 'add', id: profileId('jan'), name: 'Jan' }]))
  online = true
  expect(await store.sync()).toBe(false)
  expect(store.getState().profileConflict).toBeTruthy()
  expect(repo.source.write).toHaveBeenCalledOnce()
  expect(store.renameProfile(olek, 'Janek')).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(store.getState().profileConflict).toBeUndefined()
  expect(repo.remote.profiles.find(person => person.id === olek)?.name).toBe('Janek')
  expect(repo.source.write).toHaveBeenCalledOnce()
})

it('holds colliding profile edits without blocking independent writes', async () => {
  const repo = profileRepository('profile-collision')
  let online = true
  const store = new LibraryStore(Promise.resolve(repo.source), 'profile-collision', () => online, ala)
  await store.sync()
  online = false
  store.addProfile('Jan')
  const jan = profilesFor(store.getState())!.at(-1)!.id
  store.renameProfile(jan, 'Janek')
  store.setProfileArchived(jan, true)
  await store.edit(id, { note: 'Independent' })
  const remote = { id: jan, name: 'Janusz', role: 'member' as const }
  repo.replaceProfiles({ schema: 1, profiles: [...config.profiles, remote] })
  online = true
  expect(await store.sync()).toBe(false)
  expect(repo.remote.profiles.at(-1)).toEqual(remote)
  expect(store.getState().profileConflict).toBeTruthy()
  expect(repo.source.write).toHaveBeenCalledOnce()
  await store.discardProfileConflict()
  expect(await store.sync()).toBe(true)
  expect(store.getState().outbox.size).toBe(0)
})

type FixtureSource = Omit<LibrarySource, 'readTexts' | 'updateProfiles'>
const unexpectedProfileWrite = async () => { throw new Error('Unexpected profiles write') }

function scopedSource(source: FixtureSource): LibrarySource {
  return {
    ...source,
    updateProfiles: unexpectedProfileWrite,
    snapshot: async () => {
      const tree = await source.snapshot()
      return { ...tree, files: { ...tree.files, ...profileSnapshot } }
    },
    readTexts: async (shas) => new Map(await Promise.all(shas.map(async (sha): Promise<[string, string]> => [
      sha, new TextDecoder().decode(sha === 'test-config' ? encode(config) : await source.readBlob(sha)),
    ]))),
  }
}

it('utrzymuje najnowszą zmianę w outboxie po przeładowaniu i wysyła ją po odzyskaniu połączenia', async () => {
  let connected = true
  const source = {
    snapshot: vi.fn(async () => ({ files: {} })),
    readBlob: vi.fn(async () => new Uint8Array()),
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('saved'),
  } satisfies FixtureSource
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
    snapshot: vi.fn(async () => ({ files: { 'recipes/r1.json': 'immutable-recipe' } })),
    readBlob: vi.fn(async () => new TextEncoder().encode(JSON.stringify({ ...recipeRecord, title: 'Żurek' }))),
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('unused'),
  } satisfies FixtureSource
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

it('caches shared categories offline and replaces them when the snapshot SHA changes', async () => {
  let online = true
  const soup = 'VrkNavCategory-RPF-002'
  const bread = 'VrkNavCategory-RPF-014'
  const files = { 'recipes/r1.json': 'category-test-recipe', 'categories.json': 'category-test-soup' }
  const blobs = new Map([
    ['category-test-recipe', encode({ ...recipeRecord, title: 'Przepis' })],
    ['category-test-soup', encode({ schema: 1, recipes: { [id]: [soup] } })],
    ['category-test-bread', encode({ schema: 1, recipes: { [id]: [bread] } })],
    ['category-test-invalid', new TextEncoder().encode('{ "schema": 1,')],
  ])
  const source = {
    snapshot: async () => ({ files: { ...files } }),
    readBlob: vi.fn(async (sha: string) => {
      const blob = blobs.get(sha)
      if (!blob) throw new Error('Unknown fixture SHA')
      return blob
    }),
    delete: vi.fn<LibrarySource['delete']>(),
    write: vi.fn<LibrarySource['write']>(),
  } satisfies FixtureSource
  const createStore = () => new LibraryStore(Promise.resolve(scopedSource(source)), 'category-cache', () => online, ala)

  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(0)
    expect(await createStore().sync()).toBe(true)
    online = false
    const store = createStore()
    expect(await store.sync()).toBe(false)
    store.view(olek)
    expect(viewingProfile(store.getState())?.id).toBe(olek)
    expect(store.getState().catalogue?.categories?.get(id)).toEqual([soup])
    expect(source.readBlob).toHaveBeenCalledTimes(2)

    online = true
    files['categories.json'] = 'category-test-bread'
    expect(await store.sync()).toBe(true)
    expect(store.getState().catalogue?.categories?.get(id)).toEqual([bread])
    expect(source.readBlob).toHaveBeenCalledTimes(3)
    expect(source.readBlob).toHaveBeenLastCalledWith('category-test-bread')

    vi.setSystemTime(30_000)
    files['categories.json'] = 'category-test-invalid'
    expect(await store.sync()).toBe(true)
    expect(store.getState().catalogue?.categories).toBeNull()
    expect(store.getState().catalogue?.recipes).toHaveLength(1)
  } finally {
    vi.useRealTimers()
  }
})

it('ponawia synchronizację po edycji rozpoczętej już po opróżnieniu outboxa', async () => {
  const source = {
    snapshot: vi.fn(async () => ({ files: {} })),
    readBlob: vi.fn(async () => new Uint8Array()),
    delete: vi.fn<LibrarySource['delete']>().mockResolvedValue(undefined),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('saved'),
  } satisfies FixtureSource
  const store = new LibraryStore(Promise.resolve(scopedSource(source)), 'inflight-edit', () => true, ala)
  const editing = new Promise<boolean>((resolve) => {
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
  expect(await store.sync()).toBe(true)
  expect(userFor(store.getState(), id).note).toBe('w trakcie')
  expect(source.snapshot).toHaveBeenCalledTimes(2)
  expect(store.getState().status.kind).toBe('synced')
  expect(source.write).toHaveBeenCalledExactlyOnceWith(userPath(ala, id), expect.objectContaining({
    note: 'w trakcie', favorite: true,
  }), undefined)
})

it('can retry after a transient failure reading the saved library', async () => {
  const { source } = profileRepository('retry-cache-read')
  const store = new LibraryStore(Promise.resolve(source), 'retry-cache-read', () => true, ala)
  const read = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(() => {
    throw new DOMException('Storage temporarily unavailable', 'UnknownError')
  })
  try {
    expect(await store.sync()).toBe(false)
    expect(await store.sync()).toBe(true)
    expect(deviceProfile(store.getState())?.id).toBe(ala)
  } finally {
    read.mockRestore()
  }
})

it('throttles successful tree polls and retries a failed poll immediately', async () => {
  const tree = { files: {}, etag: '"throttle"' }
  const source = {
    snapshot: vi.fn<LibrarySource['snapshot']>()
      .mockResolvedValueOnce(tree)
      .mockRejectedValueOnce(new Error('Tree unavailable'))
      .mockResolvedValueOnce(tree),
    readTexts: vi.fn<LibrarySource['readTexts']>(),
    readBlob: vi.fn<LibrarySource['readBlob']>(),
    write: vi.fn<LibrarySource['write']>(),
    delete: vi.fn<LibrarySource['delete']>(),
    updateProfiles: unexpectedProfileWrite,
  } satisfies LibrarySource
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
  try {
    const store = new LibraryStore(Promise.resolve(source), 'tree-throttle', () => true)
    expect(await store.sync()).toBe(true)
    vi.setSystemTime(29_999)
    expect(await store.sync()).toBe(true)
    expect(source.snapshot.mock.calls).toEqual([[undefined]])
    vi.setSystemTime(30_000)
    expect(await store.sync()).toBe(false)
    expect(await store.sync()).toBe(true)
    expect(source.snapshot.mock.calls).toEqual([[undefined], [tree], [tree]])
  } finally {
    vi.useRealTimers()
  }
})

it('loads requested photos only, deduplicates SHA, cancels queued work and publishes batches', async () => {
  const images = Array.from({ length: 10 }, (_, index) => ({
    path: 'images/' + index + '.webp', mime: 'image/webp' as const, width: 1, height: 1,
  }))
  const shas = images.map((_, index) => 'pool-photo:' + (index === 7 ? 0 : index))
  const snapshot = Object.fromEntries(images.flatMap(({ path }, index) => [
    ['recipes/r' + index + '.json', 'pool-recipe:' + index], [path, shas[index]],
  ]))
  const loaded = [...shas.slice(0, 6), shas[8]].sort()
  const pending: (() => void)[] = []
  const source = {
    snapshot: async () => ({ files: snapshot }),
    readTexts: async (keys: string[]) => new Map(keys.map((sha) => [
      sha, JSON.stringify({ ...recipeRecord, id: 'r' + sha.split(':')[1], image: images[Number(sha.split(':')[1])] }),
    ])),
    readBlob: vi.fn(async (_sha: string) => {
      await new Promise<void>((resolve) => { pending.push(resolve) })
      return new Uint8Array([1])
    }),
    write: async () => 'unused',
    delete: async () => {},
    updateProfiles: unexpectedProfileWrite,
  } satisfies LibrarySource
  const open = () => new LibraryStore(Promise.resolve(source), 'photo-pool-v2', () => true)
  const store = open()
  expect(await store.sync()).toBe(true)
  expect(source.readBlob).not.toHaveBeenCalled()

  let publications = 0
  const unsubscribe = store.subscribe(() => { publications += 1 })
  const interests = images.slice(0, 9).map((image) => store.requestPhoto(image))
  await vi.waitFor(() => expect(source.readBlob).toHaveBeenCalledTimes(6))
  interests[6]()
  pending.splice(0).forEach((release) => release())
  await vi.waitFor(() => expect(source.readBlob).toHaveBeenCalledTimes(7))
  expect(source.readBlob.mock.calls.flat()).toEqual([...shas.slice(0, 6), shas[8]])
  pending.splice(0).forEach((release) => release())
  await vi.waitFor(() => expect([...store.getState().photos.keys()].sort()).toEqual(loaded))
  expect(publications).toBeLessThan(8)
  const photoOf = (index: number) => recipePhoto(store.getState(), store.getState().catalogue!.recipes.find(({ image }) => image?.path === images[index].path)!)
  expect(photoOf(0)?.blob).toBeInstanceOf(Blob)
  expect(photoOf(7)).toEqual(photoOf(0))
  unsubscribe()
  interests.forEach((cancel) => cancel())

  const reopened = open()
  expect(await reopened.sync()).toBe(true)
  expect([...reopened.getState().photos.keys()].sort()).toEqual(loaded)
  expect(source.readBlob).toHaveBeenCalledTimes(7)
})

it('retains the cached catalogue and outbox on a REST 403 and retries after reset', async () => {
  const path = userPath(ala, id)
  const tree = [
    { type: 'blob', path: 'profiles.json', sha: 'rate-config' },
    { type: 'blob', path: 'recipes/r1.json', sha: 'rate-recipe' },
  ]
  const now = Date.now()
  const until = (Math.floor(now / 1000) + 60) * 1000
  const texts = {
    b0: { oid: 'rate-config', text: JSON.stringify(config) },
    b1: { oid: 'rate-recipe', text: JSON.stringify({ ...recipeRecord, title: 'Cached recipe' }) },
  }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tree }, { headers: { etag: '"rate-tree"' } }))
    .mockResolvedValueOnce(Response.json({ data: { repository: texts } }))
    .mockResolvedValueOnce(Response.json({ message: 'API rate limit exceeded' }, { status: 403, headers: {
      'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(until / 1000),
    } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ content: { sha: 'rate-saved' } }))
  vi.stubGlobal('fetch', fetch)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(now)
  const open = () => new LibraryStore(Promise.resolve(new GitHubSource({ token: 'token', repo: 'owner/repo' })), 'rate-retry', () => true, ala)
  let stop = () => {}
  try {
    expect(await open().sync()).toBe(true)
    const store = open()
    stop = store.watch()
    expect(await store.sync()).toBe(false)
    expect(store.getState().catalogue?.recipes[0].title).toBe('Cached recipe')
    expect(store.getState().status).toEqual({ kind: 'rateLimited', until })
    expect(fetch.mock.calls[2][1].headers.get('if-none-match')).toBe('"rate-tree"')
    await store.edit(id, { note: 'Pending' })
    expect(store.getState().outbox.has(path)).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(until + 2999 - now)
    expect(fetch).toHaveBeenCalledTimes(3)
    const synced = new Promise<void>((resolve) => {
      const unsubscribe = store.subscribe(() => {
        if (store.getState().status.kind === 'synced') { unsubscribe(); resolve() }
      })
    })
    await vi.advanceTimersByTimeAsync(1)
    await synced
    expect(store.getState().outbox.size).toBe(0)
    expect(userFor(store.getState(), id).note).toBe('Pending')
    expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.endsWith('/contents/' + path))).toHaveLength(1)
  } finally {
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('publishes authError on a REST 401', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({}, { status: 401 })))
  try {
    const store = new LibraryStore(Promise.resolve(new GitHubSource({ token: 'bad', repo: 'owner/repo' })), 'rate-auth', () => true)
    expect(await store.sync()).toBe(false)
    expect(store.getState().status.kind).toBe('authError')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('reserves the REST budget for writes and resumes queued photos after reset', async () => {
  const now = Date.now()
  const until = (Math.floor(now / 1000) + 60) * 1000
  const image = { path: 'images/budget.webp', mime: 'image/webp' as const, width: 1, height: 1 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tree: [
      { path: 'profiles.json', type: 'blob', sha: 'budget-config' },
      { path: 'recipes/r1.json', type: 'blob', sha: 'budget-recipe' },
      { path: image.path, type: 'blob', sha: 'budget-photo' },
    ] }, { headers: { etag: '"budget"', 'x-ratelimit-remaining': '299', 'x-ratelimit-reset': String(until / 1000) } }))
    .mockResolvedValueOnce(Response.json({ data: { repository: {
      b0: { oid: 'budget-config', text: JSON.stringify(config) },
      b1: { oid: 'budget-recipe', text: JSON.stringify({ ...recipeRecord, image }) },
    } } }, { headers: { 'x-ratelimit-remaining': '4999', 'x-ratelimit-reset': String(until / 1000 + 5) } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ content: { sha: 'budget-write' } }))
    .mockResolvedValueOnce(Response.json({ content: 'AQ==' }))
  vi.stubGlobal('fetch', fetch)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(now)
  const store = new LibraryStore(Promise.resolve(new GitHubSource({ token: 'token', repo: 'owner/repo' })), 'budget-photos', () => true, ala)
  const stop = store.watch()
  const cancel = store.requestPhoto(image)
  try {
    expect(await store.sync()).toBe(true)
    await store.edit(id, { favorite: true })
    await store.sync()
    expect(store.getState().outbox.size).toBe(0)
    expect(fetch.mock.calls[2][1].headers.get('if-none-match')).toBe('"budget"')
    expect(fetch.mock.calls[3][1].method).toBe('PUT')
    expect(store.getState().photos.size).toBe(0)
    await vi.advanceTimersByTimeAsync(until + 2999 - now)
    expect(fetch).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetch).toHaveBeenCalledTimes(5)
    expect(fetch.mock.calls[4][0]).toMatch(/\/git\/blobs\/budget-photo$/)
    expect(store.getState().status.kind).toBe('synced')
  } finally {
    cancel()
    stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('reuses a restored tree on 304 when switching from a member to an admin', async () => {
  const adminPath = userPath(ala, id)
  const memberPath = userPath(olek, id)
  const tree = [
    { path: 'profiles.json', type: 'blob', sha: 'switch-config' },
    { path: adminPath, type: 'blob', sha: 'switch-ala' },
    { path: memberPath, type: 'blob', sha: 'switch-olek' },
  ]
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ tree }, { headers: { etag: '"switch"' } }))
    .mockResolvedValueOnce(Response.json({ data: { repository: {
      b0: { oid: 'switch-config', text: JSON.stringify(config) },
    } } }))
    .mockResolvedValueOnce(Response.json({ data: { repository: {
      b0: { oid: 'switch-olek', text: JSON.stringify({ ...userRecord, note: 'Member' }) },
    } } }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(Response.json({ tree }, { headers: { etag: '"switch"' } }))
    .mockResolvedValueOnce(Response.json({ data: { repository: {
      b0: { oid: 'switch-ala', text: JSON.stringify({ ...userRecord, note: 'Admin' }) },
    } } }))
  vi.stubGlobal('fetch', fetch)
  const source = () => Promise.resolve(new GitHubSource({ token: 'token', repo: 'owner/repo' }))
  const member = (connection: Promise<LibrarySource>) => new LibraryStore(connection, 'switch-member', () => true, olek)
  try {
    expect(await member(source()).sync()).toBe(true)
    const reopenedSource = source()
    const reopened = member(reopenedSource)
    expect(await reopened.sync()).toBe(true)
    expect(reopened.getState().catalogue?.snapshot).not.toHaveProperty(adminPath)
    expect(fetch.mock.calls[3][1].headers.get('if-none-match')).toBe('"switch"')
    const admin = new LibraryStore(reopenedSource, 'switch-admin', () => true, ala)
    expect(await admin.sync()).toBe(true)
    expect(userFor(admin.getState(), id).note).toBe('Admin')
    expect(userFor(admin.getState(), id, olek).note).toBe('Member')
    expect(fetch.mock.calls[4][1].headers.has('if-none-match')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(6)
  } finally {
    vi.unstubAllGlobals()
  }
})

it('fetches 250 uncached recipes in three queries with at most two in flight', async () => {
  const tree = Array.from({ length: 252 }, (_, index) => ({
    type: 'blob', path: 'recipes/r' + index + '.json', sha: 'batch-recipe-' + index,
  }))
  const endpoint = 'https://api.github.com/graphql'
  let visibleTree = tree.slice(0, 2)
  let active = 0
  let max = 0
  const batches: string[][] = []
  const pending: (() => void)[] = []
  let hold = false
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/git/trees/HEAD?recursive=1')) return Response.json({ tree: visibleTree })
    expect(url).toBe(endpoint)
    expect(init.method).toBe('POST')
    const { query, variables } = JSON.parse(String(init.body))
    expect(variables).toEqual({ owner: 'owner', name: 'recipes' })
    const entries = [...String(query).matchAll(/(b\d+): object\(oid: "([^"]+)"\)/g)]
    batches.push(entries.map(([, , sha]) => sha))
    active += 1
    max = Math.max(max, active)
    if (hold) await new Promise<void>((resolve) => { pending.push(resolve) })
    active -= 1
    return Response.json({ data: { repository: Object.fromEntries(entries.map(([, alias, oid]) => [
      alias, { oid, text: JSON.stringify({ ...recipeRecord, id: 'r' + oid.split('-').at(-1), title: oid }) },
    ])) } })
  })
  vi.stubGlobal('fetch', fetch)
  const open = () => new LibraryStore(Promise.resolve(new GitHubSource({ token: 'token', repo: 'owner/recipes' })), 'graphql-batch', () => true)
  try {
    expect(await open().sync()).toBe(true)
    visibleTree = tree
    batches.length = 0
    hold = true
    const store = open()
    const syncing = store.sync()
    await vi.waitFor(() => expect(pending).toHaveLength(2))
    expect(batches).toHaveLength(2)
    pending.shift()?.()
    await vi.waitFor(() => expect(batches).toHaveLength(3))
    pending.splice(0).forEach((release) => release())
    expect(await syncing).toBe(true)
    expect(max).toBe(2)
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 50])
    expect(batches.flat()).toEqual(tree.slice(2).map(({ sha }) => sha))
    expect(store.getState().catalogue?.recipes).toHaveLength(252)
  } finally {
    pending.splice(0).forEach((release) => release())
    vi.unstubAllGlobals()
  }
})

const stamp = '2026-11-20T12:00:00Z'
const list = (id: typeof ownList | typeof otherList, title: string) => ({
  schema: 1, id, title, recipeIds: [], createdAt: stamp, updatedAt: stamp,
})
function profileSource(prefix = 'sha:') {
  const files = {
    [userPath(ala, id)]: { ...userRecord, note: 'Dane administratora', favorite: true },
    [userPath(olek, id)]: { ...userRecord, note: 'Dane użytkownika', favorite: false },
    [listPath(ala, ownList)]: list(ownList, 'Lista administratora'),
    [listPath(olek, otherList)]: list(otherList, 'Lista użytkownika'),
  }
  const snapshot = Object.fromEntries(Object.keys(files).map((path) => [path, prefix + path]))
  return {
    snapshot: async () => ({ files: { ...snapshot } }),
    readBlob: vi.fn(async (sha: string) => encode(files[sha.slice(prefix.length)])),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue('written'),
    delete: vi.fn<LibrarySource['delete']>().mockImplementation(async (path) => { delete snapshot[path] }),
  } satisfies FixtureSource
}

function profileRepository(namespace: string) {
  let remote = structuredClone(config)
  let revision = 0
  const path = userPath(olek, id)
  const memberList = listPath(olek, otherList)
  const orphanPath = 'profiles/ewa/lists/leftover.json'
  const sha = () => namespace + ':' + revision
  const replaceProfiles = (file: ProfilesFile) => { remote = file; revision++ }
  const source = {
    snapshot: async () => ({ files: {
      [profileFile]: sha(), [path]: namespace + ':user', [memberList]: namespace + ':list', [orphanPath]: namespace + ':orphan',
    } }),
    readTexts: async (shas: string[]) => {
      const blobs = new Map<string, unknown>([
        [sha(), remote], [namespace + ':user', { ...userRecord, note: 'Dane użytkownika' }],
        [namespace + ':list', list(otherList, 'Lista użytkownika')],
      ])
      return new Map(shas.map((key) => [key, JSON.stringify(blobs.get(key) ?? null)]))
    },
    readBlob: async () => new Uint8Array(),
    write: vi.fn<LibrarySource['write']>().mockResolvedValue(namespace + ':edited'),
    delete: vi.fn<LibrarySource['delete']>(),
    updateProfiles: vi.fn<LibrarySource['updateProfiles']>().mockImplementation(async (apply) => {
      const next = apply(remote)
      assertRetains(remote, next)
      replaceProfiles(next)
      return { sha: sha(), file: next }
    }),
  } satisfies LibrarySource
  return { source, replaceProfiles, get remote() { return remote } }
}

it('observes a remote revert to the last polled tree after a local write and reload', async () => {
  const repo = profileRepository('reverted-tree')
  const snapshot = repo.source.snapshot
  const source: LibrarySource = { ...repo.source, snapshot: async (previous) => {
    const etag = JSON.stringify(repo.remote)
    return previous?.etag === etag ? previous : { ...await snapshot(), etag }
  } }
  const open = () => new LibraryStore(Promise.resolve(source), 'reverted-tree', () => true, ala)
  const store = open()
  await store.sync()
  expect(store.setProfileArchived(olek, true)).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(visibleProfiles(store.getState()).map(({ id }) => id)).toEqual([ala])

  repo.replaceProfiles(config)
  const reopened = open()
  expect(await reopened.sync()).toBe(true)
  expect(visibleProfiles(reopened.getState()).map(({ id }) => id)).toEqual([ala, olek])
})

it('refreshes trees saved by versions that kept an old ETag after local writes', async () => {
  const namespace = 'legacy-tree-etag'
  const { source } = profileRepository(namespace)
  const original = await source.snapshot()
  await set(namespace, { treeWithCategories: { files: {}, etag: 'original' }, outbox: new Map() }, database)
  const store = new LibraryStore(Promise.resolve({
    ...source, snapshot: async (previous) => previous?.etag === 'original' ? previous : original,
  } satisfies LibrarySource), namespace, () => true, ala)
  expect(await store.sync()).toBe(true)
  expect(deviceProfile(store.getState())?.id).toBe(ala)
})

it('dodaje osobę bez dziedziczenia plików, zmienia imię, ukrywa i przywraca', async () => {
  const repo = profileRepository('manage-flow')
  const { source } = repo
  const store = new LibraryStore(Promise.resolve(source), 'manage-flow', () => true, ala)
  expect(await store.sync()).toBe(true)
  expect(store.setProfileArchived(ala, true)).toHaveProperty('error')
  expect(store.addProfile('  Ewa  ')).toEqual({})
  expect(await store.sync()).toBe(true)
  const ewa = repo.remote.profiles.at(-1)!.id
  expect(ewa).not.toBe('ewa')
  const added = { id: ewa, name: 'Ewa', role: 'member' }
  expect(repo.remote.profiles).toEqual([...config.profiles, added])
  expect(store.renameProfile(ewa, 'Elżbieta')).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(store.setProfileArchived(ewa, true)).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(visibleProfiles(store.getState()).map(({ id }) => id)).toEqual([ala, olek])
  expect(store.addProfile('ELŻBIETA')).toEqual({ error: 'Taka osoba już istnieje.' })
  expect(store.setProfileArchived(ewa, false)).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(store.getState().catalogue?.profiles).toEqual([...config.profiles, { ...added, name: 'Elżbieta' }])
  expect(repo.remote.profiles).toEqual(store.getState().catalogue?.profiles)
  expect(source.updateProfiles).toHaveBeenCalledTimes(4)
  expect(source.write).not.toHaveBeenCalled()
  expect(source.delete).not.toHaveBeenCalled()
})

it('odmawia zmian członkowi i administratorowi w podglądzie', async () => {
  const { source } = profileRepository('manage-denied')
  const member = new LibraryStore(Promise.resolve(source), 'manage-denied-member', () => true, olek)
  const admin = new LibraryStore(Promise.resolve(source), 'manage-denied-admin', () => true, ala)
  await member.sync()
  await admin.sync()
  admin.view(olek)
  for (const store of [member, admin]) {
    const denied = { error: 'Tylko administrator może zarządzać osobami.' }
    expect(store.addProfile('Ewa')).toEqual(denied)
    expect(store.renameProfile(olek, 'Oliwier')).toEqual(denied)
    expect(store.setProfileArchived(olek, true)).toEqual(denied)
    expect(store.getState().outbox.size).toBe(0)
  }
  expect(source.updateProfiles).not.toHaveBeenCalled()
})

it('widzi dane przywróconej osoby także po ponownym uruchomieniu offline', async () => {
  const { source } = profileRepository('manage-restored-cache')
  let online = true
  const open = () => new LibraryStore(Promise.resolve(source), 'manage-restored-cache', () => online, ala)
  const store = open()
  expect(await store.sync()).toBe(true)
  expect(store.setProfileArchived(olek, true)).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(listsFor(store.getState(), olek)).toEqual([])
  expect(store.setProfileArchived(olek, false)).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(listsFor(store.getState(), olek).map(({ id }) => id)).toEqual([otherList])

  online = false
  const reopened = open()
  expect(await reopened.sync()).toBe(false)
  expect(listsFor(reopened.getState(), olek).map(({ id }) => id)).toEqual([otherList])
  expect(userFor(reopened.getState(), id, olek).note).toBe('Dane użytkownika')
})

it('wznawia zmiany administratora z outboxa offline i zachowuje niewidzianą osobę ze zdalnego pliku', async () => {
  const repo = profileRepository('manage-offline')
  let online = true
  const open = () => new LibraryStore(Promise.resolve(repo.source), 'manage-offline', () => online, ala)
  const store = open()
  expect(await store.sync()).toBe(true)
  online = false
  expect(store.addProfile('Jan')).toEqual({})
  const jan = profilesFor(store.getState())!.at(-1)!.id
  expect(store.renameProfile(jan, 'Janek')).toEqual({})
  const added = { id: jan, name: 'Janek', role: 'member' }
  await vi.waitFor(async () => {
    const reopened = open()
    expect(await reopened.sync()).toBe(false)
    expect(profilesFor(reopened.getState())).toEqual([...config.profiles, added])
    expect(reopened.getState().outbox.size).toBe(1)
  })
  expect(repo.source.updateProfiles).not.toHaveBeenCalled()
  const unseen = { id: profileId('iga'), name: 'Iga', role: 'member' } satisfies ProfilesFile['profiles'][number]
  repo.replaceProfiles({ schema: 1, profiles: [...config.profiles, unseen] })
  store.view(olek)
  online = true
  expect(await store.sync()).toBe(false)
  expect(store.getState().status.kind).toBe('pending')
  expect(store.getState().outbox.size).toBe(1)
  expect(repo.source.updateProfiles).not.toHaveBeenCalled()
  store.view(null)
  expect(await store.sync()).toBe(true)
  expect(repo.remote.profiles).toEqual([...config.profiles, unseen, added])
  expect(store.getState().outbox.size).toBe(0)
  online = false
  const cached = open()
  expect(await cached.sync()).toBe(false)
  expect(cached.getState().catalogue?.profiles).toEqual(repo.remote.profiles)
})

it('zachowuje zmiany dopisane podczas zapisu profili i wysyła je dalej', async () => {
  const repo = profileRepository('manage-in-flight')
  const store = new LibraryStore(Promise.resolve(repo.source), 'manage-in-flight', () => true, ala)
  expect(await store.sync()).toBe(true)
  const send = repo.source.updateProfiles.getMockImplementation()
  if (!send) throw new Error('Missing fixture implementation')
  let release = () => {}
  const pending = new Promise<void>((resolve) => { release = resolve })
  repo.source.updateProfiles.mockImplementationOnce(async (apply) => {
    await pending
    return send(apply)
  })
  expect(store.addProfile('Jan')).toEqual({})
  await vi.waitFor(() => expect(repo.source.updateProfiles).toHaveBeenCalledTimes(1))
  const jan = profilesFor(store.getState())!.at(-1)!.id
  expect(store.renameProfile(jan, 'Janek')).toEqual({})
  release()
  expect(await store.sync()).toBe(true)
  expect(repo.source.updateProfiles).toHaveBeenCalledTimes(2)
  expect(repo.remote.profiles).toEqual([...config.profiles, { id: jan, name: 'Janek', role: 'member' }])
  expect(store.getState().outbox.size).toBe(0)
})

it('sends only outstanding profile changes after a concurrent edit', async () => {
  const repo = profileRepository('acknowledged-rename')
  const store = new LibraryStore(Promise.resolve(repo.source), 'acknowledged-rename', () => true, ala)
  await store.sync()
  const send = repo.source.updateProfiles.getMockImplementation()!
  repo.source.updateProfiles.mockImplementationOnce(async (apply) => {
    const written = await send(apply)
    store.addProfile('Jan')
    repo.replaceProfiles(applyProfileChanges(written.file, [{ kind: 'rename', id: olek, name: 'Aleksander' }]))
    return written
  })
  expect(store.renameProfile(olek, 'Oliwier')).toEqual({})
  expect(await store.sync()).toBe(true)
  expect(repo.remote.profiles.map(({ name }) => name)).toEqual(['Ala', 'Aleksander', 'Jan'])
})

it('wstrzymuje dane ukrytego profilu i wysyła oczekujące zmiany po przywróceniu', async () => {
  const repo = profileRepository('manage-archived')
  let online = true
  const open = () => new LibraryStore(Promise.resolve(repo.source), 'manage-archived', () => online, olek)
  const store = open()
  expect(await store.sync()).toBe(true)
  online = false
  await store.edit(id, { note: 'Edycja offline' })
  const queued = [...store.getState().outbox]
  expect(queued).toHaveLength(1)
  repo.replaceProfiles(applyProfileChanges(config, [{ kind: 'archive', id: olek, archived: true }]))
  online = true
  const archived = open()
  expect(await archived.sync()).toBe(false)
  expect(archived.getState().status.kind).toBe('pending')
  expect(archived.getState().deviceId).toBe(olek)
  expect(deviceProfile(archived.getState())).toBeUndefined()
  expect(archived.getState().catalogue?.snapshot[userPath(olek, id)]).toBeUndefined()
  expect([...archived.getState().outbox]).toEqual(queued)
  expect(repo.source.write).not.toHaveBeenCalled()
  repo.replaceProfiles(config)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_000)
  try {
    expect(await archived.sync()).toBe(true)
  } finally {
    clock.mockRestore()
  }
  expect(deviceProfile(archived.getState())?.id).toBe(olek)
  expect(archived.getState().outbox.size).toBe(0)
  expect(repo.source.write).toHaveBeenCalledExactlyOnceWith(userPath(olek, id), expect.objectContaining({ note: 'Edycja offline' }), 'manage-archived:user')
})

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
  expect([...store.getState().outbox]).toEqual([[path, { kind: 'delete', sha: 'sha:' + path }]])
  const reopened = open()
  await reopened.sync()
  expect(listsFor(reopened.getState())).toEqual([])
  connected = true
  expect(await reopened.sync()).toBe(true)
  expect(source.delete).toHaveBeenCalledExactlyOnceWith(path, 'sha:' + path)
  expect(source.write).not.toHaveBeenCalled()
  expect(reopened.getState().outbox.size).toBe(0)
  expect(reopened.getState().catalogue?.snapshot).not.toHaveProperty(path)
  expect(await reopened.sync()).toBe(true)
  expect(listsFor(reopened.getState())).toEqual([])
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
  await store.recordCooking(id, '2026-11-20')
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
  await store.sync()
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

it('selects existing photo slots before and after loading the blob', async () => {
  const image = { path: 'images/selector.webp', mime: 'image/webp', width: 1, height: 1 }
  const source = scopedSource({
    snapshot: async () => ({ files: { 'recipes/r1.json': 'selector-recipe', [image.path]: 'selector-photo' } }),
    readBlob: async (sha) => sha === 'selector-recipe' ? encode({ ...recipeRecord, image }) : new Uint8Array([1]),
    write: async () => 'unused',
    delete: async () => {},
  })
  const store = new LibraryStore(Promise.resolve(source), 'photo-selector', () => true)
  expect(await store.sync()).toBe(true)
  const state = store.getState()
  const recipe = state.catalogue?.recipes[0]
  if (!recipe) throw new Error('Missing recipe fixture')
  expect(recipePhoto(state, { ...recipe, image: null })).toBeUndefined()
  expect(recipePhoto(state, { ...recipe, image: { ...image, path: 'images/missing.webp' } })).toBeUndefined()
  expect(recipePhoto(state, recipe)).toEqual({ blob: undefined })
  const cancel = store.requestPhoto(image)
  try {
    await vi.waitFor(() => expect(recipePhoto(store.getState(), recipe)?.blob).toBeInstanceOf(Blob))
  } finally {
    cancel()
  }
})
