// @vitest-environment jsdom
import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import type { ListId, ProfilesFile, RecipeId, RecipeList, UserData } from '../../shared/recipe'
import { listsFor, profilesFor, recipePhoto, userFor, visibleProfiles } from './library-state'
import { LibraryStore } from './library-store'
import { listPath, profileFile, requireProfiles, userPath } from './profiles'
import { GitHubSource, HttpError, RateLimitError, readTextsViaBlobs, type LibrarySource } from './source'

import fixture from '../../fixtures/data/recipes/r900001.json?raw'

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
    readBlob: async (_sha: string): Promise<Uint8Array<ArrayBuffer>> => { throw Error('Unexpected image read') },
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

it('drops deleted recipes even when a malformed file remains in the snapshot', async () => {
  const repo = repository(), store = repo.open()
  const good = 'recipes/r900001.json', bad = 'recipes/r2.json'
  repo.save(good, JSON.parse(fixture))
  repo.save(bad, { id: 'r2' })
  await store.sync()
  expect(store.getState().catalogue?.recipes).toHaveLength(1)
  delete repo.files[good]
  // A local edit forces a fresh tree inside the polling interval.
  await store.edit(recipe, { favorite: true })
  expect(await store.sync()).toBe(true)
  expect(store.getState().catalogue?.recipes).toEqual([])
  expect(store.getState().catalogue?.invalid).toEqual(new Set([bad]))
})

it('isolates malformed UTF-8 rather than saving replacement characters over a note', async () => {
  const repo = repository(), store = repo.open()
  const read = repo.source.readTexts
  repo.source.readTexts = keys => readTextsViaBlobs(async sha => {
    const bytes = new TextEncoder().encode((await read([sha])).get(sha)!)
    if (sha === repo.files[notePath]) bytes[bytes.indexOf('O'.charCodeAt(0))] = 0xff
    return bytes
  }, keys)
  expect(await store.sync()).toBe(true)
  expect(listsFor(store.getState())).toEqual([list])
  expect(store.getState().catalogue?.invalid.has(notePath)).toBe(true)
  expect(await store.edit(recipe, { favorite: true })).toBe(false)
  expect(repo.source.write).not.toHaveBeenCalled()
})

it('reports malformed shared files on both fresh and cached reads without flagging absent files', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  expect(store.getState().catalogue?.invalid.size).toBe(0)
  repo.save('categories.json', { schema: 1, recipes: { bad: [] } })
  repo.save(profileFile, { schema: 1, profiles: [] })
  const fresh = repo.open()
  await fresh.sync()
  repo.online = false
  const cached = repo.open()
  await cached.sync()
  for (const device of [fresh, cached]) {
    expect(device.getState().catalogue?.invalid).toEqual(new Set(['categories.json', profileFile]))
  }
})

it('keeps the library offline after retrying a failed download of the first snapshot', async () => {
  const repo = repository(), store = repo.open()
  vi.spyOn(repo.source, 'readTexts').mockRejectedValueOnce(new Error('Blob unavailable'))
  expect(await store.sync()).toBe(false)
  expect(await store.sync()).toBe(true)
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(userFor(reopened.getState(), recipe).note).toBe('Old')
  expect(listsFor(reopened.getState())).toEqual([list])
})

it('caches a restored member’s lists after a failed first download and an immediate retry', async () => {
  const repo = repository(), store = repo.open()
  repo.save(profileFile, { ...people, profiles: [admin, { ...member, archived: true }] })
  const sha = repo.save(listPath(member.id, listId), list)
  await store.sync()
  const read = repo.source.readTexts
  let interrupted = false
  repo.source.readTexts = async keys => {
    if (!interrupted && keys.includes(sha)) {
      interrupted = true
      throw new Error('Interrupted')
    }
    return read(keys)
  }
  expect(store.setProfileArchived(member.id, false)).toEqual({})
  expect(await store.sync()).toBe(false)
  expect(interrupted).toBe(true)
  expect(await store.sync()).toBe(true)
  expect(listsFor(store.getState(), member.id)).toEqual([list])
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(listsFor(reopened.getState(), member.id)).toEqual([list])
})

it('shows remote fields alongside unsent local edits even after an offline restart', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.edit(recipe, { favorite: true })
  await store.setListRecipe(admin.id, listId, recipe, true)
  repo.save(notePath, { ...user, note: 'New note' })
  repo.save(lunch, { ...list, title: 'New title', recipeIds: ['r2'] })
  repo.online = true
  repo.source.write.mockRejectedValueOnce(new TypeError('Connection lost'))
  expect(await store.sync()).toBe(false)
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  for (const device of [store, reopened]) {
    expect(userFor(device.getState(), recipe)).toMatchObject({ note: 'New note', favorite: true })
    expect(listsFor(device.getState())[0]).toMatchObject({ title: 'New title', recipeIds: ['r2', recipe] })
  }
})

it('does not resurrect a failed cooking event through a simultaneous first favourite', async () => {
  const repo = repository(), store = repo.open()
  delete repo.files[notePath]
  await store.sync()
  repo.online = false
  const fault = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  try {
    const cooking = store.recordCooking(recipe, '2026-02-01')
    const favorite = store.edit(recipe, { favorite: true })
    expect(await cooking).toBe(false)
    expect(await favorite).toBe(true)
  } finally {
    fault.mockRestore()
  }
  const reopened = repo.open()
  await reopened.sync()
  expect(userFor(reopened.getState(), recipe)).toMatchObject({ favorite: true, cookedOn: [] })
  repo.online = true
  await reopened.recordCooking(recipe, '2026-02-01')
  expect(await reopened.sync()).toBe(true)
  expect(repo.read(notePath).cookedOn).toEqual(['2026-02-01'])
})

it('restores recipes to the offline cache when a second tab syncs after a cache clear', async () => {
  const repo = repository(), first = repo.open(), second = repo.open()
  repo.save('recipes/r900001.json', JSON.parse(fixture))
  await first.sync()
  await second.sync()
  await first.reset(true)
  expect(await second.sync()).toBe(true)
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(reopened.getState().catalogue?.recipes).toEqual([JSON.parse(fixture)])
})

it('rebuilds the shared offline recipe cache when another profile cleared it', async () => {
  const repo = repository(), store = repo.open(), other = repo.open(member.id, crypto.randomUUID())
  repo.save('recipes/r900001.json', JSON.parse(fixture))
  await store.sync()
  await other.sync()
  await other.reset(true)
  expect(await store.sync()).toBe(true)
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(reopened.getState().catalogue?.recipes).toEqual([JSON.parse(fixture)])
})

it('does not send an existing list edit twice after losing the response', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  await store.setListRecipe(admin.id, listId, recipe, true)
  expect(await store.sync()).toBe(false)
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(true)
  expect(listsFor(reopened.getState())[0].recipeIds).toEqual([recipe])
  expect(reopened.getState().outbox.size).toBe(0)
  expect(repo.source.write).toHaveBeenCalledOnce()
})

it('recognizes a saved note and cooking event after losing the response to a merged edit', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.edit(recipe, { note: 'Less sugar' })
  await store.recordCooking(recipe, '2026-03-01')
  repo.save(notePath, { ...user, rating: 5 })
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  repo.online = true
  expect(await store.sync()).toBe(false)
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(true)
  expect(userFor(reopened.getState(), recipe)).toMatchObject({ note: 'Less sugar', rating: 5, cookedOn: ['2026-03-01'] })
  expect(reopened.getState().outbox.size).toBe(0)
  expect(repo.source.write).toHaveBeenCalledOnce()
})

it('acknowledges an identical list after losing the create response without writing twice', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  await store.saveList(admin.id, { title: 'Picnic', recipeIds: [recipe] })
  expect(await store.sync()).toBe(false)
  expect(await store.sync()).toBe(true)
  expect(store.getState().outbox.size).toBe(0)
  expect(repo.source.write).toHaveBeenCalledOnce()
})

it('recognizes the submitted list revision after a lost response and sends later edits after restart', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  const { id } = await store.saveList(admin.id, { title: 'Picnic' })
  await store.setListRecipe(admin.id, id!, recipe, true)
  const path = listPath(admin.id, id!)
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  repo.online = true
  expect(await store.sync()).toBe(false)
  const createdSha = repo.files[path]
  expect(repo.read(path).recipeIds).toEqual([recipe])
  repo.online = false
  await store.setListRecipe(admin.id, id!, 'r2' as RecipeId, true)
  await store.saveList(admin.id, { id, title: 'Weekend' })
  repo.online = true
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(true)
  expect(repo.source.write).toHaveBeenCalledTimes(2)
  expect(repo.source.write).toHaveBeenLastCalledWith(path, expect.objectContaining({
    title: 'Weekend', recipeIds: [recipe, 'r2'],
  }), createdSha)
  expect(reopened.getState().outbox.size).toBe(0)
  expect(reopened.getState().listConflicts.size).toBe(0)
})

it('does not replace edits from another device when retrying a list creation after a lost response', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    throw new TypeError('Response lost')
  })
  const created = await store.saveList(admin.id, { title: 'Picnic' })
  expect(await store.sync()).toBe(false)
  const path = listPath(admin.id, created.id!)
  repo.save(path, { ...repo.read(path), recipeIds: [recipe] })
  expect(await store.sync()).toBe(false)
  expect(store.getState().listConflicts.has(path)).toBe(true)
  expect(repo.read(path).recipeIds).toEqual([recipe])
  expect(repo.source.write).toHaveBeenCalledOnce()
  await store.deleteList(admin.id, created.id!)
  await store.sync()
  expect(repo.source.delete).not.toHaveBeenCalled()
  expect(repo.read(path).recipeIds).toEqual([recipe])
})

it('holds a new list when another device used the same title and lets a rename resolve it', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  const created = await store.saveList(admin.id, { title: 'Picnic', recipeIds: [recipe] })
  const path = listPath(admin.id, created.id!)
  repo.save(lunch, { ...list, title: 'PICNIC' })
  await store.edit(recipe, { note: 'Independent' })
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(repo.files[path]).toBeUndefined()
  expect(store.getState().listConflicts.has(path)).toBe(true)
  expect(repo.read(notePath).note).toBe('Independent')
  await store.saveList(admin.id, { id: created.id, title: 'Outdoor' })
  expect(await store.sync()).toBe(true)
  expect(repo.read(path)).toMatchObject({ title: 'Outdoor', recipeIds: [recipe] })
})

it('replays an offline title swap without ever publishing duplicate names', async () => {
  const repo = repository(), store = repo.open()
  const other = 'dinner' as ListId
  const dinner = listPath(admin.id, other)
  repo.save(dinner, { ...list, id: other, title: 'Dinner' })
  await store.sync()
  repo.online = false
  await store.saveList(admin.id, { id: listId, title: 'Temporary' })
  await store.saveList(admin.id, { id: other, title: 'LUNCH' })
  await store.saveList(admin.id, { id: listId, title: 'Dinner' })
  await store.setListRecipe(admin.id, listId, recipe, true)
  const reused = await store.saveList(admin.id, { title: 'Temporary' })
  const reusedPath = listPath(admin.id, reused.id!)
  repo.save(lunch, { ...list, recipeIds: ['r2'] })
  repo.online = true
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(true)
  expect(repo.source.write.mock.calls.map(([path, data]) => [path, 'title' in data && data.title])).toEqual([
    [lunch, 'Temporary'], [dinner, 'LUNCH'], [lunch, 'Dinner'], [reusedPath, 'Temporary'],
  ])
  expect(repo.read(lunch)).toMatchObject({ title: 'Dinner', recipeIds: ['r2', recipe] })
  expect(repo.read(dinner).title).toBe('LUNCH')
  expect(reopened.getState().outbox.size).toBe(0)
})

it('frees a title before using it on a list that was edited earlier in the queue', async () => {
  const repo = repository(), store = repo.open()
  const other = 'dinner' as ListId
  const dinner = listPath(admin.id, other)
  repo.save(dinner, { ...list, id: other, title: 'Dinner' })
  await store.sync()
  repo.online = false
  await store.setListRecipe(admin.id, listId, recipe, true)
  await store.saveList(admin.id, { id: other, title: 'Supper' })
  await store.saveList(admin.id, { id: listId, title: 'Dinner' })
  repo.online = true
  expect(await store.sync()).toBe(true)
  expect(repo.source.write.mock.calls.map(([path]) => path)).toEqual([dinner, lunch])
  expect(repo.read(lunch)).toMatchObject({ title: 'Dinner', recipeIds: [recipe] })
})

it('does not retry a delete against a newer file after stopping', async () => {
  const repo = repository()
  const client = new GitHubSource({ token: 'fixture', repo: 'owner/repo' })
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

it('keeps a changed list visible after reopening a deletion conflict offline', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.deleteList(admin.id, listId)
  repo.save(lunch, { ...list, title: 'Changed' })
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(listsFor(store.getState())[0].title).toBe('Changed')

  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(listsFor(reopened.getState()).map(entry => entry.title)).toEqual(['Changed'])
  expect(reopened.getState().listConflicts.has(lunch)).toBe(true)
  await reopened.discardListConflict(lunch)
  expect(reopened.getState().outbox.size).toBe(0)
  expect(repo.source.delete).not.toHaveBeenCalled()
})

it('drops an offline conflict when another tab discards its pending deletion', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  await store.deleteList(admin.id, listId)
  repo.save(lunch, { ...list, title: 'Updated elsewhere' })
  repo.online = true
  expect(await store.sync()).toBe(false)
  repo.online = false
  const second = repo.open()
  await second.sync()
  expect(second.getState().listConflicts.has(lunch)).toBe(true)
  await store.discardListConflict(lunch)
  await store.sync()
  await second.sync()
  expect(second.getState().outbox.size).toBe(0)
  expect(second.getState().listConflicts.size).toBe(0)
  expect(listsFor(second.getState())[0].title).toBe('Updated elsewhere')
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

it('holds a rename if the member disappeared while offline and still uploads other edits', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  expect(store.renameProfile(member.id, 'Janek')).toEqual({})
  await store.edit(recipe, { note: 'Independent' })
  const sha = repo.save(profileFile, { schema: 1, profiles: [admin] })
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(repo.files[profileFile]).toBe(sha)
  expect(store.getState().outbox.has(profileFile)).toBe(true)
  expect(store.getState().profileConflict).toBeTruthy()
  expect(repo.read(notePath).note).toBe('Independent')
})

it('does not give a new profile files that appeared under its ID before reconnecting', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  expect(store.addProfile('Ada')).toEqual({})
  const added = profilesFor(store.getState())!.find(person => person.name === 'Ada')!
  const path = userPath(added.id, recipe)
  repo.save(path, user)
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(repo.read(profileFile)).toEqual(people)
  expect(store.getState().profileConflict).toBeTruthy()
  expect(store.getState().catalogue?.snapshot[path]).toBeUndefined()
  expect(store.getState().outbox.has(profileFile)).toBe(true)
})

it('respects pending name and archive changes when choosing a profile to preview offline', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  store.renameProfile(member.id, 'Janek')
  expect(visibleProfiles(store.getState()).map(person => person.name)).toEqual(['Ala', 'Janek'])
  store.setProfileArchived(member.id, true)
  await vi.waitFor(() => expect(store.getState().saving.size).toBe(0))
  const reopened = repo.open()
  await reopened.sync()
  expect(visibleProfiles(reopened.getState())).toEqual([admin])
  reopened.view(member.id)
  expect(reopened.getState().previewId).toBeNull()
  repo.online = true
  expect(await reopened.sync()).toBe(true)
  expect(repo.read(profileFile).profiles[1]).toMatchObject({ name: 'Janek', archived: true })
})

it('uses distinct confirmed profile names while a rename conflicts, including after an offline restart', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  store.renameProfile(member.id, 'Maja')
  await vi.waitFor(() => expect(store.getState().saving.size).toBe(0))
  const confirmed = [...people.profiles, { ...member, id: 'maja', name: 'MAJA' }]
  repo.save(profileFile, { schema: 1, profiles: confirmed })
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(store.getState().profileConflict).toBeTruthy()
  expect(visibleProfiles(store.getState())).toEqual(confirmed)
  repo.online = false
  const reopened = repo.open()
  await reopened.sync()
  expect(visibleProfiles(reopened.getState())).toEqual(confirmed)
  reopened.renameProfile(member.id, 'Janek')
  expect(visibleProfiles(reopened.getState()).map(person => person.name)).toEqual(['Ala', 'Janek', 'MAJA'])
  repo.online = true
  expect(await reopened.sync()).toBe(true)
  expect(repo.read(profileFile).profiles[1].name).toBe('Janek')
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

it('keeps conflicting profile changes in preview and clears the warning after another tab resolves them', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  repo.online = false
  store.addProfile('Adam')
  await vi.waitFor(() => expect(store.getState().saving.size).toBe(0))
  repo.save(profileFile, { schema: 1, profiles: [...people.profiles, { ...member, id: 'adam', name: 'Adam' }] })
  repo.online = true
  expect(await store.sync()).toBe(false)
  expect(store.getState().profileConflict).toBeTruthy()
  store.view(member.id)
  await store.discardProfileConflict()
  expect(store.getState().outbox.has(profileFile)).toBe(true)
  const other = repo.open()
  expect(await other.sync()).toBe(false)
  await other.discardProfileConflict()
  expect(await other.sync()).toBe(true)
  store.view(null)
  expect(await store.sync()).toBe(true)
  expect(store.getState().profileConflict).toBeUndefined()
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

it('retries a transient failure reading another tab’s new snapshot while offline', async () => {
  const repo = repository(), first = repo.open(), second = repo.open()
  await first.sync()
  await second.sync()
  await first.edit(recipe, { note: 'Latest' })
  await first.sync()
  repo.online = false
  const get = IDBObjectStore.prototype.get
  const fault = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) {
    if (key === 'blob:' + repo.files[notePath]) throw new DOMException('Read interrupted', 'UnknownError')
    return get.call(this, key)
  })
  try {
    await second.sync()
    expect(userFor(second.getState(), recipe).note).toBe('Old')
  } finally {
    fault.mockRestore()
  }
  await second.sync()
  expect(userFor(second.getState(), recipe).note).toBe('Latest')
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

function holdNextWrite(repo: ReturnType<typeof repository>) {
  const send = repo.source.write.getMockImplementation()!
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  repo.source.write.mockImplementationOnce(async (...args) => { await held; return send(...args) })
  return release
}

it.each(['edited', 'created'])('deletes a list while the version %s on this device is still being sent', async kind => {
  const repo = repository(), store = repo.open()
  await store.sync()
  const release = holdNextWrite(repo)
  let id = listId
  if (kind === 'created') id = (await store.saveList(admin.id, { title: 'New' })).id!
  else await store.setListRecipe(admin.id, id, recipe, true)
  const path = listPath(admin.id, id)
  await vi.waitFor(() => expect(repo.source.write).toHaveBeenCalledOnce())
  await store.deleteList(admin.id, id)
  release()
  expect(await store.sync()).toBe(true)
  expect(store.getState().listConflicts.size).toBe(0)
  expect(repo.source.delete).toHaveBeenCalledOnce()
  expect(repo.files[path]).toBeUndefined()
  expect(listsFor(store.getState()).some(entry => entry.id === id)).toBe(false)
})

it.each(['edited', 'created'])('recovers a queued deletion if the response to the %s list was lost', async kind => {
  const repo = repository(), store = repo.open()
  await store.sync()
  let loseResponse!: () => void
  const response = new Promise<string>((_, reject) => { loseResponse = () => reject(new TypeError('Response lost')) })
  repo.source.write.mockImplementationOnce(async (path, data) => {
    repo.save(path, data)
    return response
  })
  let id = listId
  if (kind === 'created') id = (await store.saveList(admin.id, { title: 'New' })).id!
  else await store.setListRecipe(admin.id, id, recipe, true)
  const path = listPath(admin.id, id)
  await vi.waitFor(() => expect(repo.source.write).toHaveBeenCalledOnce())
  const committed = repo.files[path]
  await store.deleteList(admin.id, id)
  const syncing = store.sync()
  loseResponse()
  expect(await syncing).toBe(false)
  const reopened = repo.open()
  expect(await reopened.sync()).toBe(true)
  expect(repo.source.delete).toHaveBeenCalledExactlyOnceWith(path, committed)
  expect(repo.files[path]).toBeUndefined()
  expect(reopened.getState().outbox.size).toBe(0)
})

it('still protects a list another device changed after this device sent its edit', async () => {
  const repo = repository(), store = repo.open()
  await store.sync()
  const release = holdNextWrite(repo)
  await store.setListRecipe(admin.id, listId, recipe, true)
  await vi.waitFor(() => expect(repo.source.write).toHaveBeenCalledOnce())
  await store.deleteList(admin.id, listId)
  const snapshot = repo.source.snapshot.getMockImplementation()!
  repo.source.snapshot.mockImplementationOnce(async () => {
    repo.save(lunch, { ...list, title: 'Changed elsewhere' })
    return snapshot()
  })
  release()
  expect(await store.sync()).toBe(false)
  expect(repo.source.delete).not.toHaveBeenCalled()
  expect(store.getState().listConflicts.has(lunch)).toBe(true)
})

it('holds edits when a photo hits the rate limit during the pre-upload refresh', async () => {
  const repo = repository(), store = repo.open()
  const image = { path: 'images/r1.png', mime: 'image/png', width: null, height: null }
  repo.save(image.path, 'photo')
  const stop = store.watch()
  try {
    await store.sync()
    let throttle!: () => void
    const read = vi.spyOn(repo.source, 'readBlob').mockImplementationOnce(() => new Promise((_, reject) => {
      throttle = () => reject(new RateLimitError(Date.now() + 60_000))
    }))
    store.requestPhoto(image)
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
    repo.source.snapshot.mockImplementationOnce(async () => {
      throttle()
      await vi.waitFor(() => expect(store.getState().status.kind).toBe('rateLimited'))
      return { files: { ...repo.files } }
    })
    await store.edit(recipe, { note: 'Still local' })
    expect(await store.sync()).toBe(false)
    expect(store.getState().status.kind).toBe('rateLimited')
    expect(repo.source.write).not.toHaveBeenCalled()
    expect(store.getState().outbox.has(notePath)).toBe(true)
  } finally {
    stop()
  }
})

it('keeps a photo that arrives while a change is being sent', async () => {
  const repo = repository(), store = repo.open()
  const image = { path: 'images/r1.png', mime: 'image/png', width: null, height: null }
  repo.save('recipes/r1.json', { ...JSON.parse(fixture), id: recipe, image })
  repo.save(image.path, 'photo')
  await store.sync()
  let arrive!: () => void
  const readBlob = vi.spyOn(repo.source, 'readBlob').mockImplementation(() =>
    new Promise(resolve => { arrive = () => resolve(new Uint8Array([1])) }))
  store.requestPhoto(image)
  await vi.waitFor(() => expect(readBlob).toHaveBeenCalledOnce())
  const release = holdNextWrite(repo)
  await store.edit(recipe, { note: 'New' })
  await vi.waitFor(() => expect(repo.source.write).toHaveBeenCalledOnce())
  arrive()
  await vi.waitFor(() => expect(store.getState().photos.size).toBe(1))
  release()
  expect(await store.sync()).toBe(true)
  const state = store.getState()
  expect(recipePhoto(state, state.catalogue!.recipes[0])?.blob).toBeInstanceOf(Blob)
})
