// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { ListId, ProfilesFile, RecipeId, RecipeList, UserData } from '../../shared/recipe'
import { LibraryStore, listsFor, profilesFor, userFor } from './library-store'
import { listPath, profileFile, requireProfiles, userPath } from './profiles'
import { GitHubSource, HttpError, type LibrarySource } from './source'

const people = requireProfiles('{"schema":1,"profiles":[{"id":"ala","name":"Ala","role":"admin"},{"id":"jan","name":"Jan","role":"member"}]}')
const [admin, member] = people.profiles
const recipe = 'r1' as RecipeId
const listId = 'lunch' as ListId
const notePath = userPath(admin.id, recipe)
const lunch = listPath(admin.id, listId)
const date = '2026-01-01T10:00:00.000Z'
const list: RecipeList = { schema: 1, id: listId, title: 'Lunch', recipeIds: [], createdAt: date, updatedAt: date }
const user: UserData = { schema: 1, id: recipe, favorite: false, note: 'Old', cookedOn: [], rating: null, updatedAt: date }

function repository() {
  const namespace = crypto.randomUUID()
  const files: Record<string, string> = {}
  const blobs = new Map<string, string>()
  function save(path: string, value: unknown) {
    const sha = crypto.randomUUID()
    blobs.set(sha, JSON.stringify(value))
    files[path] = sha
    return sha
  }
  function read(path: string) { return JSON.parse(blobs.get(files[path])!) }
  save(profileFile, people)
  save(notePath, user)
  save(lunch, list)
  const source = {
    snapshot: vi.fn(async () => ({ files: { ...files } })),
    readTexts: async keys => new Map(keys.map(key => [key, blobs.get(key)!])),
    readBlob: async () => { throw Error('Unexpected image read') },
    write: vi.fn<LibrarySource['write']>(async (path, data, sha) => {
      if (files[path] !== sha) throw new HttpError(409)
      return save(path, data)
    }),
    delete: vi.fn<LibrarySource['delete']>(async (path, sha) => {
      if (files[path] !== sha) throw new HttpError(409)
      delete files[path]
    }),
    updateProfiles: async apply => {
      const file = apply(read(profileFile))
      return { file, sha: save(profileFile, file) }
    },
  } satisfies LibrarySource
  return {
    namespace, files, read, save, source, online: true,
    open(profile = admin.id, key: string = namespace) {
      return new LibraryStore(Promise.resolve(source), key, () => this.online, profile)
    },
  }
}

it('does not retry a delete against a newer file after stopping', async () => {
  const repo = repository()
  const client = new GitHubSource('fixture', 'owner', 'repo')
  repo.source.delete.mockImplementation(client.delete.bind(client))
  const store = repo.open()
  const stop = store.watch()
  let respond!: (response: Response) => void
  const conflict = new Promise<Response>(resolve => { respond = resolve })
  const fetch = vi.fn().mockReturnValueOnce(conflict).mockImplementation(async () => Response.json({ sha: repo.files[lunch] }))
  vi.stubGlobal('fetch', fetch)
  try {
    await store.sync()
    await store.deleteList(admin.id, listId)
    const syncing = store.sync()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    repo.save(lunch, { ...list, title: 'Changed' })
    stop()
    respond(new Response(null, { status: 409 }))
    await syncing
    expect(fetch).toHaveBeenCalledOnce()
    expect(store.getState().outbox.has(lunch)).toBe(true)
  } finally {
    stop()
    vi.unstubAllGlobals()
  }
})

it('keeps a changed list when reconnecting with a stale deletion', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.deleteList(admin.id, listId)
  repo.save(lunch, { ...list, title: 'Changed' })
  repo.online = true
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(false)
  expect(repo.source.delete).not.toHaveBeenCalled()
  expect(reopened.getState().listConflicts.has(lunch)).toBe(true)
  await reopened.discardListConflict(lunch)
  await reopened.sync()
  expect(listsFor(reopened.getState())[0].title).toBe('Changed')
})

it('does not restore a remotely deleted list, and sends independent notes', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.setListRecipe(admin.id, listId, recipe, true)
  await store.edit(recipe, { note: 'Independent' })
  delete repo.files[lunch]
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(repo.files[lunch]).toBeUndefined()
  expect(repo.read(notePath).note).toBe('Independent')
  expect(store.getState().listConflicts.has(lunch)).toBe(true)
  expect(listsFor(store.getState())[0].recipeIds).toEqual([recipe])
  await store.discardListConflict(lunch)
  expect(await store.sync()).toBe(true)
  expect(listsFor(store.getState())).toEqual([])
})

it('creates an offline list with its later edits, and deleting an unpublished list sends nothing', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  const first = await store.saveList(admin.id, { title: 'New' })
  await store.setListRecipe(admin.id, first.id!, recipe, true)
  const second = await store.saveList(admin.id, { title: 'Cancelled' })
  await store.deleteList(admin.id, second.id!)
  repo.online = true
  expect(await store.sync()).toBe(true)
  expect(repo.read(listPath(admin.id, first.id!)).recipeIds).toEqual([recipe])
  expect(repo.source.delete).not.toHaveBeenCalled()
})

it('keeps similar names and their later changes separate across offline tabs', async () => {
  const repo = repository(), a = repo.open(), b = repo.open()
  await a.sync()
  await b.sync()
  repo.online = false
  a.addProfile('Anna Maria')
  await vi.waitFor(() => expect(a.getState().saving.size).toBe(0))
  b.addProfile('Anna-Maria')
  const added = profilesFor(b.getState())!.find(person => person.name === 'Anna-Maria')!
  b.renameProfile(added.id, 'Anna')
  await vi.waitFor(() => expect(b.getState().saving.size).toBe(0))
  repo.online = true
  expect(await b.sync()).toBe(true)
  const remote: ProfilesFile = repo.read(profileFile)
  expect(remote.profiles.map(person => person.name)).toEqual(['Ala', 'Jan', 'Anna Maria', 'Anna'])
  expect(new Set(remote.profiles.map(person => person.id)).size).toBe(4)
})

it('refreshing a second tab inside the polling interval preserves the latest cached note', async () => {
  const repo = repository(), a = repo.open(), b = repo.open()
  await a.sync()
  await b.sync()
  await a.edit(recipe, { note: 'Fresh' })
  await a.sync()
  const polls = repo.source.snapshot.mock.calls.length
  await b.sync()
  expect(repo.source.snapshot).toHaveBeenCalledTimes(polls)
  expect(userFor(b.getState(), recipe).note).toBe('Fresh')
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(userFor(reopened.getState(), recipe).note).toBe('Fresh')
})

it('keeps an edit available offline if saving the snapshot fails after a remote success', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  let published = false
  repo.source.write.mockImplementationOnce(async (path, data) => {
    published = true
    return repo.save(path, data)
  })
  const put = IDBObjectStore.prototype.put
  const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
    if (published && key === repo.namespace) throw new DOMException('Storage full', 'QuotaExceededError')
    return put.call(this, value, key)
  })
  try {
    await store.edit(recipe, { note: 'Retained' })
    expect(await store.sync()).toBe(false)
    expect(repo.read(notePath).note).toBe('Retained')
  } finally {
    fault.mockRestore()
  }
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(userFor(reopened.getState(), recipe).note).toBe('Retained')
  expect(reopened.getState().outbox.has(notePath)).toBe(true)
})

it('checks eligibility for an online member before sending inside the polling interval', async () => {
  const repo = repository(), store = repo.open(member.id)
  await store.sync()
  repo.save(profileFile, { schema: 1, profiles: [admin, { ...member, archived: true }] })
  await store.edit(recipe, { note: 'Held' })
  await store.sync()
  expect(repo.source.write).not.toHaveBeenCalled()
  expect(store.getState().outbox.size).toBe(1)
  expect(store.getState().status.kind).toBe('pending')
  repo.save(profileFile, people)
  await store.sync()
  expect(repo.read(userPath(member.id, recipe)).note).toBe('Held')
})

it('shows pending while preview pauses writes, then syncs when preview ends', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.edit(recipe, { note: 'Held' })
  store.view(member.id)
  repo.online = true
  await store.sync()
  expect(store.getState().status.kind).toBe('pending')
  expect(repo.source.write).not.toHaveBeenCalled()
  store.view(null)
  expect(await store.sync()).toBe(true)
  expect(store.getState().status.kind).toBe('synced')
  expect(repo.read(notePath).note).toBe('Held')
})

it('merges cooking events including two on one day, even after a lost response', async () => {
  const repo = repository(), a = repo.open(), b = repo.open(admin.id, 'other-device')
  repo.save(notePath, { ...user, cookedOn: ['2026-01-01'] })
  await a.sync()
  await b.sync()
  repo.online = false
  await a.recordCooking(recipe, '2026-01-02')
  await a.recordCooking(recipe, '2026-01-03')
  await a.edit(recipe, { favorite: true })
  await b.recordCooking(recipe, '2026-01-03')
  repo.online = true
  await b.sync()
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  expect(await a.sync()).toBe(false)
  expect(await repo.open().sync()).toBe(true)
  expect(repo.read(notePath).cookedOn.sort()).toEqual(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-03'])
  expect(repo.read(notePath).favorite).toBe(true)
})
